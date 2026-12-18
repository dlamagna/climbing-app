// The Coach tab (#80): everything the daily coach review shows or reads in one place. Questions to answer,
// the latest coach note and review, picking climbing days, notes to the coach, coach activity and the pop-up
// setting. Today keeps only a pointer here while questions are waiting, plus the weekly pop-up. Until a Claude
// connector has been used, it is only the steps to add one (#148). With the coach switched off it only says so.
import { useEffect, useState } from "react";
import { usePageState } from "../usePageState";
import { useApi } from "../api";
import { AddCoach, RunFromChat } from "../components/addCoach";
import { ClimbingDaysPlanner, CoachQuestions, CoachUpdate, NoteToCoach } from "../components/coach";
import { CoachActivity } from "../components/coachActivity";
import { RoutineSetup } from "../components/routineSetup";
import { MissedReview } from "../components/missedReview";
import { StepList } from "../components/StepList";
import { Card, Chips, PageHeader } from "../components/ui";
import { refreshCoachSwitch, useCoachEnabled } from "../coachSwitch";
import { type ConnectorStatus, coachNeedsSetup } from "../connector";
import { dayLabel, localDateOf, localToday } from "../dates";
import { coachInMore, popupsEnabled, setCoachInMore, setPopupsEnabled } from "../prefs";
import type { TodayView } from "../types";

interface ClimberNote {
  id: number;
  text: string;
  created_at: string;
}

const SENT_SHOWN = 3;

export default function Coach() {
  const today = localToday();
  const { data, error, reload, setData } = useApi<TodayView>(`/today?date=${today}`);
  const sent = useApi<ClimberNote[]>("/coach/notes");
  const connector = useApi<ConnectorStatus>("/coach/connector");
  const enabled = useCoachEnabled();
  useEffect(() => void refreshCoachSwitch(), []);
  const needsSetup = coachNeedsSetup(connector.data);

  // Coming back from Claude: check again, so the full tab appears without reopening the app.
  const { reload: recheck } = connector;
  useEffect(() => {
    if (!needsSetup) return;
    const onVisible = () => {
      if (document.visibilityState !== "visible") return;
      void recheck();
      void reload();
    };
    document.addEventListener("visibilitychange", onVisible);
    return () => document.removeEventListener("visibilitychange", onVisible);
  }, [needsSetup, recheck, reload]);

  if (enabled === false) {
    return (
      <div className="page">
        <PageHeader title="Coach" back="#/more" />
        <Card>
          <p>Claude coach is turned off.</p>
          <a className="btn block" href="#/settings">
            Switch it on in Profile & settings
          </a>
        </Card>
      </div>
    );
  }
  // Not known yet (first open on this phone): show nothing of the coach until the server has said.
  if (enabled === undefined) {
    return <div className="page"><p className="muted">{connector.error ? "This page needs a connection the first time." : "Loading…"}</p></div>;
  }
  if (needsSetup) {
    return (
      <div className="page">
        <PageHeader title="Coach" sub="Connect your Claude account" />
        <AddCoach />
      </div>
    );
  }
  if (!connector.data && !connector.error) return <div className="page"><p className="muted">Loading…</p></div>;
  if (!data) return <div className="page">{error ? <p className="error">{error}</p> : <p className="muted">Loading…</p>}</div>;

  const [latest, ...earlier] = data.coach_notes;
  const answered = (id: number) => setData({ ...data, coach_questions: (data.coach_questions ?? []).filter((q) => q.id !== id) });

  return (
    <div className="page">
      <PageHeader title="Coach" sub="Daily review, questions and your notes" />

      <MissedReview />

      <CoachQuestions questions={data.coach_questions ?? []} onAnswered={answered} />

      <Card title={latest ? `Coach note · ${dayLabel(latest.date, today)}` : "Coach note"}>
        {latest ? <StepList text={latest.text} /> : <p className="muted small">No recent note. Ask Claude how to train, or wait for the next daily review.</p>}
        {earlier.length > 0 && <EarlierNotes notes={earlier} today={today} />}
      </Card>

      {data.coach_update && (
        <Card title="Latest daily review">
          <CoachUpdate run={data.coach_update} today={today} />
        </Card>
      )}

      {connector.data && !connector.data.automatic && <RunFromChat />}

      <Card title="Your climbing days">
        <ClimbingDaysPlanner today={today} current={data.climbing_days ?? null} onSaved={reload} />
      </Card>

      <Card title="Notes to the coach">
        <NoteToCoach onSent={sent.reload} />
        {sent.data && sent.data.length > 0 && <SentNotes notes={sent.data} today={today} />}
      </Card>

      <RoutineSetup />

      <CoachActivity />

      <PopupSetting />
      <TabSetting />
    </div>
  );
}

function EarlierNotes({ notes, today }: { notes: TodayView["coach_notes"]; today: string }) {
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <button type="button" className="link small" onClick={() => setOpen(true)}>
        Earlier notes ({notes.length})
      </button>
    );
  }
  return (
    <div className="earlier-notes">
      {notes.map((n) => (
        <div key={n.id}>
          <p className="muted small">{dayLabel(n.date, today)}</p>
          <StepList text={n.text} />
        </div>
      ))}
    </div>
  );
}

function SentNotes({ notes, today }: { notes: ClimberNote[]; today: string }) {
  const [all, setAll] = usePageState("coach.sentAll", false);
  const shown = all ? notes : notes.slice(0, SENT_SHOWN);
  return (
    <>
      <ul className="mini-list small sent-notes">
        {shown.map((n) => (
          <li key={n.id}>
            <span className="muted">{dayLabel(localDateOf(n.created_at), today)}:</span> {n.text}
          </li>
        ))}
      </ul>
      {!all && notes.length > SENT_SHOWN && (
        <button type="button" className="link small" onClick={() => setAll(true)}>
          Show all ({notes.length})
        </button>
      )}
    </>
  );
}

function PopupSetting() {
  const [on, setOn] = useState(popupsEnabled);
  return (
    <Card title="Weekly pop-up">
      <p className="small">
        The weekly "which days will you climb?" question opens as a pop-up on Today. Switched off, it only shows here, and you can still pick
        your days any time above. Saved on this phone.
      </p>
      <Chips
        options={[
          { value: "on", label: "On" },
          { value: "off", label: "Off" },
        ]}
        value={on ? "on" : "off"}
        onChange={(v) => {
          if (!v) return;
          setPopupsEnabled(v === "on");
          setOn(v === "on");
        }}
      />
    </Card>
  );
}

function TabSetting() {
  const [inMore, setInMore] = useState(coachInMore);
  return (
    <Card title="Coach tab">
      <p className="small">
        Coach is under More. You can move it into the bottom bar instead. Saved on this phone.
      </p>
      <Chips
        options={[
          { value: "bar", label: "In the bar" },
          { value: "more", label: "Under More" },
        ]}
        value={inMore ? "more" : "bar"}
        onChange={(v) => {
          if (!v) return;
          setCoachInMore(v === "more");
          setInMore(v === "more");
        }}
      />
    </Card>
  );
}
