// Start the coach review, then the issue worker, when a training session is logged.
//
// Event-driven: after every successful write from the app or MCP, the Worker calls startAfterWrite (in
// waitUntil, so the write's response isn't held up). It works out from the database what is due:
// 1. Review: the newest session hasn't been followed up yet, so POST to the review's API trigger now.
//    Sessions from the hangboard timer wait for its Save and close (POST /hangs/by-key/:key/done), because the
//    timer saves the run before the climber picks warm-up or training; a warm-up has no session row
//    (worker/timerLog.ts), so it never starts anything. If Save and close never arrives (an older app
//    version), the timer session counts from the first write TIMER_SETTLE_MIN minutes after it.
// 2. Worker: the review that followed a session has recorded its run (record_coach_run is itself an MCP
//    write). Start the issue worker only if GitHub has open issues it would work on (workerIssues).
// Everything is one user's: env.db and their own trigger, so one user's failure never touches another's. Each user
// gets at most MAX_AUTO_REVIEWS_PER_DAY automatic reviews a day (the worker follows a review, so it is bounded too).
// Each start is claimed with one INSERT ... WHERE NOT EXISTS, so concurrent writes can't start it twice, and
// is kept in routine_starts. A failed start isn't retried automatically: Run now on the Coach tab does that.

import type { ScopedDb } from "./scoped";
import { nowStamp } from "./coach";
import { COACH_OFF_MESSAGE, coachEnabled, loggedWhileOff } from "./coachSwitch";
import type { UserEnv } from "./db";
import { BadRequest } from "./errors";
import { githubEnabled, workerIssues } from "./github";
import { type RoutineName, fireRoutine, routinesAvailable } from "./routines";

// Sessions logged longer ago than this never start anything, e.g. right after this feature is deployed.
export const SESSION_WINDOW_HOURS = 12;
export const TIMER_SETTLE_MIN = 10;
// A started review that has recorded no run after this long counts as not completed (e.g. its usage ran out).
export const REVIEW_GRACE_MIN = 90;
// Automatic review starts per user in any 24 hours (#186). Run now is not counted or limited by this.
export const MAX_AUTO_REVIEWS_PER_DAY = 5;
const TIMER_SESSION = /:session$/; // client_id of a timer session (worker/timerSession.ts)

export type StartedBy = "session" | "app";
export type StartStatus = "starting" | "started" | "failed" | "skipped";

export interface RoutineStart {
  id: number;
  routine: RoutineName;
  started_by: StartedBy;
  session_id: number | null;
  status: StartStatus;
  error: string | null;
  session_url: string | null;
  created_at: string;
}

export const REVIEW_START_TEXT = "Started automatically because a training session was just logged.";
export const workerStartText = (issues: number[] | null) =>
  "Started automatically after the coach review that followed a logged training session. " +
  (issues?.length ? `Open issues to work on: ${issues.map((n) => `#${n}`).join(", ")}. ` : "") +
  "Work on every eligible issue in this run, one after another, with no per-run limit, until none are left.";

const minutesSince = (stamp: string, now: Date) => (now.getTime() - Date.parse(stamp)) / 60_000;

// Claims a start: inserts a 'starting' row unless `taken` finds one already, or the user has had their daily
// number of automatic reviews (counted in the same statement, so two writes can't both take the last one).
// Returns its id, or null.
async function claim(db: ScopedDb, routine: RoutineName, sessionId: number, taken: string, now: Date) {
  const capped = routine === "review";
  const dayAgo = nowStamp(new Date(now.getTime() - 24 * 60 * 60_000));
  const row = await db
    .prepare(
      `INSERT INTO routine_starts (routine, started_by, session_id, status, created_at)
       SELECT ?, 'session', ?, 'starting', ? WHERE NOT EXISTS (${taken})${
         capped
           ? ` AND (SELECT COUNT(*) FROM routine_starts WHERE started_by = 'session' AND routine = 'review' AND created_at > ?) < ${MAX_AUTO_REVIEWS_PER_DAY}`
           : ""
       } RETURNING id`,
    )
    .bind(routine, sessionId, nowStamp(now), sessionId, ...(capped ? [dayAgo] : []))
    .first<{ id: number }>();
  return row?.id ?? null;
}

const finish = (db: ScopedDb, id: number, status: StartStatus, error: string | null, url: string | null = null) =>
  db.prepare("UPDATE routine_starts SET status = ?, error = ?, session_url = ? WHERE id = ?").bind(status, error, url, id).run();

async function fire(env: UserEnv, id: number, routine: RoutineName, text: string, now: Date) {
  try {
    const { session_url } = await fireRoutine(env, routine, now.getTime(), text);
    await finish(env.db, id, "started", null, session_url);
  } catch (e) {
    await finish(env.db, id, "failed", (e as Error).message);
  }
}

// The newest session, if it should start a review now. `doneTimerKey`: the hang log client_id whose
// Save and close this write is.
async function sessionToReview(db: ScopedDb, now: Date, doneTimerKey?: string) {
  const s = await db
    .prepare("SELECT id, created_at, client_id FROM sessions ORDER BY id DESC LIMIT 1")
    .first<{ id: number; created_at: string; client_id: string | null }>();
  if (!s || !(minutesSince(s.created_at, now) <= SESSION_WINDOW_HOURS * 60)) return null;
  const timerDone = doneTimerKey !== undefined && s.client_id === `${doneTimerKey}:session`;
  if (s.client_id && TIMER_SESSION.test(s.client_id) && !timerDone && minutesSince(s.created_at, now) < TIMER_SETTLE_MIN) return null;
  if (await loggedWhileOff(db, s.id)) return null;
  return s.id;
}

async function startReview(env: UserEnv, now: Date, doneTimerKey?: string): Promise<boolean> {
  const sessionId = await sessionToReview(env.db, now, doneTimerKey);
  if (sessionId === null) return false;
  // Taken: a review already followed up this session or a newer one.
  const id = await claim(
    env.db,
    "review",
    sessionId,
    "SELECT 1 FROM routine_starts WHERE started_by = 'session' AND routine = 'review' AND session_id >= ?",
    now,
  );
  if (id === null) return false;
  await fire(env, id, "review", REVIEW_START_TEXT, now);
  return true;
}

async function startWorker(env: UserEnv, now: Date): Promise<boolean> {
  const review = await env.db
    .prepare(
      `SELECT session_id, created_at FROM routine_starts
       WHERE started_by = 'session' AND routine = 'review' AND status = 'started' ORDER BY id DESC LIMIT 1`,
    )
    .first<{ session_id: number; created_at: string }>();
  if (!review || !(minutesSince(review.created_at, now) <= SESSION_WINDOW_HOURS * 60)) return false;
  const recorded = await env.db
    .prepare("SELECT 1 AS done FROM coach_runs WHERE created_at >= ? LIMIT 1")
    .bind(review.created_at)
    .first<{ done: number }>();
  if (!recorded) return false; // the review is still running
  const id = await claim(
    env.db,
    "worker",
    review.session_id,
    "SELECT 1 FROM routine_starts WHERE started_by = 'session' AND routine = 'worker' AND session_id = ?",
    now,
  );
  if (id === null) return false;

  // Only start it when there's something to do. Without a GitHub token, or if GitHub can't be reached, the
  // worker decides for itself.
  let issues: number[] | null = null;
  if (githubEnabled(env)) {
    try {
      issues = await workerIssues(env);
    } catch {
      issues = null;
    }
    if (issues?.length === 0) {
      await finish(env.db, id, "skipped", "No open P0 or P1 issues to work on.");
      return true;
    }
  }
  await fire(env, id, "worker", workerStartText(issues), now);
  return true;
}

// Called after every successful write. Returns which routines it tried to start (for tests).
export async function startAfterWrite(env: UserEnv, now = new Date(), doneTimerKey?: string): Promise<RoutineName[]> {
  const available = await routinesAvailable(env);
  if (!available.review || !(await coachEnabled(env.db))) return [];
  const tried: RoutineName[] = [];
  if (await startReview(env, now, doneTimerKey)) tried.push("review");
  if (available.worker && (await startWorker(env, now))) tried.push("worker");
  return tried;
}

// "Run now" on the Coach tab. Errors go back to the app as before; a successful start is logged.
export async function startFromApp(env: UserEnv, routine: RoutineName, now = new Date()): Promise<{ session_url: string | null }> {
  if (!(await coachEnabled(env.db))) throw new BadRequest(COACH_OFF_MESSAGE);
  const result = await fireRoutine(
    env,
    routine,
    now.getTime(),
    routine === "worker" ? "Started from the app (Coach → Coach activity). Work on every eligible issue in this run, with no per-run limit." : undefined,
  );
  await env.db
    .prepare(
      `INSERT INTO routine_starts (routine, started_by, status, session_url, created_at) VALUES (?, 'app', 'started', ?, ?)`,
    )
    .bind(routine, result.session_url, nowStamp(now))
    .run()
    .catch(() => undefined); // the start already happened; a failed log line mustn't turn it into an error
  return result;
}

export interface AutoStartStatus {
  enabled: boolean; // the review's API trigger is set up, so logged sessions start it
  worker: boolean; // the issue worker follows it
  last: RoutineStart | null; // the newest automatic start
  missed: { start_id: number; reason: "failed" | "no_run"; created_at: string } | null; // an automatic review that didn't complete (#94)
  running: { routine: RoutineName; session_url: string | null; created_at: string }[]; // started recently and probably still going (#105)
}

// A routine counts as running for this long after it was started; there's no end signal for the worker.
export const RUNNING_WINDOW_MIN = 45;

// Routines started (automatically or by hand) within the window. A review stops counting once it has
// recorded a run since its start.
async function runningRoutines(db: ScopedDb, now: Date): Promise<AutoStartStatus["running"]> {
  const { results } = await db
    .prepare("SELECT routine, session_url, created_at FROM routine_starts WHERE status = 'started' ORDER BY id DESC LIMIT 10")
    .all<{ routine: RoutineName; session_url: string | null; created_at: string }>();
  const out: AutoStartStatus["running"] = [];
  const seen = new Set<string>();
  for (const r of results) {
    if (seen.has(r.routine)) continue; // only the newest start of each
    seen.add(r.routine);
    if (minutesSince(r.created_at, now) > RUNNING_WINDOW_MIN) continue;
    if (r.routine === "review") {
      const run = await db.prepare("SELECT 1 AS done FROM coach_runs WHERE created_at >= ? LIMIT 1").bind(r.created_at).first();
      if (run) continue;
    }
    out.push(r);
  }
  return out;
}

// The newest automatic review start, if it failed or never recorded a run, so the app can offer to run it
// again. Recent starts only, and any run recorded since the start clears it.
async function missedReview(db: ScopedDb, now: Date): Promise<AutoStartStatus["missed"]> {
  const r = await db
    .prepare("SELECT id, status, created_at FROM routine_starts WHERE started_by = 'session' AND routine = 'review' ORDER BY id DESC LIMIT 1")
    .first<{ id: number; status: StartStatus; created_at: string }>();
  if (!r || minutesSince(r.created_at, now) > SESSION_WINDOW_HOURS * 60) return null;
  const failed = r.status === "failed";
  if (!failed && !(r.status === "started" && minutesSince(r.created_at, now) >= REVIEW_GRACE_MIN)) return null;
  const run = await db.prepare("SELECT 1 AS done FROM coach_runs WHERE created_at >= ? LIMIT 1").bind(r.created_at).first();
  return run ? null : { start_id: r.id, reason: failed ? "failed" : "no_run", created_at: r.created_at };
}

// For the Coach tab's coach activity.
export async function autoStartStatus(env: UserEnv, now = new Date()): Promise<AutoStartStatus> {
  const available = await routinesAvailable(env);
  const status: AutoStartStatus = { enabled: available.review, worker: available.review && available.worker, last: null, missed: null, running: [] };
  if (!status.enabled || !(await coachEnabled(env.db))) return { ...status, enabled: false, worker: false };
  status.last = await env.db
    .prepare("SELECT * FROM routine_starts WHERE started_by = 'session' ORDER BY id DESC LIMIT 1")
    .first<RoutineStart>();
  status.missed = await missedReview(env.db, now);
  status.running = await runningRoutines(env.db, now);
  return status;
}
