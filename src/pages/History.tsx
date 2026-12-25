import { useState } from "react";
import { usePageState } from "../usePageState";
import { savedToast, send, useApi } from "../api";
import { TagList } from "../components/TagPicker";
import { GymWeekChart } from "../components/GymWeekChart";
import { TrainingMix } from "../components/TrainingMix";
import { TypeWeekChart } from "../components/TypeWeekChart";
import { Card, Chips, OverflowMenu, PageHeader } from "../components/ui";
import { addDays, dayLabel, localToday, prettyDate } from "../dates";
import { type HistoryView, type WeekLoad, typeLabel } from "../types";
import { FEELING, SLEEP_QUALITY } from "./Today";
import { loadChange, pctChange } from "../loadChange";
import { baselineNote } from "../progress";
import { groupDates } from "../historyGroups";

export default function History() {
  const today = localToday();
  const from = addDays(today, -55);
  const { data, error, reload } = useApi<HistoryView>(`/history?from=${from}&to=${today}`);
  const [chart, setChart] = usePageState<"load" | "type" | "gym">("history.chart", "type");

  if (!data) return <div className="page">{error ? <p className="error">{error}</p> : <p className="muted">Loading…</p>}</div>;

  const dates = [...new Set([...data.sessions, ...data.checkins, ...data.hangs].map((r) => r.date))].sort().reverse();

  async function remove(what: string, path: string) {
    if (!confirm(`Delete this ${what}? This can't be undone.`)) return;
    try {
      savedToast(await send("DELETE", path), "Deleted");
      reload();
    } catch (e) {
      alert((e as Error).message);
    }
  }

  // A hangboard session that was really a warm-up for that day's climbing (#50): the session goes, the timer
  // run stays as a warm-up. Offline it queues like the other edits.
  async function markWarmup(id: number) {
    if (!confirm("Mark as a warm-up? It stops counting as a separate session; the timer run stays in your history.")) return;
    try {
      savedToast(await send("POST", `/sessions/${id}/warmup`), "Marked as a warm-up");
      reload();
    } catch (e) {
      alert((e as Error).message);
    }
  }

  return (
    <div className="page">
      <PageHeader title="History" sub="Last 8 weeks · ⋯ to edit or delete an entry" />
      <Card title={{ load: "Weekly training load", type: "Weekly hours by type", gym: "Weekly hours by gym" }[chart]}>
        <div className="view-toggle">
          <Chips
            options={[
              { value: "type", label: "Hours by type" },
              { value: "gym", label: "By gym" },
              { value: "load", label: "Fingers / other" },
            ]}
            value={chart}
            onChange={(v) => v && setChart(v)}
          />
        </div>
        {chart === "load" ? (
          <LoadChart weeks={data.load.weeks} baseline={data.load.history_days ? baselineNote(data.load) : null} />
        ) : chart === "gym" ? (
          <GymWeekChart weekStarts={data.load.weeks.map((w) => w.week_start)} sessions={data.sessions} colors={data.gym_colors ?? []} />
        ) : (
          <TypeWeekChart weekStarts={data.load.weeks.map((w) => w.week_start)} sessions={data.sessions} />
        )}
      </Card>
      <TrainingMix sessions={data.sessions} from={from} today={today} onChanged={reload} />

      {dates.length === 0 && (
        <p className="muted">
          Nothing logged in the last 8 weeks. <a className="link" href="#/log">Log a session</a> and it shows up here.
        </p>
      )}
      {groupDates(dates, today).map((g) => {
        const days = g.dates.map(renderDay);
        if (g.kind === "recent") return days;
        const count = g.dates.reduce((n, d) => n + data.sessions.filter((s) => s.date === d).length, 0);
        return (
          <details key={g.key} className="history-group">
            <summary>
              {g.label} <span className="muted small">· {count} {count === 1 ? "session" : "sessions"}</span>
            </summary>
            {days}
          </details>
        );
      })}
    </div>
  );

  function renderDay(date: string) {
        if (!data) return null;
        const c = data.checkins.find((x) => x.date === date);
        const sessions = data.sessions.filter((s) => s.date === date);
        const hangs = data.hangs.filter((h) => h.date === date);
        return (
          <section key={date} className="day">
            <h3>{dayLabel(date, today)}</h3>
            {c && (
              <div className="entry">
                <p className="muted small">
                  Sleep {c.sleep_hours ?? "?"}h {SLEEP_QUALITY[c.sleep_quality ?? 0]?.toLowerCase()} · {FEELING[c.feeling ?? 0] || "?"} ·{" "}
                  {c.drinks ?? "?"} drinks · protein {c.protein ?? "?"}
                  {c.weight_kg ? ` · ${c.weight_kg}kg` : ""}
                  {c.note ? ` · ${c.note}` : ""}
                </p>
                <OverflowMenu
                  label="Check-in options"
                  items={[
                    { label: "Edit", onSelect: () => (location.hash = `#/checkin?date=${c.date}`) },
                    { label: "Delete", danger: true, onSelect: () => remove("check-in", `/checkins/${c.date}`) },
                  ]}
                />
              </div>
            )}
            {sessions.map((s) => (
              <div key={s.id} className="entry">
                <a className="entry-link" href={`#/log?edit=${s.id}`} aria-label={`Edit ${typeLabel(s.type)} session`}>
                  <strong>{typeLabel(s.type)}</strong> {s.duration_min} min{s.outdoor ? " · outdoor" : ""}{s.gym ? ` · ${s.gym}` : ""} · effort {s.rpe}
                  {s.max_grade && ` · ${s.max_grade}`}
                  <TagList tags={s.tags} />
                  <span className="muted"> · load {s.duration_min * s.rpe}</span>
                  {s.updated_at && <span className="muted small"> · edited</span>}
                  {s.notes && <div className="muted small prewrap">{s.notes}</div>}
                </a>
                <OverflowMenu
                  label={`${typeLabel(s.type)} session options`}
                  items={[
                    { label: "Edit", onSelect: () => (location.hash = `#/log?edit=${s.id}`) },
                    ...(s.type === "hangboard" ? [{ label: "Mark as warm-up", onSelect: () => markWarmup(s.id) }] : []),
                    { label: "Delete", danger: true, onSelect: () => remove("session", `/sessions/${s.id}`) },
                  ]}
                />
              </div>
            ))}
            {hangs.map((h) => (
              <div key={h.id} className={h.warmup ? "entry warmup" : "entry"}>
                <div className="small">
                  {h.warmup ? <span className="muted">+ hangboard warm-up · </span> : "🖐 "}
                  {h.preset}: {h.completed_reps}/{h.reps * h.sets} hangs · {h.on_s}s on
                  {h.edge_mm ? ` · ${h.edge_mm}mm` : ""}
                  {h.grip ? ` ${h.grip}` : ""}
                  {h.added_kg ? ` · ${h.added_kg > 0 ? "+" : ""}${h.added_kg}kg` : ""}
                </div>
                <OverflowMenu
                  label="Hangboard log options"
                  items={[{ label: "Delete", danger: true, onSelect: () => remove("hangboard log", `/hangs/${h.id}`) }]}
                />
              </div>
            ))}
          </section>
        );
  }
}

// Stacked bars per week: finger load (bottom) + everything else (top). Tap a week for its numbers.
// The bars split the raw total; the detail line also gives the weighted finger load (type and style tags) when it differs.
function LoadChart({ weeks, baseline }: { weeks: WeekLoad[]; baseline?: string | null }) {
  const [picked, setPicked] = usePageState("history.week", weeks.length - 1);
  const max = Math.max(1, ...weeks.map((w) => w.total));
  const w = weeks[picked];
  const before = picked > 0 ? weeks[picked - 1] : undefined;
  const change = w && before ? loadChange(pctChange(w.total, before.total)) : null;

  return (
    <div className="viz">
      <div className="legend">
        <span>
          <i className="swatch finger" /> Fingers
        </span>
        <span>
          <i className="swatch other" /> Other
        </span>
      </div>
      {baseline && <p className="muted small load-baseline">{baseline}</p>}
      <div className="bars" role="list">
        {weeks.map((wk, i) => {
          const other = wk.total - wk.finger_raw;
          return (
            <button
              key={wk.week_start}
              role="listitem"
              className={i === picked ? "bar-col picked" : "bar-col"}
              aria-label={`Week of ${prettyDate(wk.week_start)}: ${wk.total} total, ${wk.finger_raw} fingers`}
              onClick={() => setPicked(i)}
            >
              <span className="bar-total">{wk.total || ""}</span>
              <span className="bar-stack" style={{ height: `calc(${wk.total / max} * (100% - 18px))` }}>
                {other > 0 && <span className="seg other" style={{ flexGrow: other }} />}
                {wk.finger_raw > 0 && <span className="seg finger" style={{ flexGrow: wk.finger_raw }} />}
              </span>
              <span className="bar-label">{wk.week_start.slice(8)}/{wk.week_start.slice(5, 7)}</span>
            </button>
          );
        })}
      </div>
      {w && (
        <p className="small viz-detail">
          Week of {prettyDate(w.week_start)}: <strong>{w.total}</strong> total · {w.finger_raw} fingers
          {w.finger !== w.finger_raw && ` (${w.finger} weighted)`} · {w.sessions} sessions
          {change && (
            <>
              {" · "}
              <span className={`load-change ${change.tone}`}>{change.text}</span> <span className="muted">vs previous week</span>
            </>
          )}
        </p>
      )}
    </div>
  );
}
