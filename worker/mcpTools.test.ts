// Every MCP tool, called through the real worker's /mcp endpoint (worker/mcp.ts, mcp-writes.ts, mcp-coach.ts) on an
// in-memory SQLite: the token check, tools/list, each tool's success case and bad arguments. For tools that write,
// each test lists the tables that changed (and the rows in them), so a write that touches something else fails.
// A guard test compares tools/list with the tools these tests cover, so a newly registered tool without a test
// fails. GitHub is a stub that rejects anything but the one fake repo; fetch never reaches the network (testkit.ts).
// Made-up data only.
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { APP_TOKEN, MCP_TOKEN, polyfillTimingSafeEqual, testApp, type TestApp } from "./testkit";

beforeAll(() => {
  polyfillTimingSafeEqual();
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse("2031-03-10T12:00:00Z"));
});
afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const TODAY = "2031-03-10";
const YESTERDAY = "2031-03-09";
const TOMORROW = "2031-03-11";

let t: TestApp;
beforeEach(() => {
  t = testApp();
  // Calls are refused while the coach is off; a fresh copy starts off (worker/coachSwitch.ts).
  t.sqlite.exec("INSERT INTO profile (key, value) VALUES ('coach_enabled', 'on')");
});
afterEach(() => {
  // No test here is allowed to reach GitHub (the GitHub tests install their own stub and are checked there).
  expect(t.outbound.filter((o) => /github/i.test(o.url))).toEqual([]);
});

// --- helpers -----------------------------------------------------------------------------------------------

interface Called {
  isError: boolean;
  text: string;
  json: any;
}

let rpcId = 100;
const rpc = (method: string, params?: unknown, opts: { token?: string | null; app?: TestApp } = {}) =>
  (opts.app ?? t).send("POST", "/mcp", {
    body: { jsonrpc: "2.0", id: ++rpcId, method, params },
    token: opts.token === undefined ? MCP_TOKEN : opts.token,
  });

async function call(name: string, args?: Record<string, unknown>, app: TestApp = t): Promise<Called> {
  const r = await rpc("tools/call", { name, arguments: args }, { app });
  expect(r.status).toBe(200);
  expect(r.body.error, `${name}: ${JSON.stringify(r.body.error)}`).toBeUndefined();
  const result = r.body.result;
  expect(result.content).toHaveLength(1);
  expect(result.content[0].type).toBe("text");
  const text: string = result.content[0].text;
  let json: any = text;
  try {
    json = JSON.parse(text);
  } catch {
    /* plain text */
  }
  return { isError: result.isError === true, text, json };
}

// Every table's rows, except the bookkeeping row the first tool call writes (connector_use).
type Snapshot = Record<string, string>;
function snapshot(app: TestApp = t): Snapshot {
  const out: Snapshot = {};
  const tables = app.rows("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name") as { name: string }[];
  for (const { name } of tables) {
    if (name === "connector_use") continue;
    out[name] = JSON.stringify(app.rows(`SELECT * FROM ${name} ORDER BY rowid`));
  }
  return out;
}
const changedTables = (before: Snapshot, app: TestApp = t) => {
  const after = snapshot(app);
  return Object.keys(after).filter((k) => after[k] !== before[k]);
};

/** Calls a tool that must succeed; returns the result and the tables it changed. */
async function writes(name: string, args: Record<string, unknown>) {
  const before = snapshot();
  const r = await call(name, args);
  expect(r.isError, r.text).toBe(false);
  return { ...r, changed: changedTables(before) };
}

/** Calls a tool that must be refused with an error mentioning `message`, and changed nothing at all. */
async function refused(name: string, args: Record<string, unknown> | undefined, message: string | RegExp) {
  const before = snapshot();
  const r = await call(name, args);
  expect(r.isError, `${name} ${JSON.stringify(args)} was not refused: ${r.text}`).toBe(true);
  expect(r.text).toMatch(message instanceof RegExp ? message : new RegExp(message.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  expect(changedTables(before), `${name} ${JSON.stringify(args)} changed data`).toEqual([]);
}

const addSession = (over: Record<string, unknown> = {}) => {
  const s = { date: YESTERDAY, type: "boulder", duration_min: 60, rpe: 6, max_grade: null, notes: null, tags: null, outdoor: 0, gym: null, plan_id: null, ...over };
  return Number(
    t.sqlite
      .prepare("INSERT INTO sessions (date, type, duration_min, rpe, max_grade, notes, tags, outdoor, gym, plan_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
      .run(s.date as string, s.type as string, s.duration_min as number, s.rpe as number, s.max_grade as string | null, s.notes as string | null, s.tags as string | null, s.outdoor as number, s.gym as string | null, s.plan_id as number | null)
      .lastInsertRowid,
  );
};
const addInjury = (over: Record<string, unknown> = {}) => {
  const i = { body_part: "Finger - test", side: "left", description: "Test injury", started_on: "2031-03-01", resolved_on: null, session_id: null, ...over };
  return Number(
    t.sqlite
      .prepare("INSERT INTO injuries (body_part, side, description, started_on, resolved_on, session_id) VALUES (?, ?, ?, ?, ?, ?)")
      .run(i.body_part as string, i.side as string, i.description as string, i.started_on as string, i.resolved_on as string | null, i.session_id as number | null)
      .lastInsertRowid,
  );
};
const addPlan = (date: string, title = "Test entry", source: string | null = "coach") =>
  Number(t.sqlite.prepare("INSERT INTO plan (date, title, type, intensity, source) VALUES (?, ?, 'boulder', 'moderate', ?)").run(date, title, source).lastInsertRowid);
const addBenchmark = (over: Record<string, unknown> = {}) =>
  Number(
    t.sqlite
      .prepare("INSERT INTO benchmarks (date, name, value, unit, session_id) VALUES (?, ?, ?, ?, ?)")
      .run((over.date as string) ?? YESTERDAY, "Test hang", "10", "kg", (over.session_id as number | null) ?? null).lastInsertRowid,
  );

// The tools these tests cover. `tool()` is the only way to register a success test, so the guard at the bottom can
// compare this list with what the server lists.
const covered = new Set<string>();
function tool(name: string, run: () => Promise<void>) {
  covered.add(name);
  it(`${name}: success case`, run);
}

// --- the endpoint ------------------------------------------------------------------------------------------

describe("/mcp endpoint", () => {
  it("answers only to the MCP token, as a bearer header or in the path", async () => {
    const body = { jsonrpc: "2.0", id: 1, method: "ping" };
    expect((await t.send("POST", "/mcp", { body, token: MCP_TOKEN })).body).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
    expect((await t.send("POST", `/mcp/${MCP_TOKEN}`, { body, token: null })).body).toEqual({ jsonrpc: "2.0", id: 1, result: {} });
    for (const r of [
      await t.send("POST", "/mcp", { body, token: null }),
      await t.send("POST", "/mcp", { body, token: APP_TOKEN }),
      await t.send("POST", "/mcp", { body, token: "x".repeat(32) }),
      await t.send("POST", `/mcp/${APP_TOKEN}`, { body, token: null }),
      await t.send("POST", "/mcp/wrong", { body, token: MCP_TOKEN }),
    ]) {
      expect(r.status).toBe(401);
      expect(r.body).toBe("Unauthorized");
    }
  });

  it("refuses a tool call with a wrong token before running it", async () => {
    const before = snapshot();
    const r = await rpc("tools/call", { name: "add_coach_note", arguments: { text: "Test" } }, { token: APP_TOKEN });
    expect(r.status).toBe(401);
    expect(changedTables(before)).toEqual([]);
    expect(t.count("coach_notes")).toBe(0);
  });

  it("refuses anything but POST, and bad JSON", async () => {
    const get = await t.send("GET", "/mcp", { token: MCP_TOKEN });
    expect(get.status).toBe(405);
    expect(get.res.headers.get("Allow")).toBe("POST");
    expect((await t.send("DELETE", "/mcp", { token: MCP_TOKEN })).status).toBe(405);
    const bad = await t.send("POST", "/mcp", { body: "{nope", token: MCP_TOKEN });
    expect(bad.status).toBe(400);
    expect(bad.body).toEqual({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
  });

  it("answers initialize with the tools and prompts capabilities, and the instructions", async () => {
    const r = await rpc("initialize", { protocolVersion: "2025-03-26" });
    expect(r.body.result.serverInfo).toEqual({ name: "climbing-coach", version: "1.0.0" });
    expect(r.body.result.capabilities).toEqual({ tools: { listChanged: false }, prompts: { listChanged: false } });
    expect(r.body.result.instructions).toContain("get_overview");
    expect(r.body.result.instructions).toContain("report_issue"); // the owner's copy has the triage part
    expect(typeof r.body.result.protocolVersion).toBe("string");
  });

  it("answers notifications with 202 and no body, batches with an array, unknown methods with -32601", async () => {
    const note = await t.send("POST", "/mcp", { body: { jsonrpc: "2.0", method: "notifications/initialized" }, token: MCP_TOKEN });
    expect(note.status).toBe(202);
    expect(note.body).toBe("");
    const batch = await t.send("POST", "/mcp", {
      body: [
        { jsonrpc: "2.0", id: 1, method: "ping" },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 2, method: "nope" },
      ],
      token: MCP_TOKEN,
    });
    expect(batch.body).toEqual([
      { jsonrpc: "2.0", id: 1, result: {} },
      { jsonrpc: "2.0", id: 2, error: { code: -32601, message: "Method not found: nope" } },
    ]);
  });

  it("answers an unknown tool with -32602 and does not count it as a use", async () => {
    const r = await rpc("tools/call", { name: "drop_everything", arguments: {} });
    expect(r.body.error).toEqual({ code: -32602, message: "Unknown tool: drop_everything" });
    expect(t.count("connector_use")).toBe(0);
  });

  it("tools/list gives every tool a name, description and object schema, and leaks no server code", async () => {
    const r = await rpc("tools/list");
    const list = r.body.result.tools as Record<string, any>[];
    expect(list.length).toBeGreaterThan(20);
    for (const tl of list) {
      expect(Object.keys(tl).sort().filter((k) => !["annotations"].includes(k))).toEqual(["description", "inputSchema", "name"]);
      expect(tl.inputSchema.type).toBe("object");
      expect(tl.description.length).toBeGreaterThan(20);
    }
    expect(new Set(list.map((x) => x.name)).size).toBe(list.length); // no duplicate names
  });

  it("serves the prompts lists and the voice-note prompts", async () => {
    const list = await rpc("prompts/list");
    const names = list.body.result.prompts.map((p: any) => p.name);
    expect(names).toEqual(expect.arrayContaining(["morning_log", "training_log", "daily_review"]));
    const get = await rpc("prompts/get", { name: "morning_log" });
    expect(get.body.result.messages[0].content.text).toMatch(/morning/i);
    expect((await rpc("prompts/get", { name: "nope" })).body.error.code).toBe(-32602);
  });

  it("turned off in the app: tool calls and prompts are refused, nothing runs and nothing is recorded", async () => {
    t.sqlite.exec("UPDATE profile SET value = 'off' WHERE key = 'coach_enabled'");
    const before = snapshot();
    const r = await call("add_coach_note", { text: "Test note" });
    expect(r).toMatchObject({ isError: true, text: "Claude coach is turned off in the app" });
    expect(changedTables(before)).toEqual([]);
    expect(t.count("connector_use")).toBe(0);
    expect((await rpc("prompts/get", { name: "morning_log" })).body.error.message).toBe("Claude coach is turned off in the app");
    expect((await rpc("tools/list")).body.result.tools.length).toBeGreaterThan(20); // the lists stay
  });

  it("a successful tool call records that the connector was used, once", async () => {
    expect(t.count("connector_use")).toBe(0);
    await call("get_schema");
    await call("get_schema");
    expect(t.count("connector_use")).toBe(1);
  });
});

// --- read tools --------------------------------------------------------------------------------------------

describe("read tools change nothing", () => {
  tool("get_overview", async () => {
    const sid = addSession({ type: "boulder", max_grade: "6C", duration_min: 60, rpe: 7 });
    const iid = addInjury({ session_id: sid });
    t.sqlite.prepare("INSERT INTO injury_updates (injury_id, date, pain) VALUES (?, ?, 3)").run(iid, YESTERDAY);
    addPlan(TOMORROW, "Test plan entry");
    const before = snapshot();
    const r = await call("get_overview", { date: TODAY, days: 7 });
    expect(r.isError).toBe(false);
    expect(changedTables(before)).toEqual([]);
    expect(r.json.warnings).toBeUndefined();
    expect(r.json.sessions).toHaveLength(1);
    expect(r.json.sessions[0]).toMatchObject({ id: sid, date: YESTERDAY, type: "boulder", duration_min: 60, rpe: 7, max_grade: "6C" });
    expect(r.json.sessions[0].grade).toMatchObject({ discipline: "boulder" });
    expect(r.json.active_injuries).toHaveLength(1);
    expect(r.json.active_injuries[0]).toMatchObject({ id: iid, body_part: "Finger - test" });
    expect(r.json.plan_past_and_next_9_days.map((e: any) => e.title)).toEqual(["Test plan entry"]);
    expect(Object.keys(r.json)).toEqual(
      expect.arrayContaining(["profile", "active_injuries", "training_load", "readiness", "sessions", "plan_past_and_next_9_days", "coach", "gyms", "locations", "benchmark_names", "week_summary"]),
    );
  });

  it("get_overview: days and date are used, with the climber's today as the default, and an injury kept in the profile is a warning", async () => {
    addSession({ date: "2031-02-20" });
    addSession({ date: YESTERDAY });
    const wide = await call("get_overview", { date: TODAY, days: 30 });
    const narrow = await call("get_overview", { date: TODAY, days: 3 });
    expect(wide.json.sessions).toHaveLength(2);
    expect(narrow.json.sessions).toHaveLength(1);
    expect((await call("get_overview")).json.sessions).toHaveLength(1); // 14 days back from the faked today
    t.sqlite.exec("INSERT INTO profile (key, value) VALUES ('current_injury', 'Test sore finger')");
    const warned = await call("get_overview", { date: TODAY });
    expect(warned.json.warnings).toHaveLength(1);
    expect(warned.json.warnings[0]).toMatch(/injur/i);
  });

  tool("get_schema", async () => {
    const before = snapshot();
    const r = await call("get_schema");
    expect(changedTables(before)).toEqual([]);
    expect(r.isError).toBe(false);
    for (const table of ["sessions", "checkins", "injuries", "plan", "profile", "benchmarks", "coach_notes"]) expect(r.text).toContain(`CREATE TABLE ${table}`);
    expect(r.text).toMatch(/training load = duration_min \* rpe/); // the column comments come from the server code
    expect(r.text).not.toMatch(/app_feedback/);
    expect(r.text).not.toMatch(/_routine_secrets/);
  });

  tool("get_report", async () => {
    addSession({ date: YESTERDAY, type: "boulder", duration_min: 60, rpe: 5 });
    addSession({ date: "2031-02-01", type: "lead" });
    addBenchmark();
    const before = snapshot();
    const r = await call("get_report", { report: "sessions", from: YESTERDAY, to: TODAY });
    expect(r.json).toEqual([expect.objectContaining({ date: YESTERDAY, type: "boulder", load: 300 })]);
    expect((await call("get_report", { report: "load_by_type" })).json).toHaveLength(2);
    expect((await call("get_report", { report: "benchmarks", name: "Test hang" })).json).toHaveLength(1);
    expect((await call("get_report", { report: "benchmarks", name: "Other" })).json).toEqual([]);
    for (const report of ["checkins", "hangs", "injuries", "injury_updates", "plan", "coach_notes", "daily_load"]) {
      expect((await call("get_report", { report })).isError, report).toBe(false);
    }
    expect(changedTables(before)).toEqual([]);
  });

  it("get_report: caps the result at 500 rows, and bad arguments are errors", async () => {
    t.sqlite.exec("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 501) INSERT INTO benchmarks (date, name, value) SELECT '2031-01-01', 'Test', i FROM n");
    const r = await call("get_report", { report: "benchmarks" });
    expect(r.json.truncated).toBe(true);
    expect(r.json.rows).toHaveLength(500);
    await refused("get_report", {}, /report must be one of/);
    await refused("get_report", { report: "toString" }, /report must be one of/);
    await refused("get_report", { report: "users" }, /report must be one of/);
    await refused("get_report", { report: "plan", from: "yesterday" }, /from must be/);
    await refused("get_report", { report: "benchmarks", name: 5 }, /name must be text/);
  });

  tool("query", async () => {
    addSession({ type: "boulder", rpe: 5 });
    addSession({ type: "lead", rpe: 6 });
    const before = snapshot();
    const r = await call("query", { sql: "SELECT type, rpe FROM sessions ORDER BY id" });
    expect(r.json).toEqual([
      { type: "boulder", rpe: 5 },
      { type: "lead", rpe: 6 },
    ]);
    expect((await call("query", { sql: "WITH s AS (SELECT rpe FROM sessions) SELECT SUM(rpe) AS total FROM s;" })).json).toEqual([{ total: 11 }]);
    expect((await call("query", { sql: "  select count(*) as n from plan  " })).json).toEqual([{ n: 0 }]);
    expect(changedTables(before)).toEqual([]);
  });

  it("query: caps the result at 500 rows and says so", async () => {
    t.sqlite.exec("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 501) INSERT INTO benchmarks (date, name, value) SELECT '2031-01-01', 'Test', i FROM n");
    const r = await call("query", { sql: "SELECT id FROM benchmarks ORDER BY id" });
    expect(r.json.truncated).toBe(true);
    expect(r.json.rows).toHaveLength(500);
    expect((await call("query", { sql: "SELECT id FROM benchmarks WHERE id <= 500" })).json).toHaveLength(500);
  });

  it("query: cannot modify data, however the statement is written", async () => {
    const sid = addSession();
    addPlan(TOMORROW);
    t.sqlite.exec("INSERT INTO app_feedback (text, status) VALUES ('Test feedback', 'new')");
    const attempts = [
      "INSERT INTO coach_notes (date, text) VALUES ('2031-03-10', 'x')",
      "UPDATE sessions SET rpe = 1",
      "DELETE FROM sessions",
      "DROP TABLE sessions",
      "ALTER TABLE sessions ADD COLUMN x TEXT",
      "CREATE TABLE evil (a)",
      "REPLACE INTO profile (key, value) VALUES ('goal', 'x')",
      "PRAGMA foreign_keys = OFF",
      "VACUUM",
      "ATTACH DATABASE ':memory:' AS other",
      "SELECT 1; DELETE FROM sessions",
      "SELECT 1; SELECT 2",
      "select * from sessions; drop table plan",
      "WITH x AS (SELECT 1) DELETE FROM sessions",
      "WITH x AS (SELECT 1) INSERT INTO coach_notes (date, text) SELECT '2031-03-10', 'x' FROM x",
      "WITH x AS (SELECT 1) UPDATE sessions SET rpe = 1",
      "SELECT 1 FROM sessions WHERE 1 = 0 UNION ALL DELETE FROM sessions",
      "-- comment\nDELETE FROM sessions",
      "DeLeTe FROM sessions",
      "  \n\tupdate sessions set rpe = 2",
      "EXPLAIN DELETE FROM sessions",
    ];
    for (const sql of attempts) await refused("query", { sql }, /Only|modifies|single statement/);
    expect(t.rows("SELECT id, rpe FROM sessions")).toEqual([{ id: sid, rpe: 6 }]);
    expect(t.count("plan")).toBe(1);
    expect(t.count("coach_notes")).toBe(0);
    expect(t.rows("SELECT name FROM sqlite_master WHERE name = 'evil'")).toEqual([]);
  });

  it("query: refuses tables starting with _ (secrets) and app_feedback (private until approved), in any spelling", async () => {
    t.sqlite.exec("INSERT INTO app_feedback (text, status) VALUES ('Test feedback', 'new')");
    for (const sql of [
      "SELECT * FROM _routine_secrets",
      "SELECT * FROM \"_routine_secrets\"",
      "SELECT * FROM `_routine_secrets`",
      "SELECT * FROM [_routine_secrets]",
      "select * from main._routine_secrets",
      "SELECT name FROM sqlite_master WHERE name = '_routine_secrets'",
      "SELECT 1 AS _x",
    ]) {
      await refused("query", { sql }, /starting with _/);
    }
    for (const sql of ["SELECT * FROM app_feedback", "select text from APP_FEEDBACK", "SELECT * FROM main.app_feedback", "SELECT * FROM \"app_feedback\"", "WITH f AS (SELECT * FROM app_feedback) SELECT * FROM f"]) {
      await refused("query", { sql }, /app_feedback can't be queried/);
    }
  });

  it("query: bad arguments are errors", async () => {
    await refused("query", {}, /.+/);
    await refused("query", undefined, /.+/);
    await refused("query", { sql: 5 }, /.+/);
    await refused("query", { sql: "" }, "Only SELECT / WITH queries are allowed.");
    await refused("query", { sql: "SELECT * FROM no_such_table" }, /no such table/);
    await refused("query", { sql: "SELEC 1" }, /Only SELECT/);
  });

  tool("convert_grade", async () => {
    const before = snapshot();
    const font = await call("convert_grade", { grade: "6C" });
    expect(font.json).toMatchObject({ input: "6C", discipline: "boulder" });
    expect(JSON.stringify(font.json)).toContain("V5");
    const yds = await call("convert_grade", { grade: "5.11b" });
    expect(yds.json).toMatchObject({ input: "5.11b", discipline: "route" });
    // the same text reads as Font for a boulder session and French for a rope session
    expect((await call("convert_grade", { grade: "6c", session_type: "boulder" })).json.discipline).toBe("boulder");
    expect((await call("convert_grade", { grade: "6c", session_type: "lead" })).json.discipline).toBe("route");
    expect(changedTables(before)).toEqual([]);
  });

  it("convert_grade: text that is not a grade is explained in plain text, not an error", async () => {
    for (const args of [{ grade: "project" }, { grade: "5+" }]) {
      const r = await call("convert_grade", args);
      expect(r.isError).toBe(false);
      expect(r.text).toMatch(/^Can't read /);
    }
    await refused("convert_grade", {}, "grade is required"); // the schema requires it (#198)
  });

  tool("get_log_checklist", async () => {
    const iid = addInjury({ body_part: "Elbow - test" });
    addPlan(TODAY, "Test plan entry");
    const before = snapshot();
    const morning = await call("get_log_checklist", { kind: "morning" });
    expect(morning.isError).toBe(false);
    expect(morning.text).toMatch(/morning/i);
    expect(morning.text).toContain(`${iid} = Elbow - test (left)`);
    const training = await call("get_log_checklist", { kind: "training", date: TODAY });
    expect(training.text).toMatch(/training/i);
    expect(training.text).toContain("Test plan entry");
    expect(training.text).toContain(TODAY);
    expect(changedTables(before)).toEqual([]);
  });

  it("get_log_checklist: a bad kind or date is refused", async () => {
    await refused("get_log_checklist", { kind: "evening" }, /kind must be one of/);
    await refused("get_log_checklist", {}, /kind must be one of/);
    await refused("get_log_checklist", { kind: "training", date: "10/03/2031" }, "date must be YYYY-MM-DD");
  });
});

// The limits each tool's inputSchema advertises are enforced for every tool in one place (worker/mcp-args.ts, #198).
describe("advertised argument limits (#198)", () => {
  it("#198 set_plan: a date that is not one, or a type or intensity outside the enums, saves nothing", async () => {
    addPlan(TOMORROW, "Existing");
    const ok = { date: TOMORROW, title: "Test" };
    await refused("set_plan", { entries: [ok, { ...ok, date: "next week" }] }, "entries[1].date must be YYYY-MM-DD");
    await refused("set_plan", { entries: [{ ...ok, date: "2031-02-30" }] }, "entries[0].date must be YYYY-MM-DD");
    await refused("set_plan", { entries: [{ ...ok, type: "swimming" }] }, "entries[0].type must be one of");
    await refused("set_plan", { entries: [{ ...ok, intensity: "extreme" }] }, "entries[0].intensity must be one of");
    await refused("set_plan", { entries: [{ ...ok, duration_min: 0 }] }, "entries[0].duration_min must be at least 1");
    await refused("set_plan", { entries: [ok], replace_dates: "false" }, "replace_dates must be true or false");
  });

  it("#198 add_coach_note: a date that is not YYYY-MM-DD is refused", async () => {
    await refused("add_coach_note", { text: "Test note", date: "tomorrow" }, "date must be YYYY-MM-DD");
    await refused("add_coach_note", { text: 5 }, "text must be text");
  });

  it("#198 log_session: rpe, duration_min, type and date outside the schema are refused", async () => {
    const ok = { type: "boulder", duration_min: 60, rpe: 5 };
    await refused("log_session", { ...ok, rpe: 11 }, "rpe must be a whole number 1-10");
    await refused("log_session", { ...ok, rpe: 0 }, "rpe must be a whole number 1-10");
    await refused("log_session", { ...ok, duration_min: 0 }, "duration_min must be at least 1");
    await refused("log_session", { ...ok, duration_min: 30.5 }, "duration_min must be a whole number");
    await refused("log_session", { ...ok, type: "swimming" }, "type must be one of");
    await refused("log_session", { ...ok, date: "10/03/2031" }, "date must be YYYY-MM-DD");
    await refused("log_session", { ...ok, type: null }, "type and duration_min are required (or parts)");
    expect(t.count("sessions")).toBe(0);
  });

  it("#198 delete_plan: a missing or malformed from/to is refused, not reported as nothing deleted", async () => {
    addPlan(TOMORROW);
    await refused("delete_plan", {}, "from is required");
    await refused("delete_plan", { from: TOMORROW }, "to is required");
    await refused("delete_plan", { from: "March", to: TOMORROW }, "from must be YYYY-MM-DD");
    await refused("delete_plan", { from: TOMORROW, to: "2031-13-01" }, "to must be YYYY-MM-DD");
  });

  it("#198 other tools: ranges, dates and value types are checked too", async () => {
    await refused("get_overview", { days: 91 }, "days must be a whole number 1-90");
    await refused("get_overview", { date: "today" }, "date must be YYYY-MM-DD");
    await refused("update_profile", { values: { goal: 5 } }, "values.goal must be text");
    await refused("update_profile", { values: ["Test"] }, "values must be an object");
  });

  it("#198 calls within the schema, and null for an optional argument, still work", async () => {
    const s = await writes("log_session", { type: "boulder", duration_min: 1, rpe: 10, outdoor: 1, date: null, max_grade: null, notes: null, tags: null, gym: null, plan_id: null, parts: null });
    expect(t.rows("SELECT date, outdoor FROM sessions WHERE id = ?", s.json.id)).toEqual([{ date: TODAY, outdoor: 1 }]);
    await writes("set_plan", { entries: [{ date: TOMORROW, title: "Test", type: null, intensity: null, details: null, duration_min: null, expected_benchmarks: null }] });
    const injury = addInjury();
    await writes("add_injury_update", { injury_id: injury, pain: 0, stiffness: 1 });
    expect((await call("get_overview", { days: 90, date: null as unknown as string })).isError).toBe(false);
  });

  it("#198 every limit keyword a tool advertises is one the server checks", async () => {
    const list = (await rpc("tools/list")).body.result.tools as { name: string; inputSchema: Record<string, any> }[];
    const checked = ["type", "enum", "pattern", "format", "minimum", "maximum", "minItems", "maxItems", "required", "properties", "items", "additionalProperties"];
    const unknown: string[] = [];
    const walk = (schema: Record<string, any>, where: string) => {
      for (const key of Object.keys(schema)) if (![...checked, "description", "default"].includes(key)) unknown.push(`${where}: ${key}`);
      for (const [name, p] of Object.entries(schema.properties ?? {})) walk(p as Record<string, any>, `${where}.${name}`);
      if (schema.items) walk(schema.items, `${where}[]`);
      if (schema.additionalProperties) walk(schema.additionalProperties, `${where}.*`);
    };
    for (const tl of list) walk(tl.inputSchema, tl.name);
    expect(unknown).toEqual([]);
  });
});

// --- plan, notes, profile, benchmarks, check-ins -----------------------------------------------------------

describe("plan tools", () => {
  tool("set_plan", async () => {
    const keepDay = addPlan("2031-03-20", "Other day");
    const r = await writes("set_plan", {
      entries: [
        { date: TOMORROW, title: "Limit bouldering", type: "boulder", intensity: "hard", details: "Warm-up 15 min: easy", duration_min: 75, expected_benchmarks: [{ name: "Test max hang", unit: "kg" }] },
        { date: "2031-03-12", title: "Rest", type: "rest", intensity: "rest" },
      ],
    });
    expect(r.json).toEqual({ saved: 2 });
    expect(r.changed).toEqual(["plan"]);
    const rows = t.rows("SELECT date, title, type, intensity, details, duration_min, expected_benchmarks, source FROM plan ORDER BY date");
    expect(rows).toEqual([
      { date: TOMORROW, title: "Limit bouldering", type: "boulder", intensity: "hard", details: "Warm-up 15 min: easy", duration_min: 75, expected_benchmarks: JSON.stringify([{ name: "Test max hang", unit: "kg" }]), source: "coach" },
      { date: "2031-03-12", title: "Rest", type: "rest", intensity: "rest", details: null, duration_min: null, expected_benchmarks: null, source: "coach" },
      { date: "2031-03-20", title: "Other day", type: "boulder", intensity: "moderate", details: null, duration_min: null, expected_benchmarks: null, source: "coach" },
    ]);
    expect(t.rows("SELECT id FROM plan WHERE date = '2031-03-20'")).toEqual([{ id: keepDay }]);
  });

  it("set_plan: replaces the entries on the dates it is given, and only those", async () => {
    addPlan(TOMORROW, "Old one");
    addPlan(TOMORROW, "Old two");
    addPlan("2031-03-12", "Untouched");
    await writes("set_plan", { entries: [{ date: TOMORROW, title: "New" }] });
    expect(t.rows("SELECT date, title FROM plan ORDER BY date, id")).toEqual([
      { date: TOMORROW, title: "New" },
      { date: "2031-03-12", title: "Untouched" },
    ]);
  });

  it("set_plan: replace_dates false adds next to the existing entries", async () => {
    addPlan(TOMORROW, "Existing");
    await writes("set_plan", { entries: [{ date: TOMORROW, title: "Extra" }], replace_dates: false });
    expect(t.rows("SELECT title FROM plan ORDER BY id")).toEqual([{ title: "Existing" }, { title: "Extra" }]);
  });

  it("set_plan: keep_app_entries keeps entries added by hand, and replacing drops the sessions pinned to the old entries", async () => {
    addPlan(TOMORROW, "By hand", "app");
    const coachEntry = addPlan(TOMORROW, "By coach", "coach");
    const sid = addSession({ plan_id: coachEntry });
    const r = await writes("set_plan", { entries: [{ date: TOMORROW, title: "New coach entry" }], keep_app_entries: true });
    expect(r.changed.sort()).toEqual(["plan", "sessions"]); // the session's pin is cleared, nothing else on it
    expect(t.rows("SELECT title, source FROM plan ORDER BY id")).toEqual([
      { title: "By hand", source: "app" },
      { title: "New coach entry", source: "coach" },
    ]);
    expect(t.rows("SELECT id, plan_id, rpe FROM sessions")).toEqual([{ id: sid, plan_id: null, rpe: 6 }]);
  });

  it("set_plan: bad entries are refused and nothing is saved", async () => {
    addPlan(TOMORROW, "Existing");
    await refused("set_plan", {}, /.+/);
    await refused("set_plan", { entries: "not a list" }, /.+/);
    await refused("set_plan", { entries: [{ date: TOMORROW }] }, /.+/); // no title
    // all or nothing: a bad second entry leaves the first unsaved and the existing entries in place
    await refused("set_plan", { entries: [{ date: TOMORROW, title: "Ok" }, { date: "2031-03-12" }] }, /.+/);
    expect(t.rows("SELECT title FROM plan")).toEqual([{ title: "Existing" }]);
  });

  tool("delete_plan", async () => {
    addPlan("2031-03-10", "Before");
    addPlan("2031-03-11", "Start");
    addPlan("2031-03-11", "Start two");
    addPlan("2031-03-13", "End");
    addPlan("2031-03-14", "After");
    const r = await writes("delete_plan", { from: "2031-03-11", to: "2031-03-13" });
    expect(r.json).toEqual({ deleted: 3 });
    expect(r.changed).toEqual(["plan"]);
    expect(t.rows("SELECT title FROM plan ORDER BY date")).toEqual([{ title: "Before" }, { title: "After" }]);
  });

  it("delete_plan: sessions pinned to a deleted entry stay and lose the pin; nothing else changes", async () => {
    const entry = addPlan(TOMORROW);
    const keep = addPlan("2031-03-12");
    const sid = addSession({ plan_id: entry });
    const other = addSession({ plan_id: keep });
    const r = await writes("delete_plan", { from: TOMORROW, to: TOMORROW });
    expect(r.changed.sort()).toEqual(["plan", "sessions"]);
    expect(t.rows("SELECT id, plan_id FROM sessions ORDER BY id")).toEqual([
      { id: sid, plan_id: null },
      { id: other, plan_id: keep },
    ]);
  });

  it("delete_plan: a range with nothing in it, or an empty or reversed one, deletes nothing", async () => {
    addPlan(TOMORROW);
    expect((await writes("delete_plan", { from: "2031-04-01", to: "2031-04-30" })).json).toEqual({ deleted: 0 });
    expect((await writes("delete_plan", { from: "2031-04-30", to: "2031-04-01" })).json).toEqual({ deleted: 0 });
    expect(t.count("plan")).toBe(1);
  });
});

describe("coach notes, profile, benchmarks and check-ins", () => {
  tool("add_coach_note", async () => {
    const r = await writes("add_coach_note", { text: "Test line one\nTest line two", date: "2031-03-12" });
    expect(r.changed).toEqual(["coach_notes"]);
    const rows = t.rows("SELECT id, date, text FROM coach_notes");
    expect(rows).toEqual([{ id: r.json.id, date: "2031-03-12", text: "Test line one\nTest line two" }]);
    const dflt = await writes("add_coach_note", { text: "Default date" }); // today in the climber's timezone
    expect(t.rows("SELECT date FROM coach_notes WHERE id = ?", dflt.json.id)).toEqual([{ date: TODAY }]);
  });

  it("add_coach_note: bad arguments are refused", async () => {
    await refused("add_coach_note", {}, /.+/);
    await refused("add_coach_note", { text: null }, /.+/);
  });

  tool("update_profile", async () => {
    t.sqlite.exec("INSERT INTO profile (key, value) VALUES ('level', 'Test level'), ('goal', 'Old goal')");
    const r = await writes("update_profile", { values: { goal: "Test goal", weekly_availability: "3 days", level: null } });
    expect(r.changed).toEqual(["profile"]);
    expect(r.json.warnings).toBeUndefined();
    expect(r.json.profile).toMatchObject({ goal: "Test goal", weekly_availability: "3 days" });
    expect(r.json.profile.level).toBeUndefined();
    expect(t.rows("SELECT key, value FROM profile WHERE key != 'coach_enabled' ORDER BY key")).toEqual([
      { key: "goal", value: "Test goal" },
      { key: "weekly_availability", value: "3 days" },
    ]);
    expect(t.rows("SELECT value FROM profile WHERE key = 'coach_enabled'")).toEqual([{ value: "on" }]);
  });

  it("update_profile: injury keys are not saved (with a warning), removing an old one is, and the coach switch cannot be changed", async () => {
    t.sqlite.exec("INSERT INTO profile (key, value) VALUES ('injury', 'Old text')");
    const r = await writes("update_profile", { values: { current_injury: "Test sore finger", injury: null, goal: "Test goal", coach_enabled: "off" } });
    expect(r.json.warnings).toHaveLength(2);
    expect(r.json.warnings.join(" ")).toMatch(/current_injury/);
    expect(r.json.warnings.join(" ")).toMatch(/coach_enabled/);
    expect(t.rows("SELECT key, value FROM profile ORDER BY key")).toEqual([
      { key: "coach_enabled", value: "on" },
      { key: "goal", value: "Test goal" },
    ]);
  });

  it("update_profile: values must be an object", async () => {
    await refused("update_profile", {}, "values must be an object");
    await refused("update_profile", { values: null }, "values must be an object");
    await refused("update_profile", { values: "goal" }, "values must be an object");
  });

  tool("log_benchmark", async () => {
    const r = await writes("log_benchmark", { date: "2031-03-08", name: "Test max hang", value: "25", unit: "kg added", notes: "Test note" });
    expect(r.changed).toEqual(["benchmarks"]);
    expect(t.rows("SELECT id, date, name, value, unit, notes, session_id FROM benchmarks")).toEqual([
      { id: r.json.id, date: "2031-03-08", name: "Test max hang", value: "25", unit: "kg added", notes: "Test note", session_id: null },
    ]);
    const minimal = await writes("log_benchmark", { name: "Test pull-ups", value: 12 as unknown as string }); // a number is stored as text
    expect(t.rows("SELECT date, value, unit, notes FROM benchmarks WHERE id = ?", minimal.json.id)).toEqual([{ date: TODAY, value: "12", unit: null, notes: null }]);
  });

  it("log_benchmark: bad arguments are refused", async () => {
    await refused("log_benchmark", { value: "5" }, /.+/);
  });

  it("#197 log_benchmark: a call without a value is refused, not saved as 'undefined'", async () => {
    await refused("log_benchmark", { name: "Test max hang" }, "value is required");
    await refused("log_benchmark", { name: "Test max hang", value: null }, "value is required");
    await refused("log_benchmark", { name: "Test max hang", value: "  " }, "value must not be blank");
    await refused("log_benchmark", { name: "Test max hang", value: { kg: 5 } }, "value must be text or a number");
    expect(t.count("benchmarks")).toBe(0);
  });

  tool("upsert_checkin", async () => {
    const r = await writes("upsert_checkin", { date: YESTERDAY, sleep_hours: 7.5, sleep_quality: 2, feeling: 4, drinks: 1, protein: "ok", weight_kg: 70.5, note: "Test note" });
    expect(r.changed).toEqual(["checkins"]);
    expect(r.json).toMatchObject({ date: YESTERDAY, sleep_hours: 7.5, sleep_quality: 2, feeling: 4, drinks: 1, protein: "ok", weight_kg: 70.5, note: "Test note" });
    expect(t.rows("SELECT date, sleep_hours, sleep_quality, feeling, drinks, protein, weight_kg, note FROM checkins")).toEqual([
      { date: YESTERDAY, sleep_hours: 7.5, sleep_quality: 2, feeling: 4, drinks: 1, protein: "ok", weight_kg: 70.5, note: "Test note" },
    ]);
  });

  it("upsert_checkin: partial, so omitted fields keep their value and null clears one; the date defaults to today", async () => {
    await writes("upsert_checkin", { date: YESTERDAY, sleep_quality: 3, feeling: 5, drinks: 0 });
    const r = await writes("upsert_checkin", { date: YESTERDAY, drinks: 3, feeling: null });
    expect(r.json).toMatchObject({ sleep_quality: 3, feeling: null, drinks: 3 });
    expect(t.rows("SELECT sleep_quality, feeling, drinks FROM checkins")).toEqual([{ sleep_quality: 3, feeling: null, drinks: 3 }]);
    await writes("upsert_checkin", { feeling: 2 });
    expect(t.rows("SELECT date, feeling FROM checkins ORDER BY date")).toEqual([
      { date: YESTERDAY, feeling: null },
      { date: TODAY, feeling: 2 },
    ]);
  });

  it("upsert_checkin: bad dates and out-of-range values are refused", async () => {
    await refused("upsert_checkin", { date: "10-03-2031", feeling: 3 }, "date must be YYYY-MM-DD");
    await refused("upsert_checkin", { date: TODAY, feeling: 9 }, /.+/);
    await refused("upsert_checkin", { date: TODAY, sleep_quality: 0 }, /.+/);
    await refused("upsert_checkin", { date: TODAY, protein: "lots" }, /.+/);
    await refused("upsert_checkin", { date: TODAY, drinks: -1 }, /.+/);
    await refused("upsert_checkin", { date: TODAY, sleep_hours: "plenty" }, /.+/);
  });
});

// --- sessions ----------------------------------------------------------------------------------------------

describe("session tools", () => {
  tool("log_session", async () => {
    const r = await writes("log_session", { date: YESTERDAY, type: "boulder", duration_min: 90, rpe: 7, max_grade: "6C", notes: "Test note", tags: ["crimpy", "slab"], outdoor: false, gym: "Test Gym" });
    expect(r.changed).toEqual(["sessions"]);
    expect(t.rows("SELECT id, date, type, duration_min, rpe, max_grade, notes, tags, outdoor, gym, plan_id, client_id FROM sessions")).toEqual([
      { id: r.json.id, date: YESTERDAY, type: "boulder", duration_min: 90, rpe: 7, max_grade: "6C", notes: "Test note", tags: "crimpy,slab", outdoor: 0, gym: "Test Gym", plan_id: null, client_id: null },
    ]);
  });

  it("log_session: the date defaults to today, a known gym spelling is reused, outdoor sessions go with a location, and a plan entry can be pinned", async () => {
    addSession({ gym: "Test Gym" });
    const entry = addPlan("2031-03-15");
    const a = await writes("log_session", { type: "lead", duration_min: 45, rpe: 5, gym: "test  gym" });
    const b = await writes("log_session", { type: "boulder", duration_min: 120, rpe: 6, outdoor: true, gym: "Test Crag", plan_id: entry });
    expect(t.rows("SELECT date, gym, outdoor, plan_id FROM sessions WHERE id IN (?, ?) ORDER BY id", a.json.id, b.json.id)).toEqual([
      { date: TODAY, gym: "Test Gym", outdoor: 0, plan_id: null },
      { date: TODAY, gym: "Test Crag", outdoor: 1, plan_id: entry },
    ]);
  });

  it("log_session: a session that mixed types is stored as one row per type, sharing date, rpe and gym", async () => {
    const r = await writes("log_session", {
      date: YESTERDAY,
      rpe: 6,
      gym: "Test Gym",
      max_grade: "6B",
      notes: "Test note",
      parts: [
        { type: "boulder", duration_min: 40 },
        { type: "lead", duration_min: 30 },
      ],
    });
    expect(r.changed).toEqual(["sessions"]);
    expect(r.json.ids).toHaveLength(2);
    const rows = t.rows("SELECT id, date, type, duration_min, rpe, gym, max_grade, notes, client_id FROM sessions ORDER BY id");
    expect(rows.map((x) => [x.id, x.date, x.type, x.duration_min, x.rpe, x.gym])).toEqual([
      [r.json.ids[0], YESTERDAY, "boulder", 40, 6, "Test Gym"],
      [r.json.ids[1], YESTERDAY, "lead", 30, 6, "Test Gym"],
    ]);
    expect(rows[0]).toMatchObject({ max_grade: "6B", notes: "Test note" }); // grade and notes on the first only
    expect(rows[1]).toMatchObject({ max_grade: null, notes: null });
    expect(String(rows[1].client_id)).toBe(`${rows[0].client_id}:part1`); // the app shows them as one session
  });

  it("log_session: bad arguments are refused and nothing is saved", async () => {
    const ok = { type: "boulder", duration_min: 60, rpe: 5 };
    await refused("log_session", {}, /.+/);
    await refused("log_session", { duration_min: 60, rpe: 5 }, "type and duration_min are required (or parts)");
    await refused("log_session", { type: "boulder", rpe: 5 }, "type and duration_min are required (or parts)");
    await refused("log_session", { ...ok, parts: [{ type: "boulder", duration_min: 30 }, { type: "lead", duration_min: 30 }] }, "pass either parts or type and duration_min, not both");
    await refused("log_session", { rpe: 5, parts: [{ type: "boulder", duration_min: 30 }] }, /.+/);
    await refused("log_session", { rpe: 5, parts: [{ type: "boulder", duration_min: 30 }, { type: "boulder", duration_min: 30 }] }, /.+/);
    await refused("log_session", { ...ok, type: "hangboard", tags: ["crimpy"] }, /tags/i);
    await refused("log_session", { ...ok, tags: ["not-a-tag"] }, /.+/);
    await refused("log_session", { ...ok, type: "strength", outdoor: true }, /outdoor/i);
    await refused("log_session", { ...ok, gym: 12 }, /.+/);
    await refused("log_session", { type: "boulder", duration_min: 60 }, /.+/); // no rpe
    await refused("log_session", { ...ok, plan_id: 999 }, /.+/); // no such plan entry
    expect(t.count("sessions")).toBe(0);
  });

  tool("update_session", async () => {
    const a = addSession({ type: "boulder", duration_min: 60, rpe: 6, max_grade: "6B", notes: "Old", tags: "crimpy", gym: "Test Gym" });
    const b = addSession({ type: "lead", duration_min: 30, rpe: 4, notes: "Other session" });
    const otherBefore = JSON.stringify(t.rows("SELECT * FROM sessions WHERE id = ?", b));
    const r = await writes("update_session", { id: a, rpe: 8, duration_min: 75, notes: null });
    expect(r.changed).toEqual(["sessions"]);
    expect(r.json).toMatchObject({ id: a, rpe: 8, duration_min: 75, notes: null, max_grade: "6B", type: "boulder", tags: "crimpy", gym: "Test Gym", date: YESTERDAY });
    expect(t.rows("SELECT id, date, type, duration_min, rpe, max_grade, notes, tags, gym FROM sessions WHERE id = ?", a)).toEqual([
      { id: a, date: YESTERDAY, type: "boulder", duration_min: 75, rpe: 8, max_grade: "6B", notes: null, tags: "crimpy", gym: "Test Gym" },
    ]);
    expect(JSON.stringify(t.rows("SELECT * FROM sessions WHERE id = ?", b))).toBe(otherBefore); // the other session is untouched
  });

  it("update_session: changing the type clears the tags and outdoor, a gym keeps its known spelling, a new date moves the benchmark results logged with it", async () => {
    addSession({ gym: "Test Gym" });
    const id = addSession({ type: "boulder", tags: "crimpy", outdoor: 1, gym: "Test Crag" });
    const bench = addBenchmark({ session_id: id });
    const unrelated = addBenchmark({});
    const r = await writes("update_session", { id, type: "strength", date: "2031-03-05" });
    expect(r.changed.sort()).toEqual(["benchmarks", "sessions"]);
    expect(t.rows("SELECT type, tags, outdoor, date FROM sessions WHERE id = ?", id)).toEqual([{ type: "strength", tags: null, outdoor: 0, date: "2031-03-05" }]);
    expect(t.rows("SELECT id, date FROM benchmarks ORDER BY id")).toEqual([
      { id: unrelated, date: YESTERDAY },
      { id: bench, date: "2031-03-05" },
    ].sort((x, y) => x.id - y.id));
    const g = await writes("update_session", { id, gym: "test gym" });
    expect(g.json.gym).toBe("Test Gym");
  });

  it("update_session: bad arguments and a missing session are refused and change nothing", async () => {
    const id = addSession();
    await refused("update_session", {}, /.+/);
    await refused("update_session", { id: "1" }, /.+/);
    await refused("update_session", { id: 9999, rpe: 5 }, "Session 9999 not found");
    await refused("update_session", { id, rpe: 11 }, /.+/);
    await refused("update_session", { id, rpe: 0 }, /.+/);
    await refused("update_session", { id, duration_min: -5 }, /.+/);
    await refused("update_session", { id, type: "swimming" }, /.+/);
    await refused("update_session", { id, date: "10/03/2031" }, /.+/);
    await refused("update_session", { id, tags: ["not-a-tag"] }, /.+/);
    await refused("update_session", { id, type: "strength", tags: ["crimpy"] }, /.+/);
    await refused("update_session", { id, plan_id: 9999 }, /.+/);
    expect(t.rows("SELECT rpe, type FROM sessions")).toEqual([{ rpe: 6, type: "boulder" }]);
  });

  tool("delete_session", async () => {
    const id = addSession({ notes: "Duplicate" });
    const keep = addSession({ notes: "Keep" });
    const iid = addInjury({ session_id: id });
    const bid = addBenchmark({ session_id: id });
    const r = await writes("delete_session", { id });
    expect(r.json.deleted).toMatchObject({ id, notes: "Duplicate", type: "boulder", duration_min: 60, rpe: 6 });
    expect(r.changed.sort()).toEqual(["benchmarks", "injuries", "sessions"]);
    expect(t.rows("SELECT id FROM sessions")).toEqual([{ id: keep }]);
    // the injury and the benchmark result stay, without the link
    expect(t.rows("SELECT id, session_id FROM injuries")).toEqual([{ id: iid, session_id: null }]);
    expect(t.rows("SELECT id, session_id, name FROM benchmarks")).toEqual([{ id: bid, session_id: null, name: "Test hang" }]);
  });

  it("delete_session: bad arguments and a missing session are refused", async () => {
    addSession();
    await refused("delete_session", {}, /.+/);
    await refused("delete_session", { id: "1" }, /.+/);
    await refused("delete_session", { id: 1.5 }, /.+/);
    await refused("delete_session", { id: 9999 }, "Session 9999 not found");
    expect(t.count("sessions")).toBe(1);
  });
});

// --- injuries ----------------------------------------------------------------------------------------------

describe("injury tools", () => {
  tool("report_injury", async () => {
    const sid = addSession();
    const r = await writes("report_injury", { body_part: " Finger - test A2 ", side: "right", description: "Test description", started_on: "2031-03-08", session_id: sid, pain: 4 });
    expect(r.changed.sort()).toEqual(["injuries", "injury_updates"]);
    expect(r.json).toMatchObject({ started_on: "2031-03-08", resolved_on: null });
    expect(t.rows("SELECT id, body_part, side, description, started_on, resolved_on, session_id FROM injuries")).toEqual([
      { id: r.json.id, body_part: "Finger - test A2", side: "right", description: "Test description", started_on: "2031-03-08", resolved_on: null, session_id: sid },
    ]);
    expect(t.rows("SELECT injury_id, date, pain FROM injury_updates")).toEqual([{ injury_id: r.json.id, date: "2031-03-08", pain: 4 }]);
  });

  it("report_injury: started_on defaults to today, and an injury that already healed is recorded in one step", async () => {
    const a = await writes("report_injury", { body_part: "Elbow" });
    expect(a.changed).toEqual(["injuries"]);
    expect(t.rows("SELECT started_on, resolved_on, side, description, session_id FROM injuries WHERE id = ?", a.json.id)).toEqual([
      { started_on: TODAY, resolved_on: null, side: null, description: null, session_id: null },
    ]);
    const b = await writes("report_injury", { body_part: "Knee", started_on: "2031-03-01", resolved_on: "2031-03-05" });
    expect(b.json).toMatchObject({ started_on: "2031-03-01", resolved_on: "2031-03-05" });
    expect(t.rows("SELECT resolved_on FROM injuries WHERE id = ?", b.json.id)).toEqual([{ resolved_on: "2031-03-05" }]);
  });

  it("report_injury: bad arguments are refused and nothing is saved", async () => {
    await refused("report_injury", {}, "body_part is required");
    await refused("report_injury", { body_part: "  " }, "body_part is required");
    await refused("report_injury", { body_part: "Finger", side: "middle" }, /side must be one of/);
    await refused("report_injury", { body_part: "Finger", description: 5 }, "description must be text");
    await refused("report_injury", { body_part: "Finger", started_on: TOMORROW }, /.+/); // in the future
    await refused("report_injury", { body_part: "Finger", started_on: "2031-03-08", resolved_on: "2031-03-01" }, /.+/); // before it started
    await refused("report_injury", { body_part: "Finger", started_on: "last week" }, /.+/);
    await refused("report_injury", { body_part: "Finger", pain: 11 }, "pain must be a whole number 0-10");
    await refused("report_injury", { body_part: "Finger", session_id: 0 }, /session_id/);
    await refused("report_injury", { body_part: "Finger", session_id: 9999 }, /.+/); // no such session
    expect(t.count("injuries")).toBe(0);
    expect(t.count("injury_updates")).toBe(0);
  });

  tool("add_injury_update", async () => {
    const id = addInjury();
    const other = addInjury({ body_part: "Elbow - test" });
    const r = await writes("add_injury_update", { injury_id: id, date: YESTERDAY, pain: 5, trend: "worse", stiffness: true, red_flags: ["swelling", "numbness"], note: "Test note" });
    expect(r.changed).toEqual(["injury_updates"]);
    expect(r.json.saved).toEqual({ injury_id: id, pain: 5, trend: "worse", stiffness: 1, red_flags: ["swelling", "numbness"], note: "Test note", date: YESTERDAY });
    expect(t.rows("SELECT injury_id, date, pain, trend, stiffness, red_flags, note FROM injury_updates")).toEqual([
      { injury_id: id, date: YESTERDAY, pain: 5, trend: "worse", stiffness: 1, red_flags: "swelling,numbness", note: "Test note" },
    ]);
    expect(t.rows("SELECT resolved_on FROM injuries WHERE id = ?", other)).toEqual([{ resolved_on: null }]);
  });

  it("add_injury_update: one update per injury per day: a second call changes only the fields it passes, an empty red_flags list clears them", async () => {
    const id = addInjury();
    await writes("add_injury_update", { injury_id: id, date: YESTERDAY, pain: 5, trend: "worse", stiffness: true, red_flags: ["swelling"], note: "Test note" });
    await writes("add_injury_update", { injury_id: id, date: YESTERDAY, pain: 3 });
    expect(t.rows("SELECT pain, trend, stiffness, red_flags, note FROM injury_updates")).toEqual([{ pain: 3, trend: "worse", stiffness: 1, red_flags: "swelling", note: "Test note" }]);
    await writes("add_injury_update", { injury_id: id, date: YESTERDAY, pain: 3, red_flags: [], stiffness: false });
    expect(t.rows("SELECT stiffness, red_flags FROM injury_updates")).toEqual([{ stiffness: 0, red_flags: null }]);
    const today = await writes("add_injury_update", { injury_id: id, pain: 2 }); // the date defaults to today
    expect(today.json.saved.date).toBe(TODAY);
    expect(t.count("injury_updates")).toBe(2);
  });

  it("add_injury_update: trend gone marks the injury healed on that date", async () => {
    const id = addInjury();
    const r = await writes("add_injury_update", { injury_id: id, date: YESTERDAY, pain: 0, trend: "gone" });
    expect(r.changed.sort()).toEqual(["injuries", "injury_updates"]);
    expect(t.rows("SELECT resolved_on FROM injuries WHERE id = ?", id)).toEqual([{ resolved_on: YESTERDAY }]);
  });

  it("add_injury_update: bad arguments are refused and nothing is saved", async () => {
    const id = addInjury();
    await refused("add_injury_update", { pain: 3 }, "injury_id is required");
    await refused("add_injury_update", { injury_id: id }, /pain/);
    await refused("add_injury_update", { injury_id: id, pain: 11 }, /pain/);
    await refused("add_injury_update", { injury_id: id, pain: "3" }, /pain/);
    await refused("add_injury_update", { injury_id: id, pain: 3, trend: "sideways" }, /trend must be one of/);
    await refused("add_injury_update", { injury_id: id, pain: 3, red_flags: ["fever"] }, /red_flags/);
    await refused("add_injury_update", { injury_id: id, pain: 3, stiffness: "yes" }, /stiffness/);
    await refused("add_injury_update", { injury_id: id, pain: 3, note: 5 }, "note must be text");
    await refused("add_injury_update", { injury_id: id, pain: 3, date: TOMORROW }, "date can't be in the future");
    await refused("add_injury_update", { injury_id: id, pain: 3, date: "monday" }, "date must be YYYY-MM-DD");
    await refused("add_injury_update", { injury_id: 9999, pain: 3 }, /.+/); // no such injury
    expect(t.count("injury_updates")).toBe(0);
  });

  tool("resolve_injury", async () => {
    const id = addInjury({ started_on: "2031-03-01" });
    const other = addInjury({ body_part: "Elbow - test" });
    const r = await writes("resolve_injury", { injury_id: id, resolved_on: "2031-03-08" });
    expect(r.json).toEqual({ injury_id: id, resolved_on: "2031-03-08" });
    expect(r.changed).toEqual(["injuries"]);
    expect(t.rows("SELECT id, resolved_on FROM injuries ORDER BY id")).toEqual([
      { id, resolved_on: "2031-03-08" },
      { id: other, resolved_on: null },
    ]);
    const dflt = await writes("resolve_injury", { injury_id: other }); // today
    expect(dflt.json).toEqual({ injury_id: other, resolved_on: TODAY });
  });

  it("resolve_injury: resolved_on null reopens a healed injury", async () => {
    const id = addInjury({ resolved_on: "2031-03-05" });
    const r = await writes("resolve_injury", { injury_id: id, resolved_on: null });
    expect(r.json).toEqual({ injury_id: id, reopened: true });
    expect(r.changed).toEqual(["injuries"]);
    expect(t.rows("SELECT resolved_on FROM injuries")).toEqual([{ resolved_on: null }]);
  });

  it("resolve_injury: bad arguments are refused and nothing changes", async () => {
    const id = addInjury({ started_on: "2031-03-05" });
    await refused("resolve_injury", {}, "injury_id is required");
    await refused("resolve_injury", { injury_id: "1" }, "injury_id must be a whole number");
    await refused("resolve_injury", { injury_id: id, resolved_on: "2031-03-01" }, /.+/); // before it started
    await refused("resolve_injury", { injury_id: id, resolved_on: TOMORROW }, /.+/);
    await refused("resolve_injury", { injury_id: id, resolved_on: "soon" }, /.+/);
    await refused("resolve_injury", { injury_id: 9999, resolved_on: TODAY }, /.+/);
    expect(t.rows("SELECT resolved_on FROM injuries")).toEqual([{ resolved_on: null }]);
  });
});

// --- the daily coach review --------------------------------------------------------------------------------

describe("coach review tools", () => {
  tool("start_daily_review", async () => {
    addSession({ date: YESTERDAY });
    addInjury();
    t.sqlite.exec("UPDATE sessions SET created_at = '2031-03-10T10:00:00Z'; UPDATE injuries SET created_at = '2031-03-10T10:00:00Z'");
    const r = await call("start_daily_review");
    expect(r.isError).toBe(false);
    expect(r.json).toMatchObject({ today: TODAY, last_run: null });
    expect(r.json.checked_at).toMatch(/^2031-03-10T12:00:\d\dZ$/);
    expect(Object.keys(r.json)).toEqual(
      expect.arrayContaining(["review_needed", "planned_days_ahead", "climbing_days", "changes", "open_questions"].filter((k) => k in r.json)),
    );
    expect(r.json.changes.sessions.length).toBe(1);
    expect(r.json.changes.new_injuries.length).toBe(1);
  });

  it("start_daily_review: reads, apart from the weekly question it adds when one is due", async () => {
    const before = snapshot();
    await call("start_daily_review");
    // nothing but coach_questions can change (the weekly question; none of the data tables)
    expect(changedTables(before).filter((x) => x !== "coach_questions")).toEqual([]);
  });

  it("start_daily_review: after a recorded run it only reports what is newer, and lists app feedback on the owner's copy", async () => {
    t.sqlite.exec("INSERT INTO app_feedback (text, status) VALUES ('Test feedback', 'new')");
    const owner = await call("start_daily_review");
    expect(owner.json.changes.new_feedback).toHaveLength(1);
    const added = await testApp({ INSTANCE_ID: "u2" });
    added.sqlite.exec("INSERT INTO profile (key, value) VALUES ('coach_enabled', 'on')");
    added.sqlite.exec("INSERT INTO app_feedback (text, status) VALUES ('Test feedback', 'new')");
    const other = await call("start_daily_review", {}, added);
    expect(other.json.changes.new_feedback).toEqual([]); // nothing resolves feedback there
  });

  tool("ask_question", async () => {
    const r = await writes("ask_question", { question: "How many days can you climb?", why: "To plan the week", options: ["2", "3", "4+"], allow_text: false, multi: true, expires_on: "2031-03-14" });
    expect(r.json).toEqual({ id: expect.any(Number), existing: false });
    expect(r.changed).toEqual(["coach_questions"]);
    expect(t.rows("SELECT question, why, options, allow_text, multi, expires_on, answer, closed_at FROM coach_questions")).toEqual([
      { question: "How many days can you climb?", why: "To plan the week", options: '["2","3","4+"]', allow_text: 0, multi: 1, expires_on: "2031-03-14", answer: null, closed_at: null },
    ]);
  });

  it("ask_question: free text by default, expiring in 3 days; asking the same open question again returns it", async () => {
    const a = await writes("ask_question", { question: "Anything new?" });
    expect(t.rows("SELECT options, allow_text, multi, expires_on FROM coach_questions")).toEqual([{ options: null, allow_text: 1, multi: 0, expires_on: "2031-03-13" }]);
    const again = await call("ask_question", { question: "ANYTHING NEW?" });
    expect(again.json).toEqual({ id: a.json.id, existing: true });
    expect(t.count("coach_questions")).toBe(1);
  });

  it("ask_question: bad arguments and a fourth open question are refused", async () => {
    await refused("ask_question", {}, /question/);
    await refused("ask_question", { question: "  " }, /question/);
    await refused("ask_question", { question: "One option?", options: ["Only"] }, "give at least 2 options, or none for a free-text question");
    await refused("ask_question", { question: "Dupes?", options: ["A", "a"] }, "options must be different");
    await refused("ask_question", { question: "Many?", options: Array.from({ length: 9 }, (_, i) => `Option ${i}`) }, "options must have at most 8 items");
    await refused("ask_question", { question: "Not a list?", options: "yes" }, "options must be a list");
    await refused("ask_question", { question: "Flag?", allow_text: "yes" }, "allow_text must be true or false");
    await refused("ask_question", { question: "Flag?", multi: "yes" }, "multi must be true or false");
    await refused("ask_question", { question: "Late?", expires_on: YESTERDAY }, "expires_on can't be in the past");
    await refused("ask_question", { question: "Far?", expires_on: "2031-04-30" }, /within 14 days/);
    await refused("ask_question", { question: "Date?", expires_on: "friday" }, "expires_on must be YYYY-MM-DD");
    for (const n of [1, 2, 3]) await call("ask_question", { question: `Question ${n}?` });
    await refused("ask_question", { question: "Question 4?" }, /already open \(max 3\)/);
    expect(t.count("coach_questions")).toBe(3);
  });

  tool("close_questions", async () => {
    const ids = [1, 2, 3].map((n) => Number(t.sqlite.prepare("INSERT INTO coach_questions (question, multi) VALUES (?, 0)").run(`Question ${n}?`).lastInsertRowid));
    t.sqlite.prepare("UPDATE coach_questions SET closed_at = '2031-03-01T00:00:00Z' WHERE id = ?").run(ids[2]);
    const r = await writes("close_questions", { ids: [ids[0], ids[2], 9999] });
    expect(r.json).toEqual({ closed: [ids[0]], not_found_or_already_closed: [ids[2], 9999] });
    expect(r.changed).toEqual(["coach_questions"]);
    expect(t.rows("SELECT id, closed_at IS NOT NULL AS closed FROM coach_questions ORDER BY id")).toEqual([
      { id: ids[0], closed: 1 },
      { id: ids[1], closed: 0 },
      { id: ids[2], closed: 1 },
    ]);
    expect(t.rows("SELECT closed_at FROM coach_questions WHERE id = ?", ids[2])).toEqual([{ closed_at: "2031-03-01T00:00:00Z" }]); // not re-stamped
  });

  it("close_questions: bad arguments are refused", async () => {
    t.sqlite.exec("INSERT INTO coach_questions (question, multi) VALUES ('Question?', 0)");
    await refused("close_questions", {}, "ids is required");
    await refused("close_questions", { ids: [] }, "ids must have at least 1 item");
    await refused("close_questions", { ids: "1" }, "ids must be a list");
    await refused("close_questions", { ids: [1, "2"] }, "ids[1] must be a whole number");
    expect(t.rows("SELECT closed_at FROM coach_questions")).toEqual([{ closed_at: null }]);
  });

  tool("record_coach_run", async () => {
    const r = await writes("record_coach_run", { outcome: "updated", summary: "Test line one\nTest line two", changes: ["Plan rewritten", "Note added"], seen_through: "2031-03-10T11:00:00Z" });
    expect(r.json).toEqual({ id: expect.any(Number), outcome: "updated", summary: "Test line one\nTest line two", changes: ["Plan rewritten", "Note added"], seen_through: "2031-03-10T11:00:00Z" });
    expect(r.changed).toEqual(["coach_runs"]);
    expect(t.rows("SELECT outcome, summary, changes, seen_through FROM coach_runs")).toEqual([
      { outcome: "updated", summary: "Test line one\nTest line two", changes: '["Plan rewritten","Note added"]', seen_through: "2031-03-10T11:00:00Z" },
    ]);
    const bare = await writes("record_coach_run", { outcome: "no_change" }); // seen_through defaults to now
    expect(bare.json).toMatchObject({ summary: null, changes: [], seen_through: "2031-03-10T12:00:00Z" });
  });

  it("record_coach_run: the next review starts from the recorded run", async () => {
    await call("record_coach_run", { outcome: "no_change", seen_through: "2031-03-10T11:00:00Z" });
    const r = await call("start_daily_review");
    expect(r.json.last_run).toMatchObject({ outcome: "no_change", seen_through: "2031-03-10T11:00:00Z" });
  });

  it("record_coach_run: bad arguments are refused and nothing is recorded", async () => {
    await refused("record_coach_run", {}, /outcome must be one of/);
    await refused("record_coach_run", { outcome: "great" }, /outcome must be one of/);
    await refused("record_coach_run", { outcome: "updated", changes: "plan" }, "changes must be a list");
    await refused("record_coach_run", { outcome: "updated", changes: Array.from({ length: 30 }, (_, i) => `Change ${i}`) }, /at most/);
    await refused("record_coach_run", { outcome: "updated", seen_through: "yesterday" }, /seen_through must be a UTC timestamp/);
    await refused("record_coach_run", { outcome: "updated", seen_through: "2031-03-11T00:00:00Z" }, "seen_through can't be in the future");
    await refused("record_coach_run", { outcome: "updated", summary: "x".repeat(2000) }, /too long/);
    expect(t.count("coach_runs")).toBe(0);
  });

  tool("resolve_feedback", async () => {
    const mk = (text: string, status = "new") => Number(t.sqlite.prepare("INSERT INTO app_feedback (text, status) VALUES (?, ?)").run(text, status).lastInsertRowid);
    const a = mk("Test feedback one");
    const b = mk("Test feedback two");
    const c = mk("Test feedback three", "approved");
    const r = await writes("resolve_feedback", { id: a, status: "filed", issue_number: 60, issue_url: "https://github.com/example/repo/issues/60", reply: "Filed as #60" });
    expect(r.json).toEqual({ id: a, status: "filed", issue_number: 60, issue_url: "https://github.com/example/repo/issues/60", reply: "Filed as #60" });
    expect(r.changed).toEqual(["app_feedback"]);
    expect(t.rows("SELECT id, status, issue_number, reply, handled_at IS NOT NULL AS handled FROM app_feedback ORDER BY id")).toEqual([
      { id: a, status: "filed", issue_number: 60, reply: "Filed as #60", handled: 1 },
      { id: b, status: "new", issue_number: null, reply: null, handled: 0 },
      { id: c, status: "approved", issue_number: null, reply: null, handled: 0 },
    ]);
    const declined = await writes("resolve_feedback", { id: c, status: "declined", reply: "Out of scope" }); // an approved item can be resolved too
    expect(declined.json).toMatchObject({ id: c, status: "declined", reply: "Out of scope" });
  });

  it("resolve_feedback: bad arguments, an unknown item and an already handled one are refused", async () => {
    const a = Number(t.sqlite.prepare("INSERT INTO app_feedback (text, status) VALUES ('Test feedback', 'new')").run().lastInsertRowid);
    const done = Number(t.sqlite.prepare("INSERT INTO app_feedback (text, status) VALUES ('Handled feedback', 'declined')").run().lastInsertRowid);
    await refused("resolve_feedback", {}, /.+/);
    await refused("resolve_feedback", { id: a }, /.+/);
    await refused("resolve_feedback", { id: a, status: "maybe" }, /.+/);
    await refused("resolve_feedback", { id: a, status: "filed" }, /issue_number/); // filed needs the issue
    await refused("resolve_feedback", { id: a, status: "duplicate" }, /issue_number/);
    await refused("resolve_feedback", { id: "1", status: "declined" }, "id must be a whole number");
    await refused("resolve_feedback", { id: 9999, status: "declined" }, "Feedback 9999 not found");
    await refused("resolve_feedback", { id: done, status: "filed", issue_number: 5 }, `Feedback ${done} not found`);
    expect(t.rows("SELECT status FROM app_feedback ORDER BY id")).toEqual([{ status: "new" }, { status: "declined" }]);
  });
});

// --- GitHub: list_issues and report_issue ------------------------------------------------------------------

describe("GitHub tools", () => {
  const REPO = "test-owner/test-repo";
  const API = `https://api.github.com/repos/${REPO}`;
  let hits: { method: string; url: string; body?: any }[];
  let roadmap: string;

  // A fake GitHub for one fake repo. Anything else (another host or another repo) throws, so a test fails if the
  // server reaches for it.
  function fakeGithub() {
    hits = [];
    roadmap = "Planned work.\n\n### v2 - Later\n- [ ] #7\n";
    vi.stubGlobal("fetch", async (url: unknown, init: RequestInit = {}) => {
      const u = String(url);
      const method = init.method ?? "GET";
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      hits.push({ method, url: u, body });
      if (!u.startsWith(`${API}/`)) throw new Error(`unexpected outbound request: ${method} ${u}`);
      const path = u.slice(API.length);
      if (path.startsWith("/issues?state=")) {
        return Response.json([
          { number: 3, title: "Test idea", state: "open", labels: [{ name: "enhancement" }], milestone: { title: "v2 - Later" }, html_url: `https://github.com/${REPO}/issues/3` },
          { number: 4, title: "A pull request", state: "open", labels: [], milestone: null, html_url: "x", pull_request: {} },
        ]);
      }
      if (path.startsWith("/milestones")) return Response.json([{ number: 2, title: "v2 - Later", description: "Later work" }]);
      if (path === "/issues" && method === "POST") return Response.json({ number: 60, html_url: `https://github.com/${REPO}/issues/60` });
      if (path === "/issues/14" && method === "GET") return Response.json({ body: roadmap });
      if (path === "/issues/14" && method === "PATCH") return Response.json({ body: (roadmap = body.body) });
      throw new Error(`unexpected GitHub call: ${method} ${path}`);
    });
  }
  const owner = (extra: Record<string, unknown> = {}) => {
    const app = testApp({ GITHUB_TOKEN: "test-token", GITHUB_REPO: REPO, GITHUB_ROADMAP_ISSUE: "14", ...extra });
    app.sqlite.exec("INSERT INTO profile (key, value) VALUES ('coach_enabled', 'on')");
    fakeGithub(); // after testApp, which installs its own stub
    return app;
  };
  const names = async (app: TestApp) => ((await rpc("tools/list", undefined, { app })).body.result.tools as { name: string }[]).map((x) => x.name);

  tool("list_issues", async () => {
    const app = owner();
    const before = snapshot(app);
    const r = await call("list_issues", { state: "all" }, app);
    expect(r.isError).toBe(false);
    expect(r.json).toEqual({
      issues: [{ number: 3, title: "Test idea", state: "open", labels: ["enhancement"], milestone: "v2 - Later", url: `https://github.com/${REPO}/issues/3` }], // pull requests are left out
      milestones: [{ number: 2, title: "v2 - Later", description: "Later work" }],
    });
    expect(hits.map((h) => `${h.method} ${h.url.slice(API.length)}`).sort()).toEqual(["GET /issues?state=all&per_page=100", "GET /milestones?state=open&per_page=100"]);
    expect(changedTables(before, app)).toEqual([]);
    await call("list_issues", {}, app);
    expect(hits.at(-1)!.url).toContain("state=open");
  });

  tool("report_issue", async () => {
    const app = owner();
    const before = snapshot(app);
    const r = await call("report_issue", { title: "Test idea", body: "Generic description", labels: ["enhancement"], priority: "P1", milestone: "v2 - later" }, app);
    expect(r.isError, r.text).toBe(false);
    expect(r.json).toEqual({ number: 60, url: `https://github.com/${REPO}/issues/60`, roadmap: "added to #14" });
    expect(changedTables(before, app)).toEqual([]); // GitHub only, no row in the database
    const post = hits.find((h) => h.method === "POST")!;
    expect(post.url).toBe(`${API}/issues`);
    expect(post.body).toMatchObject({ title: "Test idea", labels: ["enhancement", "priority: P1"], milestone: 2 });
    expect(post.body.body).toContain("Generic description");
    expect(roadmap).toContain("- [ ] #7\n- [ ] #60");
    expect(hits.every((h) => h.url.startsWith(`${API}/`))).toBe(true);
  });

  it("report_issue: bad label, priority or milestone is refused before anything is filed", async () => {
    const app = owner();
    expect((await call("report_issue", { title: "Test", body: "Test", labels: ["not-a-label"] }, app)).text).toMatch(/labels\[0\] must be one of/); // #198
    expect((await call("report_issue", { title: "Test", body: "Test", priority: "P9" }, app)).text).toMatch(/priority must be one of/);
    expect((await call("report_issue", { title: "Test", body: "Test", milestone: "v9 - Nope" }, app)).text).toMatch(/No open milestone/);
    expect(hits.filter((h) => h.method !== "GET")).toEqual([]);
  });

  it("without a GitHub token or repo, both tools are hidden, calling them is an unknown tool, and nothing is sent anywhere", async () => {
    for (const env of [{}, { GITHUB_TOKEN: "test-token" }, { GITHUB_REPO: REPO }]) {
      const app = testApp(env);
      app.sqlite.exec("INSERT INTO profile (key, value) VALUES ('coach_enabled', 'on')");
      const list = await names(app);
      expect(list).not.toContain("report_issue");
      expect(list).not.toContain("list_issues");
      for (const name of ["list_issues", "report_issue"]) {
        const r = await rpc("tools/call", { name, arguments: { title: "Test", body: "Test" } }, { app });
        expect(r.body.error).toEqual({ code: -32602, message: `Unknown tool: ${name}` });
      }
      expect(app.outbound).toEqual([]);
    }
  });

  it("an added instance (INSTANCE_ID) has no issue, feedback or triage tools even with a token, and its instructions have no triage part", async () => {
    const app = owner({ INSTANCE_ID: "u2" });
    const list = await names(app);
    for (const name of ["list_issues", "report_issue", "resolve_feedback"]) expect(list).not.toContain(name);
    for (const name of ["list_issues", "report_issue", "resolve_feedback"]) {
      const r = await rpc("tools/call", { name, arguments: { title: "Test", body: "Test", id: 1, status: "declined" } }, { app });
      expect(r.body.error.code).toBe(-32602);
    }
    expect((await rpc("initialize", { protocolVersion: "2025-03-26" }, { app })).body.result.instructions).not.toContain("report_issue");
    expect(hits).toEqual([]);
  });
});

// --- the guard ---------------------------------------------------------------------------------------------

describe("coverage of the registered tools", () => {
  it("every tool the server lists has a success test here, and every test here is for a listed tool", async () => {
    const app = testApp({ GITHUB_TOKEN: "test-token", GITHUB_REPO: "test-owner/test-repo" }); // the owner's copy with GitHub on lists them all
    const listed = ((await rpc("tools/list", undefined, { app })).body.result.tools as { name: string }[]).map((x) => x.name).sort();
    expect(listed.length).toBeGreaterThanOrEqual(24);
    expect([...covered].sort()).toEqual(listed);
  });

  it("an added instance lists the same tools, less the owner's", async () => {
    const owner = testApp({ GITHUB_TOKEN: "test-token", GITHUB_REPO: "test-owner/test-repo" });
    const added = testApp({ GITHUB_TOKEN: "test-token", GITHUB_REPO: "test-owner/test-repo", INSTANCE_ID: "u2" });
    const all = ((await rpc("tools/list", undefined, { app: owner })).body.result.tools as { name: string }[]).map((x) => x.name);
    const some = ((await rpc("tools/list", undefined, { app: added })).body.result.tools as { name: string }[]).map((x) => x.name);
    expect(all.filter((n) => !some.includes(n)).sort()).toEqual(["list_issues", "report_issue", "resolve_feedback"]);
    expect(some.every((n) => all.includes(n))).toBe(true);
  });
});
