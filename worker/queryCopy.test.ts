// The private copy itself (#229): isolation without the tool's statement checks, concurrency, failures part way,
// limits and the list of copied tables. Made-up data only.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import initSqlJs from "sql.js";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { demoCopyStorage } from "../demo/queryCopy";
import { privateQuery } from "./privateQuery";
import {
  FAILED_QUERY_ROWS,
  MAX_COPIED_ROWS_PER_DAY,
  MAX_QUERIES_PER_DAY,
  MAX_READ_ROWS_PER_DAY,
  MAX_RESULT_BYTES,
  QueryCopy,
  QUERY_EXCLUDED_TABLES,
  QUERY_TABLES,
  type CopyTable,
} from "./queryCopy";
import { userEnv } from "./requestDb";
import { MCP_TOKEN, addUser, copyNamespace, migratedSqlite, polyfillTimingSafeEqual, testApp, type TestApp } from "./testkit";

beforeAll(polyfillTimingSafeEqual);

const DAY = "2031-03-10"; // the day the fake clock is on
let t: TestApp;
let copies: ReturnType<typeof copyNamespace>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2031-03-10T12:00:00Z"));
  copies = copyNamespace();
  t = testApp({ QUERY_COPY: copies });
  addUser(t.sqlite, 2);
  t.sqlite.exec(`
    INSERT INTO sessions (date, type, duration_min, rpe, notes, user_id) VALUES
      ('2031-03-10', 'boulder', 60, 5, 'alpha', 1), ('2031-03-10', 'lead', 30, 4, 'bravo', 2);
    INSERT INTO profile (key, value, user_id) VALUES ('coach_enabled', 'on', 1);
  `);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// The query as the tool runs it, but without its statement checks: the copy must be the boundary on its own.
const run = (user: number, sql: string) => privateQuery(userEnv(t.env as never, user), sql);
const leftovers = () => [...copies.objects.values()].flatMap((o) => o.fake.db.prepare("SELECT name FROM sqlite_master").all());
const table = (rows: number): CopyTable => ({
  name: "plan",
  columns: [{ name: "id", type: "INTEGER", pk: true }],
  rows: Array.from({ length: rows }, (_, i) => [i + 1]),
});

describe("#229 the private copy", () => {
  it("#229 holds nothing of another user, even without the statement checks", async () => {
    for (const sql of [
      "SELECT * FROM main.sessions",
      "SELECT * FROM sessions, sqlite_master",
      "SELECT notes, sql FROM sessions LEFT JOIN sqlite_schema",
      "SELECT * FROM sessions WHERE user_id = 1 OR 1",
    ]) {
      const { rows } = await run(2, sql);
      expect(JSON.stringify(rows), sql).toContain("bravo");
      expect(JSON.stringify(rows), sql).not.toContain("alpha");
    }
    for (const sql of ["SELECT * FROM users", "SELECT * FROM _routine_secrets", "SELECT * FROM app_feedback", "SELECT * FROM d1_migrations"]) {
      await expect(run(2, sql), sql).rejects.toThrow(/no such table/);
    }
    const { rows } = await run(2, "SELECT name FROM sqlite_master WHERE name = 'sessions' OR name = 'users'");
    expect(JSON.stringify(rows)).not.toContain("users");
  });

  it("#157 lets each of two users query only their own gym colours", async () => {
    t.sqlite.exec(`
      INSERT INTO gym_colors (outdoor, gym_key, slot, user_id) VALUES (0, 'alpha wall', 0, 1), (1, 'bravo crag', 0, 2);
    `);
    const sql = "SELECT outdoor, gym_key, slot FROM gym_colors";
    expect((await run(1, sql)).rows).toEqual([{ outdoor: 0, gym_key: "alpha wall", slot: 0 }]);
    expect((await run(2, sql)).rows).toEqual([{ outdoor: 1, gym_key: "bravo crag", slot: 0 }]);
  });

  it("#229 keeps ids and leaves nothing behind", async () => {
    expect((await run(2, "SELECT id, rowid AS r FROM sessions")).rows).toEqual([{ id: 2, r: 2 }]);
    expect(leftovers()).toEqual([]);
  });

  it("#229 discards anything a statement writes", async () => {
    await run(1, "DELETE FROM sessions");
    await run(1, "CREATE TABLE kept (a)");
    expect(leftovers()).toEqual([]);
    expect(t.count("sessions")).toBe(2);
  });

  it("#229 concurrent calls, by one user and by two, each see their own rows once", async () => {
    const users = [1, 2, 1, 2, 1, 2, 2, 1];
    const results = await Promise.all(users.map((u) => run(u, "SELECT notes FROM sessions")));
    results.forEach((r, i) => expect(r.rows).toEqual([{ notes: users[i] === 1 ? "alpha" : "bravo" }]));
    expect(leftovers()).toEqual([]);
  });

  it("#229 a failing statement leaves nothing behind and the next call works", async () => {
    await expect(run(1, "SELECT nothing FROM sessions")).rejects.toThrow(/nothing/);
    expect(leftovers()).toEqual([]);
    expect((await run(1, "SELECT notes FROM sessions")).rows).toEqual([{ notes: "alpha" }]);
  });

  it("#229 a failure while copying leaves nothing behind", async () => {
    const copy = copies.getByName("user:1");
    const bad = table(3);
    bad.rows[2] = [1]; // a duplicate id fails after two rows are in
    await expect(copy.run([bad], "SELECT * FROM plan", DAY)).rejects.toThrow(/UNIQUE/);
    expect(leftovers()).toEqual([]);
    expect((await copy.run([table(1)], "SELECT * FROM plan", DAY)).rows).toEqual([{ id: 1 }]);
  });

  it("#229 a D1 error is an error: the SQL never runs on the shared database", async () => {
    const real = t.env.DB as D1Database;
    const prepare = vi.fn((sql: string) => real.prepare(sql));
    t.env.DB = { prepare, batch: async () => Promise.reject(new Error("D1 is down")) };
    await expect(run(1, "SELECT notes FROM sessions")).rejects.toThrow("D1 is down");
    expect(prepare.mock.calls.map(([sql]) => sql)).not.toContain("SELECT notes FROM sessions");
  });

  it("#229 without the binding query fails instead of reading D1", async () => {
    delete t.env.QUERY_COPY;
    const { body } = await t.send("POST", "/mcp", {
      token: MCP_TOKEN,
      body: { jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "query", arguments: { sql: "SELECT notes FROM sessions" } } },
    });
    expect(body.result.isError).toBe(true);
    expect(body.result.content[0].text).toBe("Error: query is not available on this deployment");
  });

  it("#229 caps a result by rows and by bytes", async () => {
    const long = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 600) SELECT i FROM n";
    const byRows = await run(1, long);
    expect(byRows).toMatchObject({ truncated: true });
    expect(byRows.rows).toHaveLength(500);
    const byBytes = await run(1, long.replace("SELECT i FROM", "SELECT hex(zeroblob(2000)) AS x FROM"));
    expect(byBytes.truncated).toBe(true);
    expect(JSON.stringify(byBytes.rows).length).toBeLessThan(MAX_RESULT_BYTES + 1000);
    await expect(run(1, `SELECT hex(zeroblob(${MAX_RESULT_BYTES})) AS x`)).rejects.toThrow(/too large/);
  });

  it(`#229 allows ${MAX_QUERIES_PER_DAY} queries per user and day`, async () => {
    for (let i = 0; i < MAX_QUERIES_PER_DAY; i++) await run(1, "SELECT 1");
    await expect(run(1, "SELECT 1")).rejects.toThrow(/Daily query limit/);
    expect((await run(2, "SELECT 1 AS n")).rows).toEqual([{ n: 1 }]); // another user's limit is their own
    vi.setSystemTime(Date.parse("2031-03-11T00:00:01Z"));
    expect((await run(1, "SELECT 1 AS n")).rows).toEqual([{ n: 1 }]);
  });

  it("#229 limits the rows copied and the rows read per day", async () => {
    const copy = copies.getByName("user:9");
    await copy.run([table(MAX_COPIED_ROWS_PER_DAY)], "SELECT COUNT(*) FROM plan", DAY);
    await expect(copy.run([table(1)], "SELECT 1", DAY)).rejects.toThrow(/too many rows copied/);
    await expect(copy.run([], "SELECT 1", DAY)).resolves.toBeDefined();

    const reader = copies.getByName("user:10");
    reader.fake.values.set("usage", { day: "2031-03-10", queries: 0, copied: 0, read: MAX_READ_ROWS_PER_DAY });
    await expect(reader.reserve()).rejects.toThrow(/too many rows read/);
  });

  it("#229 the sample queries in docs/daily-coach-review.md still work", async () => {
    const doc = readFileSync(join(import.meta.dirname, "..", "docs", "daily-coach-review.md"), "utf8");
    const samples = [...doc.matchAll(/`(SELECT [^`]+)`/g)].map((m) => m[1]);
    expect(samples.length).toBeGreaterThan(0);
    for (const sql of samples) await expect(run(1, sql), sql).resolves.toMatchObject({ truncated: false });
  });

  it("#229 the demo's stand-in runs a copy and rolls it back", async () => {
    const SQL = await initSqlJs();
    const db = new SQL.Database();
    const copy = new QueryCopy({ storage: demoCopyStorage(db) } as never, {});
    for (let i = 0; i < 2; i++) expect((await copy.run([table(2)], "SELECT id FROM plan", DAY)).rows).toEqual([{ id: 1 }, { id: 2 }]);
    expect(db.exec("SELECT name FROM sqlite_master")).toEqual([]);
  });

  // Fails only while running, after its rows have been read.
  const OVERFLOW = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 3) SELECT sum(9223372036854775807) FROM n";
  const used = (user: number) => copies.getByName(`user:${user}`).fake.values.get("usage") as { read: number };

  it("#229 a statement that fails while running keeps the whole day's read budget", async () => {
    await expect(run(1, OVERFLOW)).rejects.toThrow(/overflow/);
    expect(used(1).read).toBe(MAX_READ_ROWS_PER_DAY);
    await expect(run(1, OVERFLOW)).rejects.toThrow(/too many rows read/);
    expect((await run(2, "SELECT notes FROM sessions")).rows).toEqual([{ notes: "bravo" }]);
  });

  it("#229 the budget is already charged while a statement runs, so a killed one stays charged", async () => {
    const copy = copies.getByName("user:1");
    const exec = copy.fake.storage.sql.exec.bind(copy.fake.storage.sql);
    let charged: number | undefined;
    copy.fake.storage.sql.exec = (sql, ...bindings) => {
      if (sql === "SELECT 1") charged = used(1).read;
      return exec(sql, ...bindings);
    };
    await run(1, "SELECT 1");
    expect(charged).toBe(MAX_READ_ROWS_PER_DAY);
    expect(used(1).read).toBe(1); // settled to what it read
  });

  const COMPILE_ERRORS = [
    "SELECT nothing FROM sessions",
    "SELECT * FROM nowhere",
    "SELECT nope()",
    "SELECT FROM",
    "SELECT count(count(*)) FROM sessions",
    "SELECT 1, 2 UNION SELECT 1",
    "SELECT notes FROM sessions HAVING 1",
    "SELECT '",
    "SELECT (1, 2)",
    "SELECT notes FROM sessions ORDER BY 7",
    "SELECT * FROM sessions a JOIN sessions b USING (nothing)",
    "SELECT row_number() FROM sessions WHERE row_number() OVER () > 0",
  ];

  it("#229 a statement that does not compile costs a small fixed charge", async () => {
    for (const sql of COMPILE_ERRORS) await expect(run(1, sql), sql).rejects.toThrow();
    expect(used(1).read).toBe(COMPILE_ERRORS.length * FAILED_QUERY_ROWS);
  });

  it("#229 a call that reserved yesterday is refused, not answered from an old allowance", async () => {
    vi.setSystemTime(Date.parse("2031-03-10T23:59:59Z"));
    const copy = copies.getByName("user:1");
    const { day } = await copy.reserve();
    vi.setSystemTime(Date.parse("2031-03-11T00:00:00Z"));
    await expect(copy.run([table(1)], "SELECT * FROM plan", day)).rejects.toThrow(/try again/);
  });

  it("#229 a statement that runs past midnight is settled against the day that was charged", async () => {
    vi.setSystemTime(Date.parse("2031-03-10T23:59:59Z"));
    const copy = copies.getByName("user:1");
    const exec = copy.fake.storage.sql.exec.bind(copy.fake.storage.sql);
    copy.fake.storage.sql.exec = (sql, ...bindings) => {
      if (sql === "SELECT 1") vi.setSystemTime(Date.parse("2031-03-11T00:00:01Z"));
      return exec(sql, ...bindings);
    };
    await run(1, "SELECT 1");
    expect(copy.fake.values.get("usage")).toMatchObject({ day: "2031-03-10", read: 1 });
  });

  it("#229 a failure before the statement runs is not charged as read", async () => {
    const copy = copies.getByName("user:1");
    const bad = table(2);
    bad.rows[1] = [1];
    await expect(copy.run([bad], "SELECT * FROM plan", DAY)).rejects.toThrow(/UNIQUE/);
    expect(used(1).read).toBe(0);
  });

  it("#229 D1 is read no further than the rows the user can still copy", async () => {
    const real = t.env.DB as D1Database;
    const statements: string[] = [];
    t.env.DB = { prepare: (sql: string) => (statements.push(sql), real.prepare(sql)), batch: real.batch.bind(real) };
    copies.getByName("user:2").fake.values.set("usage", { day: "2031-03-10", queries: 0, copied: MAX_COPIED_ROWS_PER_DAY, read: 0 });
    await expect(run(2, "SELECT notes FROM sessions")).rejects.toThrow(/too many rows copied/);
    expect(statements.filter((sql) => /FROM .*sessions/.test(sql))).toEqual([expect.stringMatching(/LIMIT 1$/)]);
  });

  it("#229 every table with a user_id is copied or excluded on purpose", () => {
    const db = migratedSqlite();
    const names = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
    const owned = names.map((n) => n.name).filter((n) => db.prepare(`PRAGMA table_info(${n})`).all().some((c) => c.name === "user_id"));
    expect([...QUERY_TABLES, ...QUERY_EXCLUDED_TABLES].sort()).toEqual(owned.sort());
    expect(QUERY_TABLES.filter((n) => n.startsWith("_") || n === "users" || n === "app_feedback")).toEqual([]);
  });

  it("#229 every table is copied with the live layout", async () => {
    for (const name of QUERY_TABLES) {
      const columns = t.rows(`PRAGMA table_info(${name})`).map((c) => c.name);
      const { rows } = await run(2, `SELECT * FROM ${name}`);
      for (const row of rows) expect(Object.keys(row)).toEqual(columns);
    }
  });
});
