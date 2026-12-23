// Migration 0024 (#181): natural keys include the user. Applies the migrations before it, inserts made-up rows,
// applies it, and checks nothing was lost, no foreign key is broken, and two users can share a key.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";

const dir = join(import.meta.dirname, "..", "migrations");
const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
const N = "0024_natural_keys.sql";

function dbBeforeAndAfter() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const f of files.filter((f) => f < N)) db.exec(readFileSync(join(dir, f), "utf8"));
  return { db, apply: () => db.exec(readFileSync(join(dir, N), "utf8")) };
}

const rows = (db: DatabaseSync, sql: string) => db.prepare(sql).all() as Record<string, unknown>[];
const count = (db: DatabaseSync, t: string) => (rows(db, `SELECT COUNT(*) AS n FROM ${t}`)[0].n as number);

describe("0024_natural_keys", () => {
  it("keeps every row of the rebuilt tables and every child of the untouched parents", () => {
    const { db, apply } = dbBeforeAndAfter();
    db.exec(`
      INSERT INTO checkins (date, sleep_hours, feeling, note) VALUES ('2026-01-05', 7.5, 4, 'made-up'), ('2026-01-06', 6, 2, NULL);
      INSERT INTO profile (key, value) VALUES ('goal', 'made-up goal'), ('level', 'made-up level');
      INSERT INTO connector_use (id) VALUES (1);
      INSERT INTO _routine_secrets (routine, url, token) VALUES ('review', 'made-up-url', 'made-up-token');
      INSERT INTO sessions (date, type, duration_min, rpe, client_id) VALUES ('2026-01-05', 'boulder', 60, 6, 'c1');
      INSERT INTO injuries (body_part, started_on, client_id, session_id) VALUES ('made-up', '2026-01-05', 'i1', 1);
      INSERT INTO injury_updates (injury_id, date, pain) VALUES (1, '2026-01-06', 2);
      INSERT INTO coach_runs (outcome, seen_through) VALUES ('no_change', '2026-01-05T00:00:00Z');
      INSERT INTO coach_questions (question, topic, run_id) VALUES ('made-up?', 't1', 1);
    `);
    const before = Object.fromEntries(
      ["checkins", "profile", "connector_use", "_routine_secrets", "sessions", "injuries", "injury_updates", "coach_questions"].map((t) => [
        t,
        rows(db, `SELECT * FROM ${t} ORDER BY 1, 2`),
      ]),
    );
    apply();
    for (const [t, was] of Object.entries(before)) {
      expect(count(db, t)).toBe(was.length);
      const now = rows(db, `SELECT * FROM ${t} ORDER BY 1, 2`);
      // every old column keeps its value (the order of columns may differ, so compare by name)
      now.forEach((r, i) => expect(r).toMatchObject(was[i]));
    }
    expect(rows(db, "SELECT user_id FROM checkins WHERE date = '2026-01-05'")).toEqual([{ user_id: 1 }]);
    expect(rows(db, "PRAGMA foreign_key_check")).toEqual([]);
    // children of the parents that are not rebuilt survived
    expect(rows(db, "SELECT session_id FROM injuries")).toEqual([{ session_id: 1 }]);
    expect(rows(db, "SELECT run_id FROM coach_questions")).toEqual([{ run_id: 1 }]);
  });

  it("lets two users hold the same date, profile key, routine and client_id / topic", () => {
    const { db, apply } = dbBeforeAndAfter();
    apply();
    db.exec(`
      INSERT INTO checkins (user_id, date, feeling) VALUES (1, '2026-01-05', 3), (2, '2026-01-05', 5);
      INSERT INTO profile (user_id, key, value) VALUES (1, 'goal', 'a'), (2, 'goal', 'b');
      INSERT INTO connector_use (user_id, id) VALUES (1, 1), (2, 1);
      INSERT INTO _routine_secrets (user_id, routine, url, token) VALUES (1, 'review', 'u', 't'), (2, 'review', 'u', 't');
      INSERT INTO sessions (user_id, date, type, duration_min, rpe, client_id) VALUES (1, '2026-01-05', 'other', 30, 5, 'same'), (2, '2026-01-05', 'other', 30, 5, 'same');
      INSERT INTO hang_logs (user_id, date, preset, on_s, off_s, reps, sets, set_rest_s, completed_reps, client_id) VALUES (1, '2026-01-05', 'p', 7, 3, 6, 1, 0, 6, 'same'), (2, '2026-01-05', 'p', 7, 3, 6, 1, 0, 6, 'same');
      INSERT INTO injuries (user_id, body_part, started_on, client_id) VALUES (1, 'x', '2026-01-05', 'same'), (2, 'x', '2026-01-05', 'same');
      INSERT INTO climber_notes (user_id, text, client_id) VALUES (1, 'x', 'same'), (2, 'x', 'same');
      INSERT INTO app_feedback (user_id, text, client_id) VALUES (1, 'x', 'same'), (2, 'x', 'same');
      INSERT INTO coach_questions (user_id, question, topic) VALUES (1, 'q', 'same'), (2, 'q', 'same');
    `);
    expect(count(db, "checkins")).toBe(2);
    expect(count(db, "profile")).toBe(2);
  });

  it("still refuses a duplicate within one user", () => {
    const { db, apply } = dbBeforeAndAfter();
    apply();
    db.exec("INSERT INTO checkins (user_id, date) VALUES (1, '2026-01-05')");
    expect(() => db.exec("INSERT INTO checkins (user_id, date) VALUES (1, '2026-01-05')")).toThrow(/UNIQUE/);
    db.exec("INSERT INTO coach_questions (question, topic) VALUES ('q', 't')");
    expect(() => db.exec("INSERT INTO coach_questions (question, topic) VALUES ('q', 't')")).toThrow(/UNIQUE/);
    db.exec("INSERT INTO sessions (date, type, duration_min, rpe, client_id) VALUES ('2026-01-05', 'other', 30, 5, 'c')");
    expect(() => db.exec("INSERT INTO sessions (date, type, duration_min, rpe, client_id) VALUES ('2026-01-05', 'other', 30, 5, 'c')")).toThrow(/UNIQUE/);
  });
});
