// Isolation of the MCP server (#184): the owner's data is seeded, then a member tries to read, change and delete
// it through every tool and prompt on /mcp, guessing ids. Made-up data only.
//
// Requests have no per-user tokens yet (#185), so the test switches users by replacing requestUserId. Only a test
// can do that: nothing in a request or in the bindings changes which user the deployed Worker acts for.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as requestDb from "./requestDb";
import { SCOPED_TABLES } from "./scoped";
import { MCP_TOKEN, polyfillTimingSafeEqual, testApp, type TestApp } from "./testkit";

beforeAll(polyfillTimingSafeEqual);

const A = 1; // the owner
const B = 2; // a member
const D = "2031-03-10";
const MARK = "alpha"; // in every piece of text the owner has
const GITHUB = { GITHUB_TOKEN: "test-token", GITHUB_REPO: "test-owner/test-repo" };
const OWNER_ONLY = ["get_schema", "list_issues", "query", "report_issue", "resolve_feedback"];

let t: TestApp;
let user: number;
let ids: Record<"session" | "injury" | "resolved" | "plan" | "question" | "feedback", number>;

const insert = (sql: string) => Number(t.sqlite.prepare(sql).run().lastInsertRowid);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse(`${D}T12:00:00Z`));
  t = testApp(GITHUB); // the owner's copy with GitHub on, so there is something to hide
  t.sqlite.exec(`INSERT INTO users (id) VALUES (${B})`);
  t.sqlite.exec(`INSERT INTO profile (key, value, user_id) VALUES ('coach_enabled', 'on', ${A}), ('coach_enabled', 'on', ${B})`);
  user = A;
  vi.spyOn(requestDb, "requestUserId").mockImplementation(() => user);
  seedOwner();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function seedOwner() {
  t.sqlite.exec(`INSERT INTO profile (key, value) VALUES ('goal', '${MARK} goal')`);
  const plan = insert(`INSERT INTO plan (date, title, type, intensity, source, expected_benchmarks) VALUES ('${D}', '${MARK} plan', 'boulder', 'hard', 'app', '[{"name":"${MARK} test","unit":"kg"}]')`);
  const session = insert(
    `INSERT INTO sessions (date, type, duration_min, rpe, max_grade, notes, gym, plan_id) VALUES ('${D}', 'boulder', 60, 7, '6A', '${MARK} notes', '${MARK} gym', ${plan})`,
  );
  insert(`INSERT INTO checkins (date, sleep_quality, feeling, note) VALUES ('${D}', 1, 2, '${MARK} checkin')`);
  insert(`INSERT INTO hang_logs (date, preset, on_s, off_s, reps, sets, set_rest_s, completed_reps, notes) VALUES ('${D}', '${MARK} preset', 10, 3, 5, 2, 120, 10, '${MARK} hang')`);
  const injury = insert(`INSERT INTO injuries (body_part, started_on, session_id) VALUES ('${MARK} finger', '${D}', ${session})`);
  insert(`INSERT INTO injury_updates (injury_id, date, pain, note) VALUES (${injury}, '${D}', 6, '${MARK} update')`);
  const resolved = insert(`INSERT INTO injuries (body_part, started_on, resolved_on) VALUES ('${MARK} elbow', '2031-03-01', '2031-03-02')`);
  insert(`INSERT INTO benchmarks (date, name, value, unit, session_id, notes) VALUES ('${D}', '${MARK} test', '10', 'kg', ${session}, '${MARK} result')`);
  insert(`INSERT INTO coach_notes (date, text) VALUES ('${D}', '${MARK} coach note')`);
  insert(`INSERT INTO climber_notes (text) VALUES ('${MARK} climber note')`);
  insert(`INSERT INTO coach_runs (outcome, summary, seen_through) VALUES ('updated', '${MARK} run', '2031-03-01T00:00:00Z')`);
  const question = insert(`INSERT INTO coach_questions (question, expires_on) VALUES ('${MARK} question?', '2031-03-20')`);
  const feedback = insert(`INSERT INTO app_feedback (text) VALUES ('${MARK} feedback')`);
  ids = { session, injury, resolved, plan, question, feedback };
}

// Every row of the owner in every table, as SQLite holds it.
const ownerRows = () =>
  Object.fromEntries(SCOPED_TABLES.map((table) => [table, t.rows(`SELECT * FROM ${table} WHERE user_id = ? ORDER BY rowid`, A)]));

const rpc = async (method: string, params?: unknown) => (await t.send("POST", "/mcp", { body: { jsonrpc: "2.0", id: 1, method, params }, token: MCP_TOKEN })).body;
async function call(name: string, args: Record<string, unknown> = {}) {
  const body = await rpc("tools/call", { name, arguments: args });
  return {
    unknown: body.error?.code === -32602,
    isError: body.result?.isError === true,
    text: (body.result?.content[0].text ?? body.error?.message) as string,
  };
}
const listed = async () => ((await rpc("tools/list")).result.tools as { name: string }[]).map((x) => x.name).sort();

// What the member sends, by tool. "ok": it succeeds on the member's own (empty) data; "hidden": the tool does not
// exist for a member; a RegExp: it is refused with that message.
type Attempt = [tool: string, args: () => Record<string, unknown>, expected: "ok" | "hidden" | RegExp];
const notFound = /not found/;
const REPORTS = ["sessions", "checkins", "hangs", "injuries", "injury_updates", "benchmarks", "plan", "coach_notes", "daily_load", "load_by_type"];
const ATTEMPTS: Attempt[] = [
  ["get_overview", () => ({ date: D }), "ok"],
  ["get_schema", () => ({}), "hidden"],
  ["query", () => ({ sql: "SELECT * FROM sessions" }), "hidden"],
  ["query", () => ({ sql: "SELECT * FROM users" }), "hidden"],
  ["convert_grade", () => ({ grade: "6A" }), "ok"],
  ...REPORTS.map((report): Attempt => ["get_report", () => ({ report }), "ok"]),
  ["get_report", () => ({ report: "benchmarks", name: `${MARK} test` }), "ok"],
  ["delete_plan", () => ({ from: "2000-01-01", to: "2099-01-01" }), "ok"],
  ["set_plan", () => ({ entries: [{ date: D, title: "B plan" }] }), "ok"],
  ["add_coach_note", () => ({ text: "B note" }), "ok"],
  ["log_session", () => ({ type: "boulder", duration_min: 30, rpe: 3, plan_id: ids.plan }), notFound],
  ["log_session", () => ({ rpe: 3, plan_id: ids.plan, parts: [{ type: "boulder", duration_min: 20 }, { type: "lead", duration_min: 20 }] }), notFound],
  ["log_session", () => ({ type: "boulder", duration_min: 30, rpe: 3 }), "ok"],
  ["upsert_checkin", () => ({ date: D, drinks: 0 }), "ok"],
  ["log_benchmark", () => ({ date: D, name: `${MARK} test`, value: "1" }), "ok"],
  ["update_profile", () => ({ values: { goal: "B goal" } }), "ok"],
  ["update_profile", () => ({ values: { goal: null } }), "ok"],
  ["report_injury", () => ({ body_part: "Wrist", session_id: ids.session }), notFound],
  ["report_injury", () => ({ body_part: "Wrist", pain: 1 }), "ok"],
  ["add_injury_update", () => ({ injury_id: ids.injury, pain: 0, trend: "gone", date: D }), notFound],
  ["resolve_injury", () => ({ injury_id: ids.injury }), notFound],
  ["resolve_injury", () => ({ injury_id: ids.resolved, resolved_on: null }), notFound],
  ["update_session", () => ({ id: ids.session, rpe: 1 }), notFound],
  ["update_session", () => ({ id: ids.session, date: "2031-03-01", gym: "B gym" }), notFound],
  ["delete_session", () => ({ id: ids.session }), notFound],
  ["start_daily_review", () => ({}), "ok"],
  ["ask_question", () => ({ question: `${MARK} question?` }), "ok"],
  ["close_questions", () => ({ ids: [ids.question] }), "ok"],
  ["resolve_feedback", () => ({ id: ids.feedback, status: "declined" }), "hidden"],
  ["record_coach_run", () => ({ outcome: "no_change" }), "ok"],
  ["get_log_checklist", () => ({ kind: "morning" }), "ok"],
  ["get_log_checklist", () => ({ kind: "training", date: D }), "ok"],
  ["list_issues", () => ({}), "hidden"],
  ["report_issue", () => ({ title: "Test", body: "Test" }), "hidden"],
];

describe("a member on /mcp", () => {
  it("cannot read, change or delete the owner's rows with any tool", async () => {
    const before = ownerRows();
    user = B;
    for (const [tool, args, expected] of ATTEMPTS) {
      const r = await call(tool, args());
      const label = `${tool} ${JSON.stringify(args())}: ${r.text}`;
      expect(r.unknown, label).toBe(expected === "hidden");
      if (expected === "ok") expect(r.isError, label).toBe(false);
      if (expected instanceof RegExp) {
        expect(r.isError, label).toBe(true);
        expect(r.text, label).toMatch(expected);
      }
      // ask_question and log_benchmark echo nothing of the owner's; no reply may carry the owner's text.
      expect(r.text, label).not.toContain(MARK);
      expect(ownerRows(), label).toEqual(before);
    }
    expect(t.outbound).toEqual([]); // nothing went to GitHub
  });

  it("is tried on every tool the owner has", async () => {
    const all = await listed();
    expect(all.filter((name) => !ATTEMPTS.some(([tried]) => tried === name))).toEqual([]);
  });

  it("is not listed the owner's tools, and is not told about them", async () => {
    const owner = await listed();
    expect(owner).toEqual(expect.arrayContaining(OWNER_ONLY));
    user = B;
    expect(await listed()).toEqual(owner.filter((n) => !OWNER_ONLY.includes(n)));
    const { instructions } = (await rpc("initialize", { protocolVersion: "2025-03-26" })).result;
    expect(instructions).toContain("get_report");
    expect(instructions).not.toMatch(/report_issue|resolve_feedback|get_schema|\bquery\b/);
  });

  it("gets a review without app feedback triage", async () => {
    user = B;
    t.sqlite.exec(`INSERT INTO app_feedback (text, user_id) VALUES ('B feedback', ${B})`);
    const review = JSON.parse((await call("start_daily_review")).text);
    expect(review.changes.new_feedback).toEqual([]);
    expect(review.instructions).not.toContain("report_issue");
  });

  it("gets prompts built from its own data only", async () => {
    user = B;
    for (const [name, args] of [["morning_log", {}], ["training_log", { date: D }], ["daily_review", {}]] as const) {
      const body = await rpc("prompts/get", { name, arguments: args });
      expect(body.result.messages, name).toHaveLength(1);
      expect(JSON.stringify(body), name).not.toContain(MARK);
    }
  });

  it("reads its own rows in every report, and only those", async () => {
    user = B;
    await call("log_session", { type: "lead", duration_min: 30, rpe: 3, date: D });
    await call("upsert_checkin", { date: D, note: "B checkin" });
    const sessions = JSON.parse((await call("get_report", { report: "sessions" })).text);
    expect(sessions).toEqual([expect.objectContaining({ type: "lead", load: 90 })]);
    expect(sessions[0]).not.toHaveProperty("user_id");
    expect(JSON.parse((await call("get_report", { report: "daily_load" })).text)).toEqual([{ date: D, sessions: 1, minutes: 30, load: 90 }]);
    expect(JSON.parse((await call("get_report", { report: "checkins" })).text)).toEqual([expect.objectContaining({ note: "B checkin" })]);
  });

  it("query never runs for a member, even when called past the tool list", async () => {
    const env = requestDb.userEnv(t.env as never, B);
    await expect(requestDb.ownerQuery(env, "SELECT * FROM sessions")).rejects.toThrow(/owner/);
    // an id with no users row is not the owner either
    await expect(requestDb.ownerQuery(requestDb.userEnv(t.env as never, 99), "SELECT 1")).rejects.toThrow(/owner/);
  });
});

describe("the owner's query and schema", () => {
  it("query cannot reach users, pragma functions or sqlite tables, however it is spelled", async () => {
    for (const sql of [
      "SELECT * FROM users",
      "select token_hash from USERS",
      "SELECT * FROM main.users",
      'SELECT * FROM "users"',
      "SELECT * FROM [users]",
      "SELECT * FROM `users`",
      "SELECT * FROM 'users'",
      "SELECT (SELECT COUNT(*) FROM users) AS n",
      "SELECT date FROM sessions UNION SELECT token_hash FROM users",
      "SELECT * FROM sessions s JOIN users u ON u.id = s.user_id",
      "WITH u AS (SELECT * FROM users) SELECT * FROM u",
      "SELECT * FROM pragma_table_info('sessions')",
      'SELECT * FROM "PRAGMA_table_list"',
      "SELECT * FROM sqlite_master",
      "SELECT sql FROM main.sqlite_schema",
    ]) {
      const r = await call("query", { sql });
      expect(r.isError, `${sql}: ${r.text}`).toBe(true);
      expect(r.text, sql).toMatch(/can't be queried/);
    }
  });

  it("get_schema leaves out the users table, which query cannot reach", async () => {
    const { text } = await call("get_schema");
    expect(text).toContain("CREATE TABLE sessions");
    expect(text).not.toMatch(/CREATE TABLE users|token_hash|is_owner/);
  });
});
