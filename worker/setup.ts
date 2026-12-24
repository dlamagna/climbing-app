import type { ScopedDb } from "./scoped";
// Whether nothing has been logged or filled in yet, so the app shows its welcome steps (#150). The profile's
// timezone doesn't count: the app sets it by itself. Timer presets and coach questions are created by the
// server, so they don't count either.

const USER_TABLES = [
  "sessions",
  "checkins",
  "hang_logs",
  "injuries",
  "plan",
  "benchmarks",
  "coach_notes",
  "climber_notes",
  "app_feedback",
];

export const FRESH_SQL = `SELECT ${[
  ...USER_TABLES.map((t) => `EXISTS (SELECT 1 FROM ${t})`),
  "EXISTS (SELECT 1 FROM profile WHERE key NOT IN ('timezone', 'coach_enabled'))",
].join(" OR ")} AS used`;

export async function isFresh(db: ScopedDb): Promise<boolean> {
  return !(await db.prepare(FRESH_SQL).first<number>("used"));
}
