// The scoped handle (#182) on in-memory SQLite, with made-up data: each user sees, changes and deletes only their own
// rows, inserts carry the user's id, and statements that cannot be scoped are rejected.
import { describe, expect, it } from "vitest";
import { SCOPED_TABLES, type ScopedDb, scopeSql, scoped } from "./scoped";
import { REJECTED } from "./scopedHostile";
import { twoUsers } from "./testkit";

const addSession = (db: ScopedDb, date: string, clientId: string) =>
  db.prepare("INSERT INTO sessions (date, type, duration_min, rpe, client_id) VALUES (?, 'boulder', 60, 5, ?)").bind(date, clientId).run();

function setup() {
  const t = twoUsers();
  return t;
}

describe("scoped handle: isolation", () => {
  it("inserts carry the user's id, never the column default", async () => {
    const t = setup();
    await addSession(t.a, "2030-01-01", "x1");
    await addSession(t.b, "2030-01-01", "x1"); // same natural key, different user
    expect(t.countFor("sessions", t.idA)).toBe(1);
    expect(t.countFor("sessions", t.idB)).toBe(1);
    expect(t.countFor("sessions", 1)).toBe(0);
  });

  it("a user never sees the other's rows (all, first, raw)", async () => {
    const t = setup();
    await addSession(t.a, "2030-01-01", "a1");
    await addSession(t.b, "2030-01-02", "b1");
    expect((await t.a.prepare("SELECT date FROM sessions").all()).results).toEqual([{ date: "2030-01-01" }]);
    expect(await t.b.prepare("SELECT date FROM sessions").first("date")).toBe("2030-01-02");
    expect(await t.a.prepare("SELECT date FROM sessions WHERE client_id = ?").bind("b1").first()).toBeNull();
    expect(await t.a.prepare("SELECT date FROM sessions").raw()).toEqual([["2030-01-01"]]);
  });

  it("update and delete only touch the user's own rows, even by id", async () => {
    const t = setup();
    await addSession(t.a, "2030-01-01", "a1");
    await addSession(t.b, "2030-01-02", "b1");
    const bId = Number(t.table("sessions", t.idB)[0].id);
    const up = await t.a.prepare("UPDATE sessions SET rpe = 9 WHERE id = ?").bind(bId).run();
    expect(up.meta.changes).toBe(0);
    const del = await t.a.prepare("DELETE FROM sessions WHERE id = ?").bind(bId).run();
    expect(del.meta.changes).toBe(0);
    expect(t.table("sessions", t.idB)[0].rpe).toBe(5);
    const own = await t.a.prepare("UPDATE sessions SET rpe = 8").run(); // no WHERE: still only own rows
    expect(own.meta.changes).toBe(1);
    expect(t.table("sessions", t.idB)[0].rpe).toBe(5);
    await t.a.prepare("DELETE FROM sessions").run();
    expect(t.countFor("sessions", t.idA)).toBe(0);
    expect(t.countFor("sessions", t.idB)).toBe(1);
  });

  it("an OR in the original condition cannot widen the filter", async () => {
    const t = setup();
    await addSession(t.a, "2030-01-01", "a1");
    await addSession(t.b, "2030-01-02", "b1");
    await t.a.prepare("DELETE FROM sessions WHERE client_id = ? OR 1 = 1 RETURNING id").bind("zzz").run();
    expect(t.countFor("sessions", t.idB)).toBe(1);
  });

  it("joins, subqueries and EXISTS are scoped too", async () => {
    const t = setup();
    await addSession(t.a, "2030-01-01", "a1");
    await addSession(t.b, "2030-01-02", "b1");
    for (const [h, id] of [[t.a, "a1"], [t.b, "b1"]] as const) {
      await h.prepare("INSERT INTO hang_logs (date, preset, on_s, off_s, reps, sets, set_rest_s, completed_reps, client_id) VALUES ('2030-01-03', 'p', 7, 3, 6, 1, 0, 6, ?)").bind(id).run();
    }
    const joined = await t.a
      .prepare("SELECT s.client_id AS s, h.client_id AS h FROM hang_logs h JOIN sessions s ON s.client_id = h.client_id")
      .all();
    expect(joined.results).toEqual([{ s: "a1", h: "a1" }]);
    expect(await t.a.prepare("SELECT EXISTS (SELECT 1 FROM sessions WHERE client_id = 'b1') AS e").first("e")).toBe(0);
    const n = await t.b.prepare("SELECT COUNT(*) AS n FROM sessions WHERE date IN (SELECT date FROM sessions)").first("n");
    expect(n).toBe(1);
  });

  it("INSERT ... SELECT and upserts carry the user and respect per-user keys", async () => {
    const t = setup();
    const sql = "INSERT INTO profile (key, value) VALUES (?, ?) ON CONFLICT (user_id, key) DO UPDATE SET value = excluded.value";
    await t.a.prepare(sql).bind("k", "1").run();
    await t.b.prepare(sql).bind("k", "2").run();
    await t.a.prepare(sql).bind("k", "3").run();
    expect(await t.a.prepare("SELECT value FROM profile WHERE key = 'k'").first("value")).toBe("3");
    expect(await t.b.prepare("SELECT value FROM profile WHERE key = 'k'").first("value")).toBe("2");
    const once = "INSERT INTO sessions (date, type, duration_min, rpe, client_id) SELECT ?, 'boulder', 30, 4, ? WHERE NOT EXISTS (SELECT 1 FROM sessions WHERE client_id = ?)";
    await t.a.prepare(once).bind("2030-02-01", "c", "c").run();
    await t.b.prepare(once).bind("2030-02-01", "c", "c").run(); // other user's c does not block it
    await t.a.prepare(once).bind("2030-02-01", "c", "c").run(); // own c does
    expect(t.countFor("sessions", t.idA)).toBe(1);
    expect(t.countFor("sessions", t.idB)).toBe(1);
    expect(t.countFor("sessions", 1)).toBe(0);
  });

  it("multi-row VALUES and RETURNING work", async () => {
    const t = setup();
    const r = await t.a.prepare("INSERT INTO coach_notes (date, text) VALUES (?, ?), (?, ?) RETURNING id").bind("2030-01-01", "x", "2030-01-02", "y").all();
    expect(r.results).toHaveLength(2);
    expect(t.countFor("coach_notes", t.idA)).toBe(2);
  });

  it("batch runs all statements for the user, atomically", async () => {
    const t = setup();
    await t.a.batch([
      t.a.prepare("INSERT INTO coach_notes (date, text) VALUES (?, ?)").bind("2030-01-01", "x"),
      t.a.prepare("INSERT INTO coach_notes (date, text) VALUES (?, ?)").bind("2030-01-02", "y"),
    ]);
    expect(t.countFor("coach_notes", t.idA)).toBe(2);
    await expect(
      t.a.batch([
        t.a.prepare("INSERT INTO coach_notes (date, text) VALUES (?, ?)").bind("2030-01-03", "z"),
        t.a.prepare("INSERT INTO sessions (date) VALUES (?)").bind("2030-01-03"), // fails: NOT NULL columns
      ]),
    ).rejects.toThrow();
    expect(t.countFor("coach_notes", t.idA)).toBe(2);
  });

  it("a statement made by another handle cannot be put in a batch", async () => {
    const t = setup();
    const foreign = t.b.prepare("DELETE FROM coach_notes");
    expect(() => t.a.batch([foreign])).toThrow(/another handle/);
  });
});

describe("scoped handle: rejected statements", () => {
  const t = setup();
  for (const [sql, why] of REJECTED) {
    it(`rejects ${sql}`, () => {
      expect(() => t.a.prepare(sql)).toThrow(why);
    });
  }

  it("is not fooled by text or comments", () => {
    expect(() => t.a.prepare("SELECT 'from users' AS x")).not.toThrow();
    expect(() => t.a.prepare("SELECT 'a -- b /* c' AS x FROM sessions")).not.toThrow();
  });

  it("allows CTEs and table-valued functions, and scopes the tables they read", async () => {
    await addSession(t.a, "2030-01-01", "a1");
    await addSession(t.b, "2030-01-02", "b1");
    const r = await t.a.prepare("WITH mine AS (SELECT date FROM sessions) SELECT date FROM mine").all();
    expect(r.results).toEqual([{ date: "2030-01-01" }]);
    expect((await t.a.prepare("SELECT value FROM json_each('[1,2]')").all()).results).toHaveLength(2);
  });

  it("scopes subqueries in SET and RETURNING, with ORDER BY / LIMIT tails", async () => {
    const t = twoUsers();
    await addSession(t.a, "2030-01-01", "a1");
    await addSession(t.b, "2030-01-02", "b1");
    await t.a.prepare("INSERT INTO coach_notes (date, text) VALUES ('2030-01-01', 'n')").run();
    const up = await t.a
      .prepare("UPDATE coach_notes SET text = (SELECT COUNT(*) FROM (SELECT id FROM sessions ORDER BY id LIMIT 5)) RETURNING text, (SELECT COUNT(*) FROM sessions) AS n")
      .all();
    expect(up.results).toEqual([{ text: "1", n: 1 }]);
    const del = await t.b.prepare("DELETE FROM sessions WHERE rpe = 5 RETURNING (SELECT COUNT(*) FROM sessions) AS n").all();
    expect(del.results).toHaveLength(1);
    expect(t.countFor("sessions", t.idA)).toBe(1);
  });

  it("scopes every table of a JOIN chain, and a recursive CTE joined to a user table", async () => {
    const t = twoUsers();
    await addSession(t.a, "2030-01-01", "a1");
    await addSession(t.b, "2030-01-02", "b1");
    await t.a.prepare("INSERT INTO coach_notes (date, text) VALUES ('2030-01-01', 'mine')").run();
    await t.b.prepare("INSERT INTO coach_notes (date, text) VALUES ('2030-01-02', 'theirs')").run();
    const sql = scopeSql("SELECT s.client_id, c.text FROM sessions JOIN coach_notes c ON 1 = 1 JOIN sessions s ON 1 = 1", t.idA);
    expect(sql.match(/WHERE user_id = /g)).toHaveLength(3);
    const j = await t.a.prepare("SELECT sessions.client_id, c.text FROM sessions JOIN coach_notes c ON 1 = 1").all();
    expect(j.results).toEqual([{ client_id: "a1", text: "mine" }]);
    const r = await t.a
      .prepare("WITH RECURSIVE r(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM r WHERE n < 3) SELECT COUNT(*) AS c FROM r JOIN sessions ON 1 = 1")
      .first("c");
    expect(r).toBe(3); // 3 numbers x A's one session; B's does not multiply it
  });

  it("accepts a column alias named like a table, and rejects it as a source", async () => {
    const t = twoUsers();
    await t.a.prepare("UPDATE profile SET value = value").run();
    await addSession(t.a, "2030-01-01", "a1");
    await addSession(t.b, "2030-01-02", "b1");
    const r = await t.a.prepare("SELECT type AS name, COUNT(*) AS sessions FROM sessions GROUP BY type ORDER BY sessions DESC").all();
    expect(r.results).toEqual([{ name: "boulder", sessions: 1 }]);
    expect(() => t.a.prepare("SELECT 1 AS sessions FROM users")).toThrow();
  });

  it("guards DO UPDATE so a collision with another user's row changes nothing", async () => {
    const t = twoUsers();
    await addSession(t.b, "2030-01-02", "b1");
    const bSession = Number(t.table("sessions", t.idB)[0].id);
    await t.b.prepare("INSERT INTO benchmarks (date, name, value, unit, session_id) VALUES ('2030-01-02', 'hang', 10, 'kg', ?)").bind(bSession).run();
    const up = `INSERT INTO benchmarks (date, name, value, unit, session_id) VALUES ('2030-02-02', 'hang', 99, 'kg', ?)
      ON CONFLICT (session_id, name) DO UPDATE SET value = excluded.value`;
    await t.a.prepare(up).bind(bSession).run(); // A guesses B's session id
    expect(t.table("benchmarks", t.idB)[0].value).toBe("10");
    expect(t.countFor("benchmarks", t.idA)).toBe(0);
    await t.b.prepare(up).bind(bSession).run(); // the owner of the session can update
    expect(t.table("benchmarks", t.idB)[0].value).toBe("99");
  });

  it("does not mistake the replace() function for OR REPLACE", async () => {
    const u = twoUsers();
    await addSession(u.a, "2030-01-01", "a1");
    const r = await u.a.prepare("SELECT replace(date, '2030', '2031') AS d FROM sessions WHERE rpe = 1 OR replace(client_id, 'a', 'b') = 'b1' OR rpe = 5").all();
    expect(r.results).toEqual([{ d: "2031-01-01" }]);
    expect(() => u.a.prepare("UPDATE sessions SET notes = replace(notes, 'a', 'b') WHERE rpe = 1 OR replace(type, 'a', 'b') = 'c'")).not.toThrow();
  });

  it("needs a positive integer user id", () => {
    expect(() => scoped(t.raw, 0)).toThrow();
    expect(() => scoped(t.raw, 1.5)).toThrow();
    expect(() => scopeSql("SELECT 1", NaN)).toThrow();
  });
});

describe("scoped handle: the table list", () => {
  it("is exactly the tables that have a user_id column", () => {
    const t = twoUsers();
    const tables = (t.sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]).map((r) => r.name);
    const withUser = tables.filter((n) => (t.sqlite.prepare(`PRAGMA table_info("${n}")`).all() as { name: string }[]).some((c) => c.name === "user_id"));
    expect([...SCOPED_TABLES].sort()).toEqual(withUser.sort());
    // schema shape (#192 item 3): every user table has an index led by user_id, or a primary key / unique index including it
    for (const n of withUser) {
      const cols = (i: string) => (t.sqlite.prepare(`PRAGMA index_info("${i}")`).all() as { name: string }[]).map((c) => c.name);
      const idx = (t.sqlite.prepare(`PRAGMA index_list("${n}")`).all() as { name: string; unique: number }[]).map((i) => ({ unique: i.unique === 1, cols: cols(i.name) }));
      const pk = (t.sqlite.prepare(`PRAGMA table_info("${n}")`).all() as { name: string; pk: number }[]).filter((c) => c.pk).map((c) => c.name);
      const led = idx.some((i) => i.cols[0] === "user_id") || pk[0] === "user_id";
      expect(led, `${n} needs an index starting with user_id`).toBe(true);
      // these are keyed by a surrogate parent id (a session or an injury), which is global, so they cannot collide across users
      const GLOBAL_PARENT = ["benchmarks:session_id,name", "injury_updates:injury_id,date"];
      for (const i of idx.filter((i) => i.unique && !GLOBAL_PARENT.includes(`${n}:${i.cols.join()}`))) expect(i.cols, `${n}: unique index without user_id`).toContain("user_id");
    }
    expect(tables).toContain("users");
    expect(SCOPED_TABLES).not.toContain("users");
  });
});

describe("cacheKey (#183)", () => {
  it("is the same for one user of one database across handles, and differs between users and databases", () => {
    const one = twoUsers();
    const other = twoUsers();
    expect(scoped(one.raw, one.idA).cacheKey).toBe(one.a.cacheKey);
    expect(one.a.cacheKey).not.toBe(one.b.cacheKey);
    expect(other.a.cacheKey).not.toBe(one.a.cacheKey);
  });
});
