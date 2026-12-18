import { useEffect, useState } from "react";
import { usePageState } from "../usePageState";
import { clearViews, hasViews, loadView } from "../viewState";
import { isQueued, savedToast, send, toast, useApi } from "../api";
import { benchmarkBody } from "../benchmarkInputs";
import { type InjuryDraft, EMPTY_DRAFT, QuickInjury, draftBody } from "../components/injury";
import { GymPicker } from "../components/GymPicker";
import { BenchmarkFields, useBenchmarkInputs } from "../components/plannedBenchmarks";
import { NoteSuggestions } from "../components/noteSuggestions";
import { TagPicker, takesTags } from "../components/TagPicker";
import { Chips, DatePicker, Field, MultiChips, PageHeader, Stepper, range } from "../components/ui";
import { localToday, presetLogDate } from "../dates";
import { logParts, partMinutes } from "../logParts";
import { type NoteSuggestions as Suggestions, noteSuggestions } from "../painWords";
import { type Injury, type Readiness, formTypes, type Session, type TodayView, typeLabel } from "../types";
import { gradeHint, parseGrade } from "../../worker/grades";
import { type KnownGym } from "../../worker/gyms";
import { isHardSession } from "../../worker/readiness";
import { type SessionTag, parseTags } from "../../worker/tags";
import { isClimbingType } from "../../worker/typeGroups";

export const EFFORT_HINT: Record<number, string> = {
  1: "barely anything",
  3: "easy",
  5: "moderate",
  7: "hard",
  9: "near max",
  10: "all out",
};

export function effortHint(rpe: number | null) {
  if (rpe === null) return "";
  const keys = Object.keys(EFFORT_HINT).map(Number);
  return EFFORT_HINT[keys.filter((k) => k <= rpe).pop()!];
}

// After logging a hard session (worker/plan.ts's hard-day definition) today on an amber / red day: a note
// in the saved toast. Advisory only, logging is never blocked. The reasons are on the Today screen it goes to.
export function readinessNote(r: Readiness | undefined, s: { date: string; duration_min: number; rpe: number }, today: string) {
  if (!r || r.level === "green" || s.date !== today || !isHardSession(s)) return null;
  return `Hard session on ${r.level === "red" ? "a red" : "an amber"} day: keep the rest of today easy and recover well.`;
}

// #/log?edit=<id> opens an existing session (from History) prefilled.
export default function Log() {
  const query = new URLSearchParams(location.hash.split("?")[1]);
  const editId = query.get("edit");
  const presetDate = presetLogDate(query.get("date"), localToday());
  const { data, error } = useApi<Session>(editId ? `/sessions/${editId}` : null);
  const [version, setVersion] = useState(0); // bumped to remount the form after discarding its draft
  // What's typed but not saved is kept while you look at other pages (#141), separately for each edit.
  const draftKey = editId ? `log.edit.${editId}.` : "log.new.";

  if (editId && !data) {
    return (
      <div className="page">
        <PageHeader title="Edit session" back="#/history" />
        {error ? <p className="error">{error}</p> : <p className="muted">Loading…</p>}
      </div>
    );
  }
  const discard = () => {
    clearViews(draftKey);
    setVersion(version + 1);
  };
  return <SessionForm key={version} session={data} presetDate={presetDate} draftKey={draftKey} onDiscard={discard} />;
}

interface FormProps {
  session: Session | null;
  presetDate: string | null;
  draftKey: string;
  onDiscard: () => void;
}

function SessionForm({ session, presetDate, draftKey, onDiscard }: FormProps) {
  // Only fields that were changed are stored, so untouched ones keep following their defaults.
  const key = (field: string) => draftKey + field;
  const [date, setDate] = usePageState(key("date"), session?.date ?? presetDate ?? localToday());
  // A new session can mix types (#108): with 2+ picked, minutes per type, saved as one session per type.
  // An edit is always one session, so one type.
  const [types, setTypes] = usePageState<string[]>(key("types"), session?.type ? [session.type] : []);
  const [minutes, setMinutes] = usePageState<Record<string, number>>(key("minutes"), {});
  const type = types[0] ?? null;
  const [singleDuration, setDuration] = usePageState(key("duration"), session?.duration_min ?? 90);
  const parts = logParts(types, minutes);
  const duration = parts ? parts.reduce((sum, p) => sum + p.duration_min, 0) : singleDuration;
  // Tags, outdoor and the grade go with the climbing part of a mixed session.
  const climbType = types.find(isClimbingType) ?? type;
  function pickTypes(next: string[]) {
    setTypes(next);
    setMinutes(next.length > 1 ? partMinutes(next, minutes, duration) : {});
    if (next.length === 1 && parts) setDuration(minutes[next[0]] ?? duration);
  }
  const [rpe, setRpe] = usePageState<number | null>(key("rpe"), session?.rpe ?? null);
  const [grade, setGrade] = usePageState(key("grade"), session?.max_grade ?? "");
  const [notes, setNotes] = usePageState(key("notes"), session?.notes ?? "");
  const [tags, setTags] = usePageState<SessionTag[]>(key("tags"), parseTags(session?.tags));
  const [outdoor, setOutdoor] = usePageState(key("outdoor"), Boolean(session?.outdoor)); // indoors unless picked (#33)
  const [typedGym, setGym] = usePageState(key("gym"), session?.gym ?? "");
  const [gymTouched, setGymTouched] = usePageState(key("gymTouched"), Boolean(session));
  // Outdoor sessions have a location instead of a gym, each with its own history (#120).
  const { data: gymList } = useApi<KnownGym[]>("/gyms");
  const { data: locationList } = useApi<KnownGym[]>("/locations");
  const places = (outdoor ? locationList : gymList) ?? [];
  const noun = outdoor ? "location" : "gym";
  const [injury, setInjury] = usePageState<InjuryDraft | null>(key("injury"), null);
  const [linked, setLinked] = usePageState(key("linked"), true);
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<{ suggestions: Suggestions<Injury>; sessionId: number | null; next: string } | null>(null);
  const { data: injuries } = useApi<{ active: Injury[] }>("/injuries");
  const { data: todayView } = useApi<TodayView>(session ? null : `/today?date=${localToday()}`); // for readiness
  const tests = useBenchmarkInputs(date, session?.benchmarks, key("benchmarks"));
  // A new session starts at the most recently used gym (one tap to clear), to keep logging to a few taps.
  const gym = gymTouched ? typedGym : (places[0]?.name ?? typedGym);
  // A form with something in it keeps its date past midnight; opening it for another day moves it there.
  const started = types.length > 0 || rpe !== null || notes !== "" || grade !== "";
  useEffect(() => {
    if (started) setDate(date);
  }, [started]);
  useEffect(() => {
    if (presetDate && loadView<string | null>(key("date"), null)) setDate(presetDate);
  }, []);
  const ready = type !== null && rpe !== null && (!injury || injury.part !== null);
  // The grade in the other system of its discipline as you type (#60); the session type tells Font from French.
  const parsedGrade = parseGrade(grade, climbType);
  const gradeHintText = parsedGrade && gradeHint(parsedGrade);

  // After saving, a note that mentions a tweak or a healed injury gets a one-tap follow-up instead of
  // going straight back. Skipped when an injury was added in the form, or an edit left the note as it was.
  function afterSave(result: unknown, next: string) {
    const noteChanged = !session || (session.notes ?? "") !== notes.trim();
    const suggestions = noteSuggestions(injury || !noteChanged ? "" : notes, injuries?.active ?? []);
    if (!suggestions.tweaks.length && !suggestions.healed.length) {
      location.hash = next;
      return;
    }
    const sessionId = session?.id ?? (isQueued(result) ? null : (result as { id: number }).id);
    setSaved({ suggestions, sessionId, next });
  }

  async function submit() {
    setBusy(true);
    try {
      const body = {
        date,
        type,
        duration_min: duration,
        ...(parts && { parts }),
        rpe,
        max_grade: grade.trim() || null,
        notes: notes.trim() || null,
        tags: takesTags(climbType) ? tags : [], // kept while switching types, only sent for climbing ones
        outdoor: isClimbingType(climbType) && outdoor, // same: non-climbing types are always indoors
        gym: gym.trim() || null,
        new_injury: injury && { ...draftBody(injury), link: linked },
        benchmarks: benchmarkBody(tests.inputs),
      };
      if (session) {
        const result = await send("PUT", `/sessions/${session.id}`, body);
        savedToast(result, "Session updated");
        clearViews(draftKey);
        afterSave(result, "#/history");
      } else {
        const result = await send("POST", "/sessions", body);
        const what = `Session${injury ? " and injury" : ""} logged`;
        const note = readinessNote(todayView?.readiness, { date, duration_min: duration, rpe: rpe! }, localToday());
        if (note) toast(`${what}${isQueued(result) ? " offline" : ""}. ${note}`, undefined, 7000);
        else savedToast(result, what);
        clearViews(draftKey);
        afterSave(result, "#/today");
      }
    } catch (e) {
      // The form keeps what was entered, so the climber can fix it or try again.
      alert(`Session not saved: ${(e as Error).message}`);
    } finally {
      setBusy(false);
    }
  }

  if (saved) {
    return (
      <NoteSuggestions suggestions={saved.suggestions} sessionId={saved.sessionId} date={date} onDone={() => (location.hash = saved.next)} />
    );
  }

  return (
    <div className="page">
      {session ? <PageHeader title="Edit session" back="#/history" /> : <PageHeader title="Log session" />}
      <div className="form">
        <Field label="When">
          <DatePicker value={date} onChange={setDate} />
        </Field>
        <Field label="What">
          {session ? (
            <Chips wrap options={formTypes(session ? [session.type] : [])} value={type} onChange={(v) => pickTypes(v ? [v] : [])} />
          ) : (
            <MultiChips options={formTypes()} value={types} onChange={pickTypes} />
          )}
        </Field>
        {isClimbingType(climbType) && (
          <Field label="Where">
            <Chips
              options={[
                { value: "indoor", label: "Indoor" },
                { value: "outdoor", label: "Outdoor" },
              ]}
              value={outdoor ? "outdoor" : "indoor"}
              onChange={(v) => {
                if (!v || (v === "outdoor") === outdoor) return;
                setOutdoor(v === "outdoor");
                setGym(""); // the other kind of place: its own list, not the gym typed so far (#120)
                setGymTouched(false);
              }}
            />
          </Field>
        )}
        <Field label={outdoor ? "Location" : "Gym"} hint="optional">
          <GymPicker
            value={gym}
            gyms={places}
            noun={noun}
            onChange={(v) => {
              setGym(v);
              setGymTouched(true);
            }}
          />
        </Field>
        {takesTags(climbType) && <TagPicker value={tags} onChange={setTags} />}
        {parts ? (
          <Field label="How long on each" hint={`${duration} min in total`}>
            {parts.map((p) => (
              <div className="row" key={p.type}>
                <span>{typeLabel(p.type)}</span>
                <Stepper
                  value={p.duration_min}
                  step={5}
                  min={5}
                  max={360}
                  format={(v) => `${v} min`}
                  onChange={(v) => setMinutes({ ...minutes, [p.type]: v })}
                />
              </div>
            ))}
          </Field>
        ) : (
          <Field label="How long">
            <div className="row">
              <Stepper value={duration} step={15} min={5} max={360} format={(v) => `${v} min`} onChange={setDuration} />
              <Chips options={[45, 60, 90, 120].map((v) => ({ value: v, label: String(v) }))} value={duration} onChange={(v) => v && setDuration(v)} />
            </div>
          </Field>
        )}
        <Field label="How hard overall" hint={effortHint(rpe)}>
          <Chips wrap options={range(1, 10).map((v) => ({ value: v, label: String(v) }))} value={rpe} onChange={setRpe} />
        </Field>
        <Field label="Hardest send" hint="optional">
          <input value={grade} onChange={(e) => setGrade(e.target.value)} placeholder="e.g. 6C, V5, 7a" autoCapitalize="characters" />
          {gradeHintText && <p className="muted small">{gradeHintText}</p>}
        </Field>
        <Field label="Notes" hint="optional">
          <textarea rows={3} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="What you worked on, how fingers felt…" />
        </Field>
        {injury ? (
          <QuickInjury draft={injury} onChange={setInjury} onRemove={() => setInjury(null)}>
            <Field label="Happened in this session?">
              <Chips
                options={[
                  { value: "yes", label: "Yes" },
                  { value: "no", label: "No, just noticed it" },
                ]}
                value={linked ? "yes" : "no"}
                onChange={(v) => v && setLinked(v === "yes")}
              />
            </Field>
          </QuickInjury>
        ) : (
          <button type="button" className="link" onClick={() => setInjury(EMPTY_DRAFT)}>
            + new injury
          </button>
        )}
        <BenchmarkFields inputs={tests.inputs} onChange={tests.setValue} />
        <button className="btn primary block" disabled={!ready || busy} onClick={submit}>
          {ready ? "Save" : type === null || rpe === null ? "Pick what and how hard" : "Pick where the injury is"}
        </button>
        {hasViews(draftKey) && (
          <button type="button" className="link" onClick={onDiscard}>
            {session ? "Discard changes" : "Clear form"}
          </button>
        )}
      </div>
    </div>
  );
}
