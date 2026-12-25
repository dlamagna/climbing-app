// The Load page (#173, under More): load statistics next to sleep and drinks, and a what-if simulator. Every
// number comes from worker/loadSim.ts, which runs the coach's own load functions; nothing here is saved.
import { useApi } from "../api";
import { LoadWeeks } from "../components/LoadWeeks";
import { Card, Chips, Field, PageHeader, Stepper, range } from "../components/ui";
import { localToday } from "../dates";
import { baselineNote } from "../progress";
import { type LoadStats, formTypes, typeLabel } from "../types";
import { usePageState } from "../usePageState";
import { formatMinutes } from "../../worker/typeGroups";
import {
  type LoadInputs,
  type PlannedSession,
  type RampLevel,
  type SimMode,
  currentLoad,
  loadWeeks,
  rampLevel,
  simulate,
} from "../../worker/loadSim";
import { ChangeBadge } from "./Today";
import { effortHint } from "./Log";

const VERDICTS: Record<RampLevel, { tone: string; text: string }> = {
  unknown: { tone: "muted", text: "Not enough history to judge a ramp yet" },
  none: { tone: "", text: "Not a hard ramp" },
  fast: { tone: "warn", text: "Fast ramp" },
  hard: { tone: "bad", text: "Hard ramp" },
};

const times = (ratio: number | null) => (ratio === null ? "–" : `${ratio}×`);

// Total and finger load over 7 days against the usual week, with the verdict.
function Numbers({ load, versus }: { load: LoadStats; versus: string }) {
  const verdict = VERDICTS[rampLevel(load)];
  const building = load.baseline_status === "building";
  const rows = [
    { key: "total", label: "Total", ratio: load.ratio_total },
    { key: "finger", label: "Fingers", ratio: load.ratio_finger },
  ] as const;
  const note = baselineNote(load);
  return (
    <>
      <p className={`summary ${verdict.tone}`}>
        {verdict.text}
        {load.ratio_provisional && " (provisional)"}
      </p>
      <table className="load-table">
        <thead>
          <tr>
            <th scope="col">Load</th>
            <th scope="col">7 days</th>
            <th scope="col">Usual week</th>
            <th scope="col">Ratio</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key}>
              <th scope="row">{r.label}</th>
              <td>{load.last7[r.key]}</td>
              <td>{building ? "–" : load.prev28_weekly_avg[r.key]}</td>
              <td>{times(r.ratio)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="load-changes small">
        <ChangeBadge pct={load.pct_vs_avg?.total} versus="usual week" />
        <ChangeBadge pct={load.pct_vs_prev_week?.total} versus={versus} />
      </div>
      {!building && load.ratio_finger === null && load.last7.finger > 0 && (
        <p className="small warn">No finger load in the usual week to compare with.</p>
      )}
      {note && <p className="muted small">{note}</p>}
    </>
  );
}

function Simulator({ data }: { data: LoadInputs }) {
  const [mode, setMode] = usePageState<SimMode>("load.mode", "session");
  const [type, setType] = usePageState("load.type", "boulder");
  const [duration, setDuration] = usePageState("load.duration", 90);
  const [rpe, setRpe] = usePageState("load.rpe", 6);
  const [week, setWeek] = usePageState<PlannedSession[]>("load.week", []);
  const draft = { type, duration_min: duration, rpe };
  const sessions = mode === "session" ? [draft] : week;

  return (
    <Card title="What if…">
      <Chips
        options={[
          { value: "session", label: "One session today" },
          { value: "week", label: "A week" },
        ]}
        value={mode}
        onChange={(v) => v && setMode(v)}
      />
      <Field label="Type">
        <Chips wrap options={formTypes(["hangboard"])} value={type} onChange={(v) => v && setType(v)} />
      </Field>
      <Field label="Minutes">
        <Stepper value={duration} onChange={setDuration} step={15} min={15} max={600} />
      </Field>
      <Field label="Effort" hint={effortHint(rpe)}>
        <Chips wrap options={range(1, 10).map((n) => ({ value: n, label: String(n) }))} value={rpe} onChange={(v) => v && setRpe(v)} />
      </Field>
      {mode === "week" && (
        <>
          <button type="button" className="btn" onClick={() => setWeek([...week, draft])}>
            Add to week
          </button>
          {week.length > 0 && (
            <ul className="mini-list" aria-label="Sessions in the week">
              {week.map((s, i) => (
                <li key={i} className="load-planned">
                  <span>
                    {typeLabel(s.type)} · {formatMinutes(s.duration_min)} · effort {s.rpe}
                  </span>
                  <button type="button" className="link" aria-label={`Remove session ${i + 1}`} onClick={() => setWeek(week.filter((_, j) => j !== i))}>
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <section className="load-result" aria-label="What-if result" aria-live="polite">
        {sessions.length ? (
          <Numbers load={simulate(data, sessions, mode)} versus={mode === "week" ? "your last 7 days" : "previous week"} />
        ) : (
          <p className="muted small">Add the sessions of a week to see how it compares.</p>
        )}
      </section>
      <p className="muted small">
        {mode === "session" ? "Added on top of the last 7 days." : "Taken as your next 7 days, against the 4 weeks up to today."} Nothing is saved.
      </p>
    </Card>
  );
}

export default function Load() {
  const today = localToday();
  const { data, error } = useApi<LoadInputs>(`/load?date=${today}`);

  if (!data) {
    return (
      <div className="page">
        <PageHeader title="Load" back="#/more" />
        {error ? <p className="error">{error}</p> : <p className="muted">Loading…</p>}
      </div>
    );
  }
  const load = currentLoad(data);

  return (
    <div className="page">
      <PageHeader title="Load" sub="Training load next to sleep and drinks" back="#/more" />
      <Card title="Last 7 days">
        {load.history_days ? (
          <Numbers load={load} versus="previous week" />
        ) : (
          <p className="muted small">Log a session and your training load shows up here.</p>
        )}
        <p className="muted small">
          Load = minutes × effort. Finger load is weighted by type and style tags. A ratio above 1.3× is a fast ramp, above 1.5× a hard one, the same
          cut-offs as the coach uses.
        </p>
      </Card>
      <Simulator data={data} />
      <Card title="Week by week">
        <LoadWeeks weeks={loadWeeks(load.weeks, data.checkins)} />
      </Card>
    </div>
  );
}
