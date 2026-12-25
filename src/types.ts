import type { PlanConflict, PlanStatus } from "../worker/plan";
import type { Readiness } from "../worker/readiness";
import type { WeekSummaryView } from "../worker/weekSummary";

export type { PlanConflict, PlanStatus, Readiness };

export interface Checkin {
  date: string;
  sleep_hours: number | null;
  sleep_quality: number | null;
  feeling: number | null;
  drinks: number | null;
  protein: "low" | "ok" | "high" | null;
  weight_kg: number | null;
  note: string | null;
}

export interface Session {
  id: number;
  date: string;
  type: string;
  duration_min: number;
  rpe: number;
  max_grade: string | null;
  notes: string | null;
  tags?: string | null; // comma-separated style tags, see worker/tags.ts
  outdoor?: number | null; // 1 = outdoors (climbing types only); missing in older cached responses = indoors
  gym?: string | null; // where it was done (#48)
  client_id?: string | null; // `key`, then `key:part1`... for the rows of one mixed session (#132)
  updated_at?: string | null; // set once edited
  benchmarks?: SessionBenchmark[]; // results entered with it (GET /sessions/:id only)
}

export interface ExpectedBenchmark {
  name: string;
  unit: string;
}

export interface SessionBenchmark {
  name: string;
  value: string;
  unit: string | null;
}

export interface HangLog {
  id: number;
  date: string;
  preset: string;
  on_s: number;
  off_s: number;
  reps: number;
  sets: number;
  set_rest_s: number;
  completed_reps: number;
  edge_mm: number | null;
  grip: string | null;
  added_kg: number | null;
  warmup?: number | null; // 1 = a warm-up for that day's climbing, no session of its own (#50)
}

export interface Preset {
  id?: number;
  name: string;
  prep_s: number;
  on_s: number;
  off_s: number;
  reps: number;
  sets: number;
  set_rest_s: number;
  edge_mm: number | null;
  grip: string | null;
  added_kg: number | null;
  notes: string | null;
  sort?: number;
}

export type Trend = "better" | "same" | "worse" | "gone";
export type RedFlag = "swelling" | "numbness" | "night_pain";

export interface InjuryUpdate {
  date: string;
  pain: number;
  trend: Trend | null;
  stiffness: number | null;
  red_flags: string | null; // comma-separated RedFlag values
  note: string | null;
}

export interface Injury {
  id: number;
  body_part: string;
  side: string | null;
  description: string | null;
  started_on: string;
  resolved_on: string | null;
  session_id?: number | null;
  session_type?: string | null;
  session_date?: string | null;
  updates?: InjuryUpdate[]; // newest first
}

export interface PlanEntry {
  id: number;
  date: string;
  title: string;
  type: string | null;
  intensity: string | null;
  details: string | null;
  duration_min?: number | null;
  // Derived by the server (worker/plan.ts); missing in responses cached by older app versions.
  status?: PlanStatus;
  auto_status?: PlanStatus;
  status_override?: PlanStatus | null;
  session_id?: number | null;
  flags?: PlanConflict[];
  expected_benchmarks?: ExpectedBenchmark[]; // tests planned that day ([] when none)
}

export interface CoachNote {
  id: number;
  date: string;
  text: string;
}

// Questions the daily coach review asks (worker/coach.ts); the Coach tab shows the open ones.
export interface CoachQuestion {
  id: number;
  question: string;
  why: string | null;
  options: string[]; // [] = free text
  allow_text: number; // 1 = a typed answer is allowed besides the chips
  multi?: number; // 1 = several chips can be picked (missing in older cached responses)
  topic?: string | null; // 'week_days:<Monday>' for the weekly question the server creates
  expires_on: string | null;
  status: "open" | "answered" | "skipped" | "expired" | "closed";
}

export interface CoachRun {
  id: number;
  outcome: "updated" | "no_change";
  summary: string | null;
  changes: string[];
  created_at: string; // UTC timestamp
}

// Settings' coach activity (GET /coach/runs, #64). The next run is an estimate: one interval after the last.
export interface CoachActivity {
  last_run: CoachRun | null;
  next_run_expected: string | null; // UTC timestamp
  interval_hours: number;
  runs: CoachRun[]; // newest first
  auto?: AutoStart; // missing from servers older than automatic starts
}

// Starting the review (then the issue worker) when a session is logged (worker/autoStart.ts).
export interface AutoStart {
  enabled: boolean;
  worker: boolean;
  last: {
    routine: "review" | "worker";
    status: "starting" | "started" | "failed" | "skipped";
    error: string | null;
    session_url: string | null;
    created_at: string;
  } | null;
  missed?: { start_id: number; reason: "failed" | "no_run"; created_at: string } | null; // an automatic review that didn't complete
  running?: { routine: "review" | "worker"; session_url: string | null; created_at: string }[]; // started recently, probably still going
}

export type FeedbackPriority = "P0" | "P1" | "P2";

export interface AppFeedback {
  id: number;
  text: string;
  status: "new" | "filed" | "duplicate" | "declined" | "waiting_approval" | "approved" | "rejected";
  // #146: items from other instances. source_name is null for the owner's own app's items.
  source_name: string | null;
  own: boolean;
  can_edit: boolean;
  can_delete: boolean;
  can_review: boolean; // owner only (#147): approve, reject or change the priority
  priority: FeedbackPriority | null; // picked when sending (#68); null = left to the coach review
  issue_number: number | null;
  issue_url: string | null;
  // Where the linked issue stands (#70); null when there's no issue or GitHub couldn't be reached.
  issue_status: "open" | "merged" | "deploying" | "live" | "closed" | null;
  reply: string | null;
  created_at: string; // UTC timestamp
}

export interface WeekLoad {
  week_start: string;
  total: number;
  finger: number; // weighted by type and style tags
  finger_raw: number; // unweighted
  sessions: number;
}

export interface LoadStats {
  last7: { total: number; finger: number; finger_raw: number };
  prev28_weekly_avg: { total: number; finger: number; finger_raw: number };
  prev_week?: { total: number; finger: number; finger_raw: number }; // the 7 days before last7 (missing in older cached responses)
  pct_vs_prev_week?: { total: number | null; finger: number | null }; // % change of last7 (#142)
  pct_vs_avg?: { total: number | null; finger: number | null };
  ratio_total: number | null;
  ratio_finger: number | null;
  history_days: number; // days from the first logged session to today, inclusive
  baseline_status: "building" | "partial" | "ok"; // < 14 days: no ratio; 14-27: provisional; 28+: ok
  ratio_provisional: boolean;
  weeks: WeekLoad[];
}

export interface TodayView {
  today: string;
  checkin: Checkin | null;
  last_checkin: Checkin | null;
  plan: PlanEntry[]; // Monday of this week to 6 days ahead
  plan_conflicts?: PlanConflict[];
  coach_notes: CoachNote[];
  sessions: Session[];
  injuries: Injury[];
  load: LoadStats;
  readiness?: Readiness; // computed by the worker (worker/readiness.ts); missing in older cached responses
  week?: WeekSummaryView; // this week so far (worker/weekSummary.ts); missing in older cached responses
  coach_questions?: CoachQuestion[]; // open questions from the daily review; missing in older cached responses
  coach_update?: CoachRun | null; // the last review that changed something
  climbing_days?: { answer: string; answered_at: string } | null; // days last picked for climbing, while they apply
}

export interface HistoryView {
  sessions: Session[];
  checkins: Checkin[];
  hangs: HangLog[];
  load: LoadStats;
  gym_colors?: { outdoor: number; gym_key: string; slot: number }[]; // #157; missing in older cached responses
}

export interface Benchmark {
  id: number;
  date: string;
  name: string;
  value: string;
  unit: string | null;
  notes: string | null;
}

export const SESSION_TYPES = [
  { value: "boulder", label: "Boulder" },
  { value: "board", label: "Board" },
  { value: "lead", label: "Lead" },
  { value: "toprope", label: "Top rope" },
  { value: "hangboard", label: "Hangboard" },
  { value: "strength", label: "Strength" },
  { value: "endurance", label: "Endurance" },
  { value: "cardio", label: "Cardio" },
  { value: "mobility", label: "Mobility" },
  { value: "other", label: "Other" },
];

// The log form offers climbing types only (#174). Other types stay valid for history, load and the coach
// (SESSION_TYPES); an existing session of another type keeps its own option visible while it is edited.
export const formTypes = (current: string[] = []) =>
  SESSION_TYPES.filter((t) => isClimbingType(t.value) || current.includes(t.value));

export const typeLabel = (t: string | null) => SESSION_TYPES.find((s) => s.value === t)?.label ?? t ?? "";

// Groups for the History calendar and mix (rope / boulder / fingers / other); defined once in worker/typeGroups.ts.
export { TYPE_GROUPS, type GroupKey, groupOf, groupInfo } from "../worker/typeGroups";
import { isClimbingType } from "../worker/typeGroups";

// Which coach routines can be started from the app (#73).
export interface CoachRoutines {
  review: boolean;
  worker: boolean;
}
