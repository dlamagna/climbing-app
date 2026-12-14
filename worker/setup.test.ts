// #150: the welcome steps show only for an account with nothing in it, against every migration.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { FRESH_SQL } from "./setup";

function migratedDb(): DatabaseSync {
  const dir = join(import.meta.dirname, "..", "migrations");
  const db = new DatabaseSync(":memory:");
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) db.exec(readFileSync(join(dir, f), "utf8"));
  return db;
}

const used = (db: DatabaseSync) => (db.prepare(FRESH_SQL).get() as { used: number }).used;

describe("#150 fresh account", () => {
  it("is fresh after the migrations, also once the app has saved the timezone", () => {
    const db = migratedDb();
    expect(used(db)).toBe(0);
    db.exec("INSERT INTO profile (key, value) VALUES ('timezone', 'Etc/UTC')");
    expect(used(db)).toBe(0);
  });

  it.each([
    "INSERT INTO profile (key, value) VALUES ('goal', 'made-up goal')",
    "INSERT INTO sessions (date, type, duration_min, rpe) VALUES ('2026-01-05', 'boulder', 60, 5)",
    "INSERT INTO checkins (date) VALUES ('2026-01-05')",
    "INSERT INTO benchmarks (date, name, value) VALUES ('2026-01-05', 'Max pull-ups', '5')",
  ])("is not fresh with data: %s", (sql) => {
    const db = migratedDb();
    db.exec(sql);
    expect(used(db)).toBe(1);
  });
});
