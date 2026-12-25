// Data access shared by the phone app's REST API and the MCP server.

import type { ScopedDb } from "./scoped";
import {
  type BenchmarkResult,
  type ExpectedBenchmark,
  decodeExpected,
  encodeExpected,
  missingBenchmarks,
  parseExpectedBenchmarks,
} from "./benchmarks";
import { CHECKIN_COLUMNS, checkinUpsertSql } from "./checkins";
import { climbingDaysContext, currentClimbingDays, ensureWeeklyQuestion, lastRun, lastUpdate, openQuestions, pendingQuestions } from "./coach";
import { COACH_KEY, coachEnabled } from "./coachSwitch";
import { connectorUsed } from "./connector";
import { FINGER_TYPES, addDays, computeLoadStats, loadWindow, mondayOf, type LoadRow } from "./load";
import { LOAD_PAGE_WEEKS, type LoadInputs } from "./loadSim";
import { CLIMB_DAYS_AHEAD } from "./coachTopics";
import { type GradedSession, gradeProgress, parseGrade } from "./grades";
import { allColumns } from "./partial";
import { type PlanRow, type PlanStatus, type SessionRow, adherence, planView, weekSummary } from "./plan";
import { type ReadinessCheckin, type ReadinessInjury, readiness } from "./readiness";
import { type KnownGym, canonicalGym, normalizeGym } from "./gyms";
import { SESSION_COLUMNS, outdoorColumn, requirePlanEntry, updateSessionFields } from "./sessions";
import { type MixSession, mixWindows } from "./typeGroups";
import { type WeekCheckin, computeWeekSummary } from "./weekSummary";

export { FINGER_TYPES, addDays, mondayOf, type WeekLoad } from "./load";

export type { Env, UserEnv } from "./requestDb";

type Row = Record<string, unknown>;

export function todayIn(timeZone: string | undefined): string {
  try {
    return new Intl.DateTimeFormat("en-CA", { timeZone: timeZone || "UTC" }).format(new Date());
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

async function all<T = Row>(db: ScopedDb, sql: string, ...params: unknown[]): Promise<T[]> {
  const { results } = await db.prepare(sql).bind(...params).all<T>();
  return results;
}

export async function getProfile(db: ScopedDb): Promise<Record<string, string>> {
  const rows = await all<{ key: string; value: string }>(db, "SELECT key, value FROM profile ORDER BY key");
  return Object.fromEntries(rows.filter((r) => r.key !== COACH_KEY).map((r) => [r.key, r.value])); // the switch isn't a fact
}

export async function updateProfile(db: ScopedDb, values: Record<string, string | null>) {
  const facts = Object.entries(values).filter(([key]) => key !== COACH_KEY); // only setCoachEnabled writes it
  const stmts = facts.map(([key, value]) =>
    value === null || value === ""
      ? db.prepare("DELETE FROM profile WHERE key = ?").bind(key)
      : db
          .prepare(
            `INSERT INTO profile (key, value) VALUES (?, ?)
             ON CONFLICT (user_id, key) DO UPDATE SET value = excluded.value,
               updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')`,
          )
          .bind(key, String(value)),
  );
  if (stmts.length) await db.batch(stmts);
}

export interface Checkin {
  sleep_hours?: number | null;
  sleep_quality?: number | null;
  feeling?: number | null;
  drinks?: number | null;
  protein?: string | null;
  weight_kg?: number | null;
  note?: string | null;
}

// The app saves the whole form, so every column is written (missing ones as null). MCP's partial
// update uses the same builder with only the fields it was given (worker/checkins.ts).
function checkinStmt(db: ScopedDb, date: string, c: Checkin) {
  const { sql, params } = checkinUpsertSql(date, allColumns(CHECKIN_COLUMNS, c as Record<string, unknown>));
  return db.prepare(sql).bind(...params);
}

export async function upsertCheckin(db: ScopedDb, date: string, c: Checkin) {
  await checkinStmt(db, date, c).run();
}

// Moves a check-in to another day (still one per day: it replaces whatever was on the new date).
export async function moveCheckin(db: ScopedDb, from: string, to: string, c: Checkin) {
  await db.batch([checkinStmt(db, to, c), db.prepare("DELETE FROM checkins WHERE date = ?").bind(from)]);
}

export interface Session {
  date: string;
  type: string;
  duration_min: number;
  rpe: number;
  max_grade?: string | null;
  notes?: string | null;
  plan_id?: number | null; // pinned link to a plan entry (see worker/plan.ts); NULL = auto-matched
  tags?: string | null; // column value: comma-separated, see worker/tags.ts
  outdoor?: number | boolean | null; // 1/true = outdoors; missing = indoors (climbing types only, see worker/sessions.ts)
  gym?: string | null; // free text (#48); pass it through resolveGym first
}

// clientId makes the insert idempotent: replaying the same write returns the original row's id.
export async function insertSession(db: ScopedDb, s: Session, clientId: string | null = null): Promise<number> {
  // A replay returns the stored row before anything is checked: its plan entry may be gone by now.
  if (clientId !== null) {
    const stored = await db.prepare("SELECT id FROM sessions WHERE client_id = ?").bind(clientId).first<{ id: number }>();
    if (stored) return stored.id;
  }
  await requirePlanEntry(db, s.plan_id);
  const row = await db
    .prepare(
      `INSERT INTO sessions (date, type, duration_min, rpe, max_grade, notes, plan_id, tags, outdoor, gym, client_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (user_id, client_id) DO NOTHING RETURNING id`,
    )
    .bind(
      s.date, s.type, s.duration_min, s.rpe, s.max_grade ?? null, s.notes ?? null, s.plan_id ?? null, s.tags ?? null,
      outdoorColumn(s.outdoor), normalizeGym(s.gym), clientId,
    )
    .first<{ id: number }>();
  return row?.id ?? (await idForClientId(db, "sessions", clientId!));
}

// Gyms used so far (#48), most recently used first: the app's dropdown and get_overview's gyms.
// Indoor sessions give gyms, outdoor ones give locations (#120): the same column, listed separately by the
// outdoor flag, so a gym is never offered as a location or the other way round.
export async function knownGyms(db: ScopedDb, outdoor = false): Promise<KnownGym[]> {
  return all<KnownGym>(
    db,
    "SELECT gym AS name, COUNT(*) AS sessions, MAX(date) AS last_used FROM sessions WHERE gym IS NOT NULL AND COALESCE(outdoor, 0) = ? GROUP BY gym ORDER BY last_used DESC, sessions DESC",
    outdoor ? 1 : 0,
  );
}

// A gym typed with different case, accents or spacing is stored with the existing spelling.
export async function resolveGym(db: ScopedDb, input: unknown, outdoor = false): Promise<string | null> {
  if (normalizeGym(input) === null) return null;
  return canonicalGym(input, (await knownGyms(db, outdoor)).map((g) => g.name));
}

export async function idForClientId(db: ScopedDb, table: "sessions" | "hang_logs" | "injuries", clientId: string): Promise<number> {
  const row = await db.prepare(`SELECT id FROM ${table} WHERE client_id = ?`).bind(clientId).first<{ id: number }>();
  return row!.id;
}

// The app's edit form sends every field; see worker/sessions.ts for the column whitelist. plan_id is the
// exception: only changed when passed (the edit form doesn't send it), so an edit keeps a pinned plan link.
// outdoor is NOT NULL: missing means indoors, like a missing optional field is cleared.
export async function updateSession(db: ScopedDb, id: number, s: Session): Promise<boolean> {
  const values = allColumns(SESSION_COLUMNS.filter((c) => c !== "plan_id"), s as unknown as Record<string, unknown>);
  if (s.plan_id !== undefined) values.plan_id = s.plan_id;
  values.outdoor = outdoorColumn(s.outdoor);
  return (await updateSessionFields(db, id, values)) !== null;
}

export interface PlanEntry {
  date: string;
  title: string;
  type?: string | null;
  intensity?: string | null;
  details?: string | null;
  duration_min?: number | null;
  expected_benchmarks?: ExpectedBenchmark[] | null; // tests planned that day, see worker/benchmarks.ts
}

export type PlanSource = "coach" | "app";

export interface SetPlanOptions {
  source: PlanSource; // who is writing: Claude via MCP, or the climber in the app
  keepAppEntries?: boolean; // when replacing, keep entries added by hand or with a status picked by hand (#52)
}

// Writes plan entries. With replaceDates, existing entries on those dates are removed first,
// so re-planning a week doesn't leave duplicates behind (their status overrides and pinned session links go
// with them; statuses are re-derived against the new entries). keepAppEntries limits that to coach entries
// (source 'coach', or NULL from before the column existed) with no status override.
export async function setPlan(db: ScopedDb, entries: PlanEntry[], replaceDates: boolean, opts: SetPlanOptions) {
  const dates = [...new Set(entries.map((e) => e.date))];
  const expected = entries.map((e) => encodeExpected(parseExpectedBenchmarks(e.expected_benchmarks)));
  const replace = opts.keepAppEntries
    ? "DELETE FROM plan WHERE date = ? AND (source IS NULL OR source = 'coach') AND status_override IS NULL"
    : "DELETE FROM plan WHERE date = ?";
  const stmts = [
    ...(replaceDates ? dates.map((d) => db.prepare(replace).bind(d)) : []),
    ...entries.map((e, i) =>
      db
        .prepare(
          "INSERT INTO plan (date, title, type, intensity, details, duration_min, expected_benchmarks, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        )
        .bind(e.date, e.title, e.type ?? null, e.intensity ?? null, e.details ?? null, e.duration_min ?? null, expected[i], opts.source),
    ),
  ];
  if (stmts.length) await db.batch(stmts);
}

const minDate = (a: string, b: string) => (a < b ? a : b);
const maxDate = (a: string, b: string) => (a > b ? a : b);

// Plan entries from..to with their derived status and conflict flags (worker/plan.ts), and expected_benchmarks
// as a list ([] when none) rather than the stored JSON. Reads a wider window so conflicts see the last week
// and the next planned days whatever range the caller asked for.
export async function getPlan(db: ScopedDb, from: string, to: string, today: string) {
  const lo = minDate(from, addDays(today, -7));
  const hi = maxDate(to, addDays(today, 14));
  const [entries, sessions] = await Promise.all([
    all<PlanRow & Row>(db, "SELECT * FROM plan WHERE date BETWEEN ? AND ? ORDER BY date, id", lo, hi).then((rows) =>
      rows.map((r) => ({ ...r, expected_benchmarks: decodeExpected(r.expected_benchmarks) })),
    ),
    all<SessionRow>(
      db,
      `SELECT id, date, type, duration_min, rpe, plan_id, gym FROM sessions
       WHERE date BETWEEN ? AND ? OR plan_id IN (SELECT id FROM plan WHERE date BETWEEN ? AND ?) ORDER BY id`,
      lo, hi, lo, hi,
    ),
  ]);
  const view = planView(entries, sessions, today);
  return {
    entries: view.entries.filter((e) => e.date >= from && e.date <= to),
    all: view.entries,
    sessions,
    conflicts: view.conflicts,
  };
}

// Hand-picked status for a plan entry; null goes back to automatic.
export async function setPlanStatus(db: ScopedDb, id: number, status: PlanStatus | null): Promise<boolean> {
  const { meta } = await db.prepare("UPDATE plan SET status_override = ? WHERE id = ?").bind(status, id).run();
  return meta.changes > 0;
}

// Benchmark results entered with a session: upserted per (session, name) with the session's date, cleared
// ones removed. (Editing a session's date moves its results too, see updateSessionFields.)
export function sessionBenchmarkStmts(
  db: ScopedDb,
  sessionId: number,
  date: string,
  writes: { save: BenchmarkResult[]; clear: string[] },
) {
  return [
    ...writes.clear.map((name) =>
      db.prepare("DELETE FROM benchmarks WHERE session_id = ? AND name = ?").bind(sessionId, name),
    ),
    ...writes.save.map((b) =>
      db
        .prepare(
          `INSERT INTO benchmarks (date, name, value, unit, session_id) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (session_id, name) DO UPDATE SET date = excluded.date, value = excluded.value, unit = excluded.unit`,
        )
        .bind(date, b.name, b.value, b.unit, sessionId),
    ),
  ];
}

export async function addCoachNote(db: ScopedDb, date: string, text: string): Promise<number> {
  const row = await db
    .prepare("INSERT INTO coach_notes (date, text) VALUES (?, ?) RETURNING id")
    .bind(date, text)
    .first<{ id: number }>();
  return row!.id;
}

// Each update carries the load of the day before, so Claude can tell whether a session aggravated it.
export async function activeInjuries(db: ScopedDb) {
  const injuries = await all<Row & { id: number }>(
    db,
    `SELECT i.*, s.date AS session_date, s.type AS session_type, s.duration_min AS session_duration_min,
       s.rpe AS session_rpe
     FROM injuries i LEFT JOIN sessions s ON s.id = i.session_id
     WHERE i.resolved_on IS NULL ORDER BY i.started_on, i.id`,
  );
  const fingerTypes = FINGER_TYPES.map((t) => `'${t}'`).join(", ");
  for (const inj of injuries) {
    inj.updates = await all(
      db,
      `SELECT u.date, u.pain, u.trend, u.stiffness, u.red_flags, u.note,
         (SELECT SUM(duration_min * rpe) FROM sessions WHERE date = date(u.date, '-1 day')) AS load_day_before,
         (SELECT SUM(duration_min * rpe) FROM sessions
          WHERE date = date(u.date, '-1 day') AND type IN (${fingerTypes})) AS finger_load_day_before
       FROM injury_updates u WHERE u.injury_id = ? ORDER BY u.date DESC, u.id DESC LIMIT 14`,
      inj.id,
    );
  }
  return injuries;
}

// Training load stats (7-day vs previous 28 days, with a cold-start baseline); see worker/load.ts.
export async function loadStats(db: ScopedDb, today: string, weeks = 6) {
  const { rows, first } = await loadRows(db, today, weeks);
  return computeLoadStats(rows, today, first, weeks);
}

// What computeLoadStats reads for `weeks` weeks ending today.
async function loadRows(db: ScopedDb, today: string, weeks: number) {
  const { from, to } = loadWindow(today, weeks);
  const [rows, first] = await Promise.all([
    all<LoadRow>(db, "SELECT date, type, duration_min * rpe AS load, tags FROM sessions WHERE date BETWEEN ? AND ?", from, to),
    db.prepare("SELECT MIN(date) AS first FROM sessions WHERE date <= ?").bind(today).first<{ first: string | null }>(),
  ]);
  return { rows, first: first?.first ?? null };
}

// The Load page (#173): the inputs rather than the numbers, so the app can run computeLoadStats on them with
// hypothetical sessions added (worker/loadSim.ts), plus the check-ins' sleep and drinks for the same weeks.
export async function loadPageView(db: ScopedDb, today: string): Promise<LoadInputs> {
  const { from } = loadWindow(today, LOAD_PAGE_WEEKS);
  const [load, checkins] = await Promise.all([
    loadRows(db, today, LOAD_PAGE_WEEKS),
    all<WeekCheckin>(db, "SELECT date, sleep_hours, sleep_quality, drinks FROM checkins WHERE date BETWEEN ? AND ? ORDER BY date", from, today),
  ]);
  return { today, rows: load.rows, first_session_date: load.first, checkins };
}

export const sessionsBetween = (db: ScopedDb, from: string, to: string) =>
  all(db, "SELECT * FROM sessions WHERE date BETWEEN ? AND ? ORDER BY date DESC, id DESC", from, to);

export async function history(db: ScopedDb, from: string, to: string) {
  const [sessions, checkins, hangs] = await Promise.all([
    sessionsBetween(db, from, to),
    all(db, "SELECT * FROM checkins WHERE date BETWEEN ? AND ? ORDER BY date DESC", from, to),
    all(db, "SELECT * FROM hang_logs WHERE date BETWEEN ? AND ? ORDER BY date DESC, id DESC", from, to),
  ]);
  return { sessions, checkins, hangs };
}

// Check-ins dated Monday to today, for the weekly summary.
const weekCheckins = (db: ScopedDb, today: string) =>
  all<WeekCheckin>(db, "SELECT date, sleep_hours, sleep_quality, drinks FROM checkins WHERE date BETWEEN ? AND ? ORDER BY date", mondayOf(today), today);

// The weekly summary (worker/weekSummary.ts), the same for the app and the coach. getPlan's entries and sessions
// always cover Monday to Sunday of this week, and load.weeks ends with this week.
function weekSummaryOf(
  today: string,
  checkins: WeekCheckin[],
  load: Awaited<ReturnType<typeof loadStats>>,
  plan: Awaited<ReturnType<typeof getPlan>>,
) {
  return computeWeekSummary({ today, checkins, sessions: plan.sessions, plan: plan.all, load });
}

export async function todayView(db: ScopedDb, today: string) {
  // The weekly "which days" question (#54), before reading questions. Not before a coach is connected (#148),
  // nor while the coach is switched off.
  if ((await connectorUsed(db)) && (await coachEnabled(db))) await ensureWeeklyQuestion(db, today);
  const [checkin, lastCheckin, plan, coachNotes, sessions, injuries, load, week, questions, coachUpdate, climbingDays] = await Promise.all([
    db.prepare("SELECT * FROM checkins WHERE date = ?").bind(today).first(),
    db.prepare("SELECT * FROM checkins WHERE date < ? ORDER BY date DESC LIMIT 1").bind(today).first(),
    getPlan(db, mondayOf(today), addDays(today, 6), today), // from Monday for the week-so-far line
    all(db, "SELECT * FROM coach_notes WHERE date >= ? ORDER BY date DESC, id DESC LIMIT 3", addDays(today, -1)),
    all(db, "SELECT * FROM sessions WHERE date = ? ORDER BY id", today),
    activeInjuries(db),
    loadStats(db, today, 4),
    weekCheckins(db, today),
    openQuestions(db, today),
    lastUpdate(db),
    currentClimbingDays(db, today),
  ]);
  return {
    today,
    checkin,
    last_checkin: lastCheckin,
    plan: plan.entries,
    plan_conflicts: plan.conflicts,
    coach_notes: coachNotes,
    sessions,
    injuries,
    load,
    readiness: todayReadiness(today, checkin, load, plan, injuries),
    week: weekSummaryOf(today, week, load, plan),
    coach_questions: questions,
    coach_update: coachUpdate, // the last daily review that changed something (#52)
    climbing_days: climbingDays, // the days last picked for climbing (#54, #56), while they still apply
  };
}

// The same call for the app and the coach (worker/readiness.ts). getPlan's sessions and entries always cover
// the last 7 days, which is all readiness looks at.
function todayReadiness(
  today: string,
  checkin: unknown,
  load: Awaited<ReturnType<typeof loadStats>>,
  plan: Awaited<ReturnType<typeof getPlan>>,
  injuries: Row[],
) {
  return readiness((checkin as ReadinessCheckin | null) ?? null, load, plan.sessions, {
    today,
    injuries: injuries as unknown as ReadinessInjury[],
    plan: plan.all,
  });
}

// Everything Claude needs to answer "how should I train today?" in one call.
export async function overview(db: ScopedDb, today: string, days: number) {
  const from = addDays(today, -(days - 1));
  const [profile, injuries, load, hist, plan, coachNotes, benchmarks, resolved, tests, mixRows, week, gyms, locations, questions, run, picked, graded] = await Promise.all([
    getProfile(db),
    activeInjuries(db),
    loadStats(db, today, 6),
    history(db, from, today),
    getPlan(db, from, addDays(today, Math.max(7, CLIMB_DAYS_AHEAD - 1)), today), // as far as climbing days can be picked (#56)
    all(db, "SELECT date, text FROM coach_notes ORDER BY date DESC, id DESC LIMIT 5"),
    all(db, "SELECT date, name, value, unit, notes FROM benchmarks ORDER BY date DESC, id DESC LIMIT 30"),
    all(db, "SELECT body_part, side, started_on, resolved_on FROM injuries WHERE resolved_on IS NOT NULL ORDER BY resolved_on DESC, id LIMIT 5"),
    benchmarkOverview(db, today),
    all<MixSession>(db, "SELECT date, type, duration_min, rpe, outdoor FROM sessions WHERE date BETWEEN ? AND ? ORDER BY id", addDays(today, -27), today),
    weekCheckins(db, today),
    knownGyms(db),
    knownGyms(db, true),
    pendingQuestions(db, today),
    lastRun(db),
    currentClimbingDays(db, today),
    all<GradedSession>(db, "SELECT date, type, max_grade FROM sessions WHERE max_grade IS NOT NULL AND date <= ? ORDER BY id", today),
  ]);
  return {
    today,
    weekday: new Date(`${today}T00:00:00Z`).toLocaleDateString("en-GB", { weekday: "long", timeZone: "UTC" }),
    profile,
    active_injuries: injuries,
    recently_resolved_injuries: resolved,
    training_load: load,
    readiness: todayReadiness(today, hist.checkins.find((c) => c.date === today), load, plan, injuries),
    mix: mixWindows(mixRows, today),
    checkins: hist.checkins,
    sessions: hist.sessions.map(withGrade),
    grade_progress: gradeProgress(graded, today),
    gyms,
    locations,
    hangboard: hist.hangs,
    plan_past_and_next_9_days: plan.entries,
    plan_adherence: adherence(plan.all, plan.sessions, from, today),
    plan_week_so_far: weekSummary(plan.all, today),
    week_summary: weekSummaryOf(today, week, load, plan),
    plan_conflicts: plan.conflicts,
    recent_coach_notes: coachNotes,
    benchmarks,
    ...tests,
    coach: {
      open_questions: questions.open,
      answered_questions: questions.answered,
      last_run: run,
      climbing_days: climbingDaysContext(picked), // the climber's latest pick of climbing days, as dates (#56)
    },
  };
}

// max_grade normalised at read time (worker/grades.ts), on the sessions it can read.
function withGrade(s: Row) {
  const grade = parseGrade(s.max_grade, s.type);
  return grade ? { ...s, grade } : s;
}

// Benchmark names already in use (so planned tests reuse them and charts line up) and planned tests from
// the last 7 days that have no result yet (so the coach can reschedule them).
async function benchmarkOverview(db: ScopedDb, today: string) {
  const [names, plan, logged] = await Promise.all([
    all(db, "SELECT name, unit, COUNT(*) AS results, MAX(date) AS last_date FROM benchmarks GROUP BY name, unit ORDER BY name"),
    all<{ date: string; title: string; expected_benchmarks: string }>(
      db,
      "SELECT date, title, expected_benchmarks FROM plan WHERE date BETWEEN ? AND ? AND expected_benchmarks IS NOT NULL ORDER BY id",
      addDays(today, -7),
      addDays(today, -1),
    ).then((rows) => rows.map((r) => ({ ...r, expected_benchmarks: decodeExpected(r.expected_benchmarks) }))),
    all<{ date: string; name: string }>(db, "SELECT date, name FROM benchmarks WHERE date BETWEEN ? AND ? ORDER BY id", addDays(today, -7), today),
  ]);
  return { benchmark_names: names, missing_benchmarks_last_7_days: missingBenchmarks(plan, logged, today, 7) };
}
