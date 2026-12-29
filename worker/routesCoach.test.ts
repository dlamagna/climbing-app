// The coach, feedback and connector REST routes, and the MCP endpoint's token checks, through the real worker on an
// in-memory SQLite. Success cases, rejection cases for the writes, and replays with the same Idempotency-Key.
// The worker's outgoing request to Claude's routine trigger is a stub (testkit.ts), never the network.
// Token checks for every route are in routesAuth.test.ts. Made-up data only.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MCP_TOKEN, ORIGIN, polyfillTimingSafeEqual, testApp, type TestApp } from "./testkit";

beforeAll(() => {
  polyfillTimingSafeEqual();
  vi.useFakeTimers({ toFake: ["Date"] });
});
afterAll(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const TODAY = "2031-03-10";
const URL_OK = "https://api.anthropic.com/v1/claude_code/routines/trig_abc123/fire";
const TRIGGER_TOKEN = "t".repeat(24); // low entropy on purpose: the secret scanner must not flag it

let t: TestApp;
let clock = Date.parse(`${TODAY}T12:00:00Z`);
beforeEach(() => {
  // The routine trigger refuses a second start within a minute, per worker instance: move on between tests.
  clock += 10 * 60_000;
  vi.setSystemTime(clock);
  t = testApp();
});
const coachOn = () => t.sqlite.exec("INSERT INTO profile (key, value) VALUES ('coach_enabled', 'on')");
const question = (over: Record<string, unknown> = {}) => {
  const q = { question: "Test question?", options: JSON.stringify(["Yes", "No"]), allow_text: 0, ...over };
  return Number(t.sqlite.prepare("INSERT INTO coach_questions (question, options, allow_text) VALUES (?, ?, ?)").run(q.question as string, q.options as string, q.allow_text as number).lastInsertRowid);
};

describe("coach questions", () => {
  it("PUT answers a question with one of its options, or skips it", async () => {
    const a = question();
    const r = await t.send("PUT", `/api/coach/questions/${a}`, { body: { answer: "Yes" } });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ id: a, answer: "Yes", status: "answered" });
    expect(t.rows("SELECT answer FROM coach_questions WHERE id = ?", a)).toEqual([{ answer: "Yes" }]);
    const b = question();
    expect((await t.send("PUT", `/api/coach/questions/${b}`, { body: { skip: true } })).body).toMatchObject({ status: "skipped" });
  });

  it("PUT rejects an answer outside the options, an empty one, a closed or missing question, and changes nothing", async () => {
    const a = question();
    expect((await t.send("PUT", `/api/coach/questions/${a}`, { body: { answer: "Maybe" } })).status).toBe(400);
    expect((await t.send("PUT", `/api/coach/questions/${a}`, { body: {} })).status).toBe(400);
    expect(t.rows("SELECT answer, skipped_at FROM coach_questions")).toEqual([{ answer: null, skipped_at: null }]);
    t.sqlite.exec("UPDATE coach_questions SET closed_at = '2031-03-09T00:00:00Z'");
    expect((await t.send("PUT", `/api/coach/questions/${a}`, { body: { answer: "Yes" } })).status).toBe(400);
    expect((await t.send("PUT", "/api/coach/questions/999", { body: { answer: "Yes" } })).status).toBe(404);
  });
});

describe("notes to the coach", () => {
  it("POST stores the note, GET lists it", async () => {
    const r = await t.send("POST", "/api/coach/notes", { body: { text: "Test note" } });
    expect(r.status).toBe(200);
    expect(t.rows("SELECT text FROM climber_notes")).toEqual([{ text: "Test note" }]);
    expect((await t.send("GET", "/api/coach/notes")).body).toMatchObject([{ id: r.body.id, text: "Test note" }]);
  });

  it("POST rejects empty, blank and over-long notes and writes nothing", async () => {
    for (const text of [undefined, "", "   ", "x".repeat(2001), 5]) {
      expect((await t.send("POST", "/api/coach/notes", { body: { text } })).status, String(text).slice(0, 10)).toBe(400);
    }
    expect(t.count("climber_notes")).toBe(0);
  });

  it("replaying POST with the same key stores one note", async () => {
    const first = await t.send("POST", "/api/coach/notes", { body: { text: "Test note" }, key: "key-n1" });
    const again = await t.send("POST", "/api/coach/notes", { body: { text: "Test note" }, key: "key-n1" });
    expect(again.body).toEqual(first.body);
    expect(t.count("climber_notes")).toBe(1);
  });
});

describe("coach activity and the connector", () => {
  it("GET /coach/runs returns the past runs and the automatic-start status", async () => {
    t.sqlite.exec("INSERT INTO coach_runs (outcome, summary, seen_through) VALUES ('updated', 'Test summary', '2031-03-09T00:00:00Z')");
    const r = await t.send("GET", "/api/coach/runs?limit=5");
    expect(r.status).toBe(200);
    expect(r.body.runs).toMatchObject([{ outcome: "updated", summary: "Test summary" }]);
    expect(r.body.last_run).toMatchObject({ summary: "Test summary" });
    expect(r.body.auto).toMatchObject({ enabled: false });
  });

  it("GET /coach/connector reports the switch, use, automatic reviews and whether this is the owner's copy", async () => {
    expect((await t.send("GET", "/api/coach/connector")).body).toEqual({ enabled: false, used: false, automatic: false, triage: true, urlShown: true });
    const added = testApp({ INSTANCE_ID: "u2" });
    expect((await added.send("GET", "/api/coach/connector")).body.triage).toBe(false);
  });

  it("PUT /coach/enabled switches the coach, and rejects a value that is not true or false", async () => {
    expect((await t.send("PUT", "/api/coach/enabled", { body: { enabled: true } })).body).toMatchObject({ enabled: true });
    expect(t.rows("SELECT value FROM profile WHERE key = 'coach_enabled'")[0].value).toMatch(/^on/);
    expect((await t.send("PUT", "/api/coach/enabled", { body: { enabled: false } })).body).toMatchObject({ enabled: false });
    for (const enabled of ["yes", 1, undefined, null]) {
      expect((await t.send("PUT", "/api/coach/enabled", { body: { enabled } })).status).toBe(400);
    }
    expect(t.rows("SELECT value FROM profile WHERE key = 'coach_enabled'")).toEqual([{ value: "off" }]);
  });

  it("GET /coach/connector/url returns the connector URL with the MCP token, never cached", async () => {
    const r = await t.send("GET", "/api/coach/connector/url");
    expect(r.body).toEqual({ url: `${ORIGIN}/mcp/${MCP_TOKEN}` });
    expect(r.res.headers.get("cache-control")).toBe("no-store");
    const placeholder = testApp({ MCP_TOKEN: "replace-me-please" });
    expect((await placeholder.send("GET", "/api/coach/connector/url")).body).toEqual({ url: null });
  });
});

describe("routines", () => {
  it("GET /coach/routines says nothing can start while the coach is off or nothing is set up", async () => {
    expect((await t.send("GET", "/api/coach/routines")).body).toEqual({ review: false, worker: false });
    coachOn();
    expect((await t.send("GET", "/api/coach/routines")).body).toEqual({ review: false, worker: false });
  });

  it("POST /coach/routines/review/run starts the review through the saved trigger, and logs the start", async () => {
    coachOn();
    await t.send("PUT", "/api/coach/routine-setup", { body: { url: URL_OK, token: TRIGGER_TOKEN } });
    expect((await t.send("GET", "/api/coach/routines")).body).toEqual({ review: true, worker: false });
    const r = await t.send("POST", "/api/coach/routines/review/run");
    expect([r.status, r.body]).toEqual([200, { session_url: "https://claude.example/session/abc" }]);
    expect(t.outbound).toHaveLength(1);
    expect(t.outbound[0].url).toBe(URL_OK);
    expect((t.outbound[0].init?.headers as Record<string, string>).Authorization).toBe(`Bearer ${TRIGGER_TOKEN}`);
    expect(t.rows("SELECT routine, started_by, status FROM routine_starts")).toEqual([{ routine: "review", started_by: "app", status: "started" }]);
  });

  it("POST /coach/routines/:name/run refuses an unknown routine, a routine that is not set up, and a second tap within a minute", async () => {
    coachOn();
    expect((await t.send("POST", "/api/coach/routines/nope/run")).status).toBe(404);
    expect((await t.send("POST", "/api/coach/routines/review/run")).status).toBe(400);
    expect((await t.send("POST", "/api/coach/routines/worker/run")).status).toBe(400);
    await t.send("PUT", "/api/coach/routine-setup", { body: { url: URL_OK, token: TRIGGER_TOKEN } });
    expect((await t.send("POST", "/api/coach/routines/review/run")).status).toBe(200);
    expect((await t.send("POST", "/api/coach/routines/review/run")).status).toBe(400);
    expect(t.outbound).toHaveLength(1);
  });

  it("POST /coach/routines/review/run is refused while the coach is off, and sends nothing", async () => {
    t.sqlite.exec("INSERT INTO _routine_secrets (routine, url, token) VALUES ('review', '" + URL_OK + "', '" + TRIGGER_TOKEN + "')");
    t.sqlite.exec("INSERT INTO profile (key, value) VALUES ('coach_enabled', 'off')");
    expect((await t.send("POST", "/api/coach/routines/review/run")).status).toBe(400);
    expect(t.outbound).toEqual([]);
  });

  it("PUT /coach/routine-setup saves the trigger and never returns the token; DELETE removes it", async () => {
    coachOn();
    expect((await t.send("GET", "/api/coach/routine-setup")).body).toEqual({ source: null, triage: true });
    const put = await t.send("PUT", "/api/coach/routine-setup", { body: { url: URL_OK, token: TRIGGER_TOKEN } });
    expect(put.body).toEqual({ source: "app", triage: true });
    expect(JSON.stringify(put.body)).not.toContain(TRIGGER_TOKEN);
    expect(t.rows("SELECT routine, url, token FROM _routine_secrets")).toEqual([{ routine: "review", url: URL_OK, token: TRIGGER_TOKEN }]);
    expect((await t.send("DELETE", "/api/coach/routine-setup")).body).toEqual({ source: null, triage: true });
    expect(t.count("_routine_secrets")).toBe(0);
  });

  it.each<[string, unknown]>([
    ["a URL that is not a routine trigger", { url: "https://example.com/hook", token: TRIGGER_TOKEN }],
    ["a trigger URL on another host", { url: "https://api.anthropic.com.example.com/v1/claude_code/routines/trig_abc/fire", token: TRIGGER_TOKEN }],
    ["no token", { url: URL_OK }],
    ["a token with spaces", { url: URL_OK, token: "two words" }],
    ["a token that is too long", { url: URL_OK, token: "t".repeat(501) }],
    ["no body fields", {}],
  ])("PUT /coach/routine-setup rejects %s and stores nothing", async (_what, body) => {
    coachOn();
    expect((await t.send("PUT", "/api/coach/routine-setup", { body })).status).toBe(400);
    expect(t.count("_routine_secrets")).toBe(0);
  });

  it("PUT /coach/routine-setup is refused while the coach is off", async () => {
    expect((await t.send("PUT", "/api/coach/routine-setup", { body: { url: URL_OK, token: TRIGGER_TOKEN } })).status).toBe(400);
    expect(t.count("_routine_secrets")).toBe(0);
  });

  it("POST /coach/routine-setup/test starts one review through the saved trigger", async () => {
    coachOn();
    expect((await t.send("POST", "/api/coach/routine-setup/test")).status).toBe(400); // nothing saved yet
    await t.send("PUT", "/api/coach/routine-setup", { body: { url: URL_OK, token: TRIGGER_TOKEN } });
    const r = await t.send("POST", "/api/coach/routine-setup/test");
    expect([r.status, r.body]).toEqual([200, { session_url: "https://claude.example/session/abc" }]);
    expect(t.outbound).toHaveLength(1);
  });
});

describe("climbing days", () => {
  it("PUT stores the pick as an answered question; picking again the same day replaces it", async () => {
    coachOn();
    const r = await t.send("PUT", "/api/coach/climbing-days", { body: { days: ["2031-03-12", "2031-03-11", "2031-03-12"], note: "Evenings" } });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ days: ["2031-03-11", "2031-03-12"], note: "Evenings" });
    expect(t.rows("SELECT topic, answer FROM coach_questions")).toEqual([{ topic: `climb_days:${TODAY}`, answer: expect.stringContaining("Evenings") }]);
    await t.send("PUT", "/api/coach/climbing-days", { body: { days: [] } });
    expect(t.rows("SELECT answer FROM coach_questions")).toEqual([{ answer: "No climbing" }]);
  });

  it.each<[string, unknown]>([
    ["days that are not a list", { days: "2031-03-11" }],
    ["a day that is not a date", { days: ["tomorrow"] }],
    ["a day in the past", { days: ["2031-03-01"] }],
    ["a day beyond the window", { days: ["2031-06-01"] }],
    ["a note that is too long", { days: [], note: "x".repeat(301) }],
  ])("PUT rejects %s and stores nothing", async (_what, body) => {
    coachOn();
    expect((await t.send("PUT", "/api/coach/climbing-days", { body })).status).toBe(400);
    expect(t.count("coach_questions")).toBe(0);
  });

  it("PUT is refused while the coach is off", async () => {
    expect((await t.send("PUT", "/api/coach/climbing-days", { body: { days: [] } })).status).toBe(400);
    expect(t.count("coach_questions")).toBe(0);
  });
});

describe("app feedback waiting for the owner's approval", () => {
  const add = (text: string) =>
    t.sqlite.exec(`INSERT INTO app_feedback (text, status, source_instance, source_name) VALUES ('${text}', 'waiting_approval', 'u2', 'Sample User')`);

  it("counts the waiting items, approves with the shown text and rejects another", async () => {
    add("Test idea one");
    add("Test idea two");
    expect((await t.send("GET", "/api/feedback/waiting")).body).toEqual({ count: 2 });
    const ok = await t.send("POST", "/api/feedback/1/review", { body: { decision: "approve", text: "Test idea one" } });
    expect([ok.status, ok.body]).toEqual([200, { ok: true }]);
    expect((await t.send("POST", "/api/feedback/2/review", { body: { decision: "reject" } })).status).toBe(200);
    expect(t.rows("SELECT status FROM app_feedback ORDER BY id")).toEqual([{ status: "approved" }, { status: "rejected" }]);
    expect((await t.send("GET", "/api/feedback/waiting")).body).toEqual({ count: 0 });
  });

  it("rejects a bad decision, a changed text and an unknown id, and changes nothing", async () => {
    add("Test idea one");
    for (const body of [{}, { decision: "maybe" }, { decision: "approve" }, { decision: "priority" }]) {
      expect((await t.send("POST", "/api/feedback/1/review", { body })).status, JSON.stringify(body)).toBe(400);
    }
    expect((await t.send("POST", "/api/feedback/1/review", { body: { decision: "approve", text: "Edited since" } })).status).toBeGreaterThanOrEqual(400);
    expect((await t.send("POST", "/api/feedback/999/review", { body: { decision: "reject" } })).status).toBe(404);
    expect(t.rows("SELECT status FROM app_feedback")).toEqual([{ status: "waiting_approval" }]);
  });
});

describe("app feedback (the owner's copy)", () => {
  it("POST stores it, GET lists it, PUT edits it while it is new, DELETE removes it", async () => {
    const r = await t.send("POST", "/api/feedback", { body: { text: "Test idea", priority: "P2" } });
    expect(r.status).toBe(200);
    expect(t.rows("SELECT text, priority, status FROM app_feedback")).toEqual([{ text: "Test idea", priority: "P2", status: "new" }]);
    expect((await t.send("GET", "/api/feedback")).body).toMatchObject([{ id: r.body.id, text: "Test idea", own: true, can_edit: true, can_delete: true }]);
    expect((await t.send("PUT", `/api/feedback/${r.body.id}`, { body: { text: "Better idea", priority: null } })).body).toEqual({ ok: true });
    expect(t.rows("SELECT text, priority FROM app_feedback")).toEqual([{ text: "Better idea", priority: null }]);
    expect((await t.send("DELETE", `/api/feedback/${r.body.id}`)).body).toEqual({ ok: true });
    expect(t.count("app_feedback")).toBe(0);
  });

  it("POST rejects empty text and a priority that does not exist, and writes nothing", async () => {
    for (const body of [{ text: "" }, { text: "   " }, {}, { text: "Test idea", priority: "P9" }, { text: "x".repeat(5000) }]) {
      expect((await t.send("POST", "/api/feedback", { body })).status, JSON.stringify(body).slice(0, 40)).toBe(400);
    }
    expect(t.count("app_feedback")).toBe(0);
  });

  it("PUT rejects empty text, and feedback the coach has already handled, and changes nothing", async () => {
    const { body } = await t.send("POST", "/api/feedback", { body: { text: "Test idea" } });
    expect((await t.send("PUT", `/api/feedback/${body.id}`, { body: { text: "" } })).status).toBe(400);
    t.sqlite.exec("UPDATE app_feedback SET status = 'declined'");
    expect((await t.send("PUT", `/api/feedback/${body.id}`, { body: { text: "Changed" } })).status).toBe(400);
    expect((await t.send("PUT", "/api/feedback/999", { body: { text: "Changed" } })).status).toBeGreaterThanOrEqual(400);
    expect(t.rows("SELECT text FROM app_feedback")).toEqual([{ text: "Test idea" }]);
  });

  it("replaying POST with the same key stores it once", async () => {
    const first = await t.send("POST", "/api/feedback", { body: { text: "Test idea" }, key: "key-f1" });
    const again = await t.send("POST", "/api/feedback", { body: { text: "Test idea" }, key: "key-f1" });
    expect(again.body).toEqual(first.body);
    expect(t.count("app_feedback")).toBe(1);
  });
});

describe("MCP endpoint", () => {
  const rpc = (tt: TestApp, path: string, token: string | null, method: string, params: unknown = {}) =>
    tt.send("POST", path, { token, body: { jsonrpc: "2.0", id: 1, method, params } });

  it("answers with the token in the path or as a bearer header", async () => {
    coachOn();
    const viaPath = await rpc(t, `/mcp/${MCP_TOKEN}`, null, "tools/list");
    expect(viaPath.status).toBe(200);
    expect(viaPath.body.result.tools.length).toBeGreaterThan(0);
    const viaHeader = await rpc(t, "/mcp", MCP_TOKEN, "tools/list");
    expect(viaHeader.status).toBe(200);
    expect(viaHeader.body.result.tools).toEqual(viaPath.body.result.tools);
  });

  it("refuses a write without the right token and stores nothing; with it, the tool writes", async () => {
    coachOn();
    const args = { name: "log_session", arguments: { date: TODAY, type: "boulder", duration_min: 45, rpe: 5 } };
    expect((await rpc(t, "/mcp", null, "tools/call", args)).status).toBe(401);
    expect((await rpc(t, "/mcp", "x".repeat(32), "tools/call", args)).status).toBe(401);
    expect((await rpc(t, `/mcp/${"x".repeat(32)}`, null, "tools/call", args)).status).toBe(401);
    expect(t.count("sessions")).toBe(0);
    const ok = await rpc(t, `/mcp/${MCP_TOKEN}`, null, "tools/call", args);
    expect(ok.status).toBe(200);
    expect(t.rows("SELECT type, duration_min, rpe FROM sessions")).toEqual([{ type: "boulder", duration_min: 45, rpe: 5 }]);
  });
});
