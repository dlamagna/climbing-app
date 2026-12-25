import { describe, expect, it } from "vitest";
import { gymColors } from "./gymColors";
import type { ScopedDb } from "./scoped";
import { twoUsers } from "./testkit";

// Made-up places and dates.
const add = (db: ScopedDb, date: string, gym: string | null, outdoor = 0) =>
  db.prepare("INSERT INTO sessions (date, type, duration_min, rpe, gym, outdoor) VALUES (?, 'boulder', 60, 5, ?, ?)").bind(date, gym, outdoor).run();
const slots = async (db: ScopedDb) => Object.fromEntries((await gymColors(db)).map((c) => [`${c.outdoor}:${c.gym_key}`, c.slot]));

describe("#157 gym colours", () => {
  it("gives each gym and location its own slot, in order of first use", async () => {
    const { a } = twoUsers();
    await add(a, "2031-02-02", "Granite Loft");
    await add(a, "2031-02-01", "Boulder Barn");
    await add(a, "2031-02-03", "Far Crag", 1);
    await add(a, "2031-02-04", null);
    expect(await slots(a)).toEqual({ "0:boulder barn": 0, "0:granite loft": 1, "1:far crag": 2 });
  });

  it("keeps a slot when more places appear, even ones used earlier", async () => {
    const { a, table } = twoUsers();
    await add(a, "2031-02-05", "Boulder Barn");
    await gymColors(a);
    await add(a, "2031-01-01", "Granite Loft");
    await add(a, "2031-02-06", "boulder  barn"); // the same place, spelled differently
    expect(await slots(a)).toEqual({ "0:boulder barn": 0, "0:granite loft": 1 });
    await gymColors(a);
    expect(table("gym_colors")).toHaveLength(2);
  });

  it("keeps a gym and a location of the same name apart", async () => {
    const { a } = twoUsers();
    await add(a, "2031-02-01", "Twin Rocks");
    await add(a, "2031-02-02", "Twin Rocks", 1);
    expect(await slots(a)).toEqual({ "0:twin rocks": 0, "1:twin rocks": 1 });
  });

  it("is per user: neither sees or moves the other's slots", async () => {
    const { a, b, idA, idB, countFor } = twoUsers();
    await add(a, "2031-02-01", "Boulder Barn");
    await add(a, "2031-02-02", "Granite Loft");
    await add(b, "2031-02-03", "Granite Loft");
    expect(await slots(a)).toEqual({ "0:boulder barn": 0, "0:granite loft": 1 });
    expect(await slots(b)).toEqual({ "0:granite loft": 0 });
    expect([countFor("gym_colors", idA), countFor("gym_colors", idB)]).toEqual([2, 1]);
  });

  it("still returns the stored colours when a new one cannot be written", async () => {
    const { a, sqlite } = twoUsers();
    await add(a, "2031-02-01", "Boulder Barn");
    await gymColors(a);
    sqlite.exec("CREATE TRIGGER no_writes BEFORE INSERT ON gym_colors BEGIN SELECT RAISE(ABORT, 'write refused'); END");
    await add(a, "2031-02-02", "Granite Loft");
    expect(await slots(a)).toEqual({ "0:boulder barn": 0 });
  });

  it("does not hand out a slot twice when two loads overlap", async () => {
    const { a, table } = twoUsers();
    await add(a, "2031-02-01", "Boulder Barn");
    await add(a, "2031-02-02", "Granite Loft");
    await Promise.all([gymColors(a), gymColors(a)]);
    expect(table("gym_colors").map((r) => r.slot)).toEqual([0, 1]);
  });
});
