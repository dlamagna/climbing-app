// The Load page (#173): what-if load numbers and the weekly load / sleep / drinks rows. Pure (no D1, no DOM; unit
// tested in loadSim.test.ts) and run by the app. No load or ramp formula lives here: the numbers come from
// computeLoadStats (load.ts, what the coach gets) and the thresholds from readiness.ts.

import { type BaselineStatus, type LoadRow, type LoadStats, type WeekLoad, addDays, computeLoadStats } from "./load";
import { rampPoints } from "./readiness";
import { type WeekCheckin, DRINKS_CAP } from "./weekSummary";

export const LOAD_PAGE_WEEKS = 8; // the same span as History

// GET /api/load: what computeLoadStats reads, rather than its result, so hypothetical sessions can be added.
export interface LoadInputs {
  today: string;
  rows: LoadRow[];
  first_session_date: string | null;
  checkins: WeekCheckin[];
}

export interface PlannedSession {
  type: string;
  duration_min: number;
  rpe: number;
}

export type SimMode = "session" | "week";

export const currentLoad = (d: LoadInputs) => computeLoadStats(d.rows, d.today, d.first_session_date, LOAD_PAGE_WEEKS);

// "session": the sessions happen today, on top of what is logged. "week": they make up the next 7 days, and the
// numbers are the ones on the last of those days, so the usual week is the 4 weeks ending today. Nothing is saved.
export function simulate(d: LoadInputs, sessions: readonly PlannedSession[], mode: SimMode): LoadStats {
  const date = mode === "session" ? d.today : addDays(d.today, 1); // any day of the next week gives the same numbers
  const at = mode === "session" ? d.today : addDays(d.today, 7);
  const added = sessions.map((s) => ({ date, type: s.type, load: s.duration_min * s.rpe }));
  const first = d.first_session_date ?? (added.length ? date : null);
  return computeLoadStats([...d.rows, ...added], at, first, LOAD_PAGE_WEEKS);
}

export type RampLevel = "unknown" | "none" | "fast" | "hard";

// The same cut-offs as readiness (and so the coach), on whichever of total and finger load is ramping more.
export function rampLevel(load: { ratio_total: number | null; ratio_finger: number | null; baseline_status: BaselineStatus }): RampLevel {
  if (load.baseline_status === "building" || (load.ratio_total === null && load.ratio_finger === null)) return "unknown";
  const points = Math.max(rampPoints(load.ratio_total, load.baseline_status), rampPoints(load.ratio_finger, load.baseline_status));
  return points >= 2 ? "hard" : points === 1 ? "fast" : "none";
}

export interface LoadWeek extends WeekLoad {
  sleep_hours: number | null; // average over the nights with hours; null when none
  nights: number;
  drinks: number | null; // total; null when not recorded that week
  drinks_capped: boolean; // a "5+" day: the total is a minimum
}

// One row per week of load.weeks. A check-in dated D holds the night before D and the drinks of the day before,
// and counts to D's week, as in the weekly summary (weekSummary.ts).
export function loadWeeks(weeks: readonly WeekLoad[], checkins: readonly WeekCheckin[]): LoadWeek[] {
  const known = (xs: (number | null | undefined)[]) => xs.filter((x): x is number => typeof x === "number");
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  return weeks.map((w) => {
    const end = addDays(w.week_start, 6);
    const mine = checkins.filter((c) => c.date >= w.week_start && c.date <= end);
    const hours = known(mine.map((c) => c.sleep_hours));
    const drinks = known(mine.map((c) => c.drinks));
    return {
      ...w,
      sleep_hours: hours.length ? Math.round((sum(hours) / hours.length) * 10) / 10 : null,
      nights: hours.length,
      drinks: drinks.length ? sum(drinks) : null,
      drinks_capped: drinks.some((n) => n >= DRINKS_CAP),
    };
  });
}
