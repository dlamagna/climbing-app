// Migration 0024 (#181): natural keys include the user. Applies the migrations before it, inserts made-up rows,
// applies it, and checks nothing was lost, no foreign key is broken, and two users can share a key.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { CHECKIN_COLUMNS, checkinUpsertSql } from "./checkins";
import { allColumns, upsertSql } from "./partial";

const dir = join(import.meta.dirname, "..", "migrations");
const files = readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
const N = "0024_natural_keys.sql";

function dbBeforeAndAfter() {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  for (const f of files.filter((f) => f < N)) db.exec(readFileSync(join(dir, f), "utf8"));
  return { db, apply: () => db.exec(readFileSync(join(dir, N), "utf8")) };
}

type Row = Record<string, unknown>;
const rows = (db: DatabaseSync, sql: string) => db.prepare(sql).all() as Row[];
const count = (db: DatabaseSync, t: string) => rows(db, `SELECT COUNT(*) AS n FROM "${t}"`)[0].n as number;
const tables = (db: DatabaseSync) =>
  rows(db, "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").map(
    (r) => r.name as string,
  );
const REBUILT = ["checkins", "profile", "connector_use", "_routine_secrets"];
const shape = (db: DatabaseSync, t: string) =>
  rows(db, `PRAGMA table_xinfo("${t}")`).map((c) => ({
    name: c.name,
    type: c.type,
    notnull: c.notnull,
    dflt: c.dflt_value,
  }));
const indexNames = (db: DatabaseSync, t: string) =>
  rows(
    db,
    `SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = '${t}' AND sql IS NOT NULL ORDER BY name`,
  );

const MADE_UP = `
  INSERT INTO checkins (date, sleep_hours, feeling, note)
    VALUES ('2026-01-05', 7.5, 4, 'made-up'), ('2026-01-06', 6, 2, NULL);
  INSERT INTO profile (key, value) VALUES ('goal', 'made-up goal'), ('level', 'made-up level');
  INSERT INTO connector_use (id) VALUES (1);
  INSERT INTO _routine_secrets (routine, url, token) VALUES ('review', 'made-up-url', 'made-up-token');
  INSERT INTO sessions (date, type, duration_min, rpe, client_id) VALUES ('2026-01-05', 'boulder', 60, 6, 'c1');
  INSERT INTO injuries (body_part, started_on, client_id, session_id) VALUES ('made-up', '2026-01-05', 'i1', 1);
  INSERT INTO injury_updates (injury_id, date, pain) VALUES (1, '2026-01-06', 2);
  INSERT INTO coach_runs (outcome, seen_through) VALUES ('no_change', '2026-01-05T00:00:00Z');
  INSERT INTO coach_questions (question, topic, run_id) VALUES ('made-up?', 't1', 1);
`;

describe("0024_natural_keys", () => {
  it("keeps every row of every table, and the parents' children", () => {
    const { db, apply } = dbBeforeAndAfter();
    db.exec(MADE_UP);
    const names = tables(db);
    const before = Object.fromEntries(names.map((t) => [t, rows(db, `SELECT * FROM "${t}" ORDER BY 1, 2`)]));
    const shapes = Object.fromEntries(REBUILT.map((t) => [t, shape(db, t)]));
    const indexes = Object.fromEntries(REBUILT.map((t) => [t, indexNames(db, t)]));
    apply();
    expect(tables(db)).toEqual(names);
    for (const t of names) {
      expect(count(db, t)).toBe(before[t].length);
      // every old column keeps its value (the order of columns may differ, so compare by name)
      rows(db, `SELECT * FROM "${t}" ORDER BY 1, 2`).forEach((r, i) => expect(r).toMatchObject(before[t][i]));
    }
    for (const t of REBUILT) {
      // same columns with the same type and default; user_id is the only addition (connector_use had it already)
      const now = shape(db, t);
      const added = now.filter((c) => !shapes[t].some((o) => o.name === c.name));
      const userId = { name: "user_id", type: "INTEGER", notnull: 1, dflt: "1" };
      expect(added).toEqual(t === "connector_use" ? [] : [userId]);
      expect(now).toContainEqual(userId);
      for (const old of shapes[t]) {
        const { notnull, ...rest } = old; // a key column may become NOT NULL, nothing else may loosen
        const c = now.find((n) => n.name === old.name)!;
        expect(c).toMatchObject(rest);
        expect(c.notnull).toBeGreaterThanOrEqual(notnull as number);
      }
      for (const i of indexes[t]) expect(indexNames(db, t)).toContainEqual(i);
    }
    expect(rows(db, "SELECT user_id FROM checkins WHERE date = '2026-01-05'")).toEqual([{ user_id: 1 }]);
    expect(rows(db, "PRAGMA foreign_key_check")).toEqual([]);
    expect(rows(db, "SELECT session_id FROM injuries")).toEqual([{ session_id: 1 }]);
    expect(rows(db, "SELECT run_id FROM coach_questions")).toEqual([{ run_id: 1 }]);
  });

  it("updates a copied row on upsert instead of adding a second", () => {
    const { db, apply } = dbBeforeAndAfter();
    db.exec(MADE_UP);
    apply();
    const { sql, params } = checkinUpsertSql("2026-01-05", allColumns(CHECKIN_COLUMNS, { feeling: 1 }));
    db.prepare(sql).run(...(params as (string | number | null)[]));
    expect(rows(db, "SELECT feeling FROM checkins WHERE date = '2026-01-05'")).toEqual([{ feeling: 1 }]);
    expect(count(db, "checkins")).toBe(2);
    db.exec(
      "INSERT INTO profile (key, value) VALUES ('goal', 'new') " +
        "ON CONFLICT (user_id, key) DO UPDATE SET value = excluded.value",
    );
    expect(rows(db, "SELECT value FROM profile WHERE key = 'goal'")).toEqual([{ value: "new" }]);
    expect(count(db, "profile")).toBe(2);
    const p = upsertSql("profile", { user_id: 1, key: "level" }, ["value"], { value: "x" });
    db.prepare(p.sql).run(...(p.params as (string | number | null)[]));
    expect(count(db, "profile")).toBe(2);
  });

  it("lets two users hold the same date, profile key, routine, client_id and topic", () => {
    const { db, apply } = dbBeforeAndAfter();
    apply();
    const hang = "(user_id, date, preset, on_s, off_s, reps, sets, set_rest_s, completed_reps, client_id)";
    const sess = "(user_id, date, type, duration_min, rpe, client_id)";
    db.exec(`
      INSERT INTO checkins (user_id, date, feeling) VALUES (1, '2026-01-05', 3), (2, '2026-01-05', 5);
      INSERT INTO profile (user_id, key, value) VALUES (1, 'goal', 'a'), (2, 'goal', 'b');
      INSERT INTO connector_use (user_id, id) VALUES (1, 1), (2, 1);
      INSERT INTO _routine_secrets (user_id, routine, url, token)
        VALUES (1, 'review', 'u', 't'), (2, 'review', 'u', 't');
      INSERT INTO sessions ${sess}
        VALUES (1, '2026-01-05', 'other', 30, 5, 'same'), (2, '2026-01-05', 'other', 30, 5, 'same');
      INSERT INTO hang_logs ${hang}
        VALUES (1, '2026-01-05', 'p', 7, 3, 6, 1, 0, 6, 'same'), (2, '2026-01-05', 'p', 7, 3, 6, 1, 0, 6, 'same');
      INSERT INTO injuries (user_id, body_part, started_on, client_id)
        VALUES (1, 'x', '2026-01-05', 'same'), (2, 'x', '2026-01-05', 'same');
      INSERT INTO climber_notes (user_id, text, client_id) VALUES (1, 'x', 'same'), (2, 'x', 'same');
      INSERT INTO app_feedback (user_id, text, client_id) VALUES (1, 'x', 'same'), (2, 'x', 'same');
      INSERT INTO coach_questions (user_id, question, topic) VALUES (1, 'q', 'same'), (2, 'q', 'same');
    `);
    expect(count(db, "checkins")).toBe(2);
    expect(count(db, "profile")).toBe(2);
  });

  it("still refuses a duplicate within one user, and a connector_use id other than 1", () => {
    const { db, apply } = dbBeforeAndAfter();
    apply();
    db.exec("INSERT INTO checkins (user_id, date) VALUES (1, '2026-01-05')");
    expect(() => db.exec("INSERT INTO checkins (user_id, date) VALUES (1, '2026-01-05')")).toThrow(/UNIQUE/);
    db.exec("INSERT INTO coach_questions (question, topic) VALUES ('q', 't')");
    expect(() => db.exec("INSERT INTO coach_questions (question, topic) VALUES ('q', 't')")).toThrow(/UNIQUE/);
    const s =
      "INSERT INTO sessions (date, type, duration_min, rpe, client_id) VALUES ('2026-01-05', 'other', 30, 5, 'c')";
    db.exec(s);
    expect(() => db.exec(s)).toThrow(/UNIQUE/);
    expect(() => db.exec("INSERT INTO connector_use (user_id, id) VALUES (1, 2)")).toThrow(/CHECK/);
  });
});
