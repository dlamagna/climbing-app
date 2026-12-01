// Outdoor locations (#120): stored in the session's gym column but listed and matched separately from gyms, by
// the outdoor flag. Runs the real SQL on an in-memory SQLite behind a minimal D1 shim. Made-up names.
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import { insertSession, knownGyms, resolveGym } from "./db";

type Value = string | number | null;

function d1(db: DatabaseSync): D1Database {
  const stmt = (sql: string, params: Value[] = []) => ({
    bind: (...p: Value[]) => stmt(sql, p),
    first: async () => (db.prepare(sql).get(...params) as unknown) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...params) }),
  });
  return { prepare: (sql: string) => stmt(sql) } as unknown as D1Database;
}

let db: D1Database;

async function log(date: string, gym: string, outdoor: boolean) {
  await insertSession(db, { date, type: "boulder", duration_min: 60, rpe: 6, gym, outdoor });
}

beforeEach(async () => {
  const raw = new DatabaseSync(":memory:");
  const dir = join(import.meta.dirname, "..", "migrations");
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) raw.exec(readFileSync(join(dir, f), "utf8"));
  db = d1(raw);
  await log("2026-03-01", "Boulder Barn", false);
  await log("2026-03-02", "Granite Crag", true);
  await log("2026-03-05", "Pebble Field", true);
  await log("2026-03-06", "Granite Crag", true);
});

describe("known gyms and locations", () => {
  it("lists indoor names as gyms and outdoor names as locations, never mixed", async () => {
    expect((await knownGyms(db)).map((g) => g.name)).toEqual(["Boulder Barn"]);
    const places = await knownGyms(db, true);
    expect(places.map((g) => g.name)).toEqual(["Granite Crag", "Pebble Field"]);
    expect(places[0]).toMatchObject({ sessions: 2, last_used: "2026-03-06" });
  });
});

describe("resolveGym", () => {
  it("reuses the stored spelling within the same list", async () => {
    expect(await resolveGym(db, "granite  crag", true)).toBe("Granite Crag");
    expect(await resolveGym(db, "boulder barn")).toBe("Boulder Barn");
  });

  it("does not match a gym as a location or the other way round", async () => {
    expect(await resolveGym(db, "boulder barn", true)).toBe("boulder barn");
    expect(await resolveGym(db, "granite crag")).toBe("granite crag");
  });

  it("clears on empty input", async () => {
    expect(await resolveGym(db, "  ", true)).toBeNull();
  });
});
