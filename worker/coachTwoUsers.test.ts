// The per-user coach (#186): the switch, routine secrets, auto start, the weekly question, connector status and
// member feedback, each with two users through the real worker (REST and /mcp). The routine trigger is a stub, so
// nothing leaves the test. Made-up data only.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { MAX_AUTO_REVIEWS_PER_DAY } from "./autoStart";
import { nowStamp } from "./coach";
import { resetCooldowns } from "./routines";
import { APP_TOKEN, MCP_TOKEN, addUser, polyfillTimingSafeEqual, testApp, type TestApp } from "./testkit";

beforeAll(polyfillTimingSafeEqual);

const URL_A = "https://api.anthropic.com/v1/claude_code/routines/trig_userone/fire";
const URL_B = "https://api.anthropic.com/v1/claude_code/routines/trig_usertwo/fire";
const URL_SECRET = "https://api.anthropic.com/v1/claude_code/routines/trig_secret/fire";
const MONDAY = "2031-03-10";
const session = { date: MONDAY, type: "boulder", duration_min: 60, rpe: 6 };

let t: TestApp;
let a: { app: string; mcp: string };
let b: { app: string; mcp: string };

beforeEach(() => {
  resetCooldowns();
  t = testApp({ GITHUB_TOKEN: "test-token", GITHUB_REPO: "test-owner/test-repo" });
  a = addUser(t.sqlite, 2);
  b = addUser(t.sqlite, 3);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

type Member = { app: string; mcp: string };
const rest = (who: Member | null, method: string, path: string, body?: unknown, key?: string) =>
  t.send(method, `/api${path}`, { body, key, token: who ? who.app : APP_TOKEN });
const rpc = async (who: Member | null, method: string, params?: unknown) =>
  (await t.send("POST", "/mcp", { body: { jsonrpc: "2.0", id: 1, method, params }, token: who ? who.mcp : MCP_TOKEN })).body;
const tool = async (who: Member | null, name: string, args: Record<string, unknown> = {}) => {
  const body = await rpc(who, "tools/call", { name, arguments: args });
  return { isError: body.result?.isError === true, text: String(body.result?.content[0].text ?? body.error?.message) };
};
const switchOn = async (who: Member) => expect((await rest(who, "PUT", "/coach/enabled", { enabled: true })).status).toBe(200);
const saveTrigger = async (who: Member, url: string, token: string) =>
  expect((await rest(who, "PUT", "/coach/routine-setup", { url, token })).status).toBe(200);
const settle = () => new Promise((r) => setTimeout(r, 50));
const starts = (userId: number) => t.rows("SELECT routine, started_by, status FROM routine_starts WHERE user_id = ? ORDER BY id", userId);
const fired = () => t.outbound.map((o) => [o.url, (o.init?.headers as Record<string, string>)?.Authorization]);

describe("#186 the coach switch is per user", () => {
  it("#186 is off for a new user, and the connector refuses until that user switches it on", async () => {
    for (const who of [a, b]) {
      expect((await rest(who, "GET", "/coach/connector")).body).toMatchObject({ enabled: false, used: false, automatic: false });
      expect(await tool(who, "get_overview")).toEqual({ isError: true, text: "Claude coach is turned off in the app" });
      expect((await rpc(who, "prompts/get", { name: "daily_review" })).error.message).toBe("Claude coach is turned off in the app");
    }
    await switchOn(a);
    expect((await tool(a, "get_overview")).isError).toBe(false);
    expect((await tool(b, "get_overview")).isError).toBe(true);
    expect((await tool(b, "log_session", session)).isError).toBe(true);
    expect(t.count("sessions")).toBe(0);
    expect((await rest(b, "GET", "/coach/connector")).body).toMatchObject({ enabled: false, used: false });
  });

  it("#186 switching off again refuses only that user", async () => {
    await switchOn(a);
    await switchOn(b);
    expect((await rest(a, "PUT", "/coach/enabled", { enabled: false })).status).toBe(200);
    expect((await tool(a, "get_overview")).isError).toBe(true);
    expect((await tool(b, "get_overview")).isError).toBe(false);
  });

  it("#186 'connect Claude' status follows each user's own connector use, never showing a member the URL", async () => {
    await switchOn(a);
    await switchOn(b);
    await tool(a, "get_overview");
    expect((await rest(a, "GET", "/coach/connector")).body).toMatchObject({ used: true, triage: false, urlShown: false });
    expect((await rest(b, "GET", "/coach/connector")).body).toMatchObject({ used: false, triage: false });
    expect((await rest(null, "GET", "/coach/connector")).body).toMatchObject({ used: false, triage: true, urlShown: true });
    expect((await rest(b, "GET", "/coach/connector/url")).body.url).toBeNull();
  });
});

describe("#186 auto start and routine secrets are per user", () => {
  it("#186 only a user with the coach on is started, with their own trigger and token", async () => {
    await switchOn(a);
    await saveTrigger(a, URL_A, "token-of-a");
    await switchOn(b);
    await saveTrigger(b, URL_B, "token-of-b");
    expect((await rest(b, "PUT", "/coach/enabled", { enabled: false })).status).toBe(200);
    await rest(a, "POST", "/sessions", session);
    await rest(b, "POST", "/sessions", session);
    await settle();
    expect(fired()).toEqual([[URL_A, "Bearer token-of-a"]]);
    expect(starts(2)).toEqual([{ routine: "review", started_by: "session", status: "started" }]);
    expect(starts(3)).toEqual([]);
  });

  it("#186 a session logged over the connector starts that user's review only", async () => {
    await switchOn(a);
    await saveTrigger(a, URL_A, "token-of-a");
    await switchOn(b);
    await saveTrigger(b, URL_B, "token-of-b");
    expect((await tool(b, "log_session", session)).isError).toBe(false);
    await settle();
    expect(fired()).toEqual([[URL_B, "Bearer token-of-b"]]);
    expect(starts(2)).toEqual([]);
  });

  it("#186 one user's failing trigger does not stop another's", async () => {
    for (const [who, url, token] of [[a, URL_A, "token-of-a"], [b, URL_B, "token-of-b"]] as const) {
      await switchOn(who);
      await saveTrigger(who, url, token);
    }
    vi.stubGlobal("fetch", async (url: unknown) => {
      if (String(url) === URL_A) throw new TypeError("network down");
      return new Response("{}", { status: 200 });
    });
    expect((await rest(a, "POST", "/sessions", session)).status).toBe(200);
    await settle();
    expect((await rest(b, "POST", "/sessions", session)).status).toBe(200);
    await settle();
    expect(starts(2)).toEqual([{ routine: "review", started_by: "session", status: "failed" }]);
    expect(starts(3)).toEqual([{ routine: "review", started_by: "session", status: "started" }]);
    expect((await rest(b, "GET", "/coach/runs")).body.auto.missed).toBeNull();
  });

  it("#186 the Worker's own triggers start nothing for a member", async () => {
    t.env.COACH_REVIEW_FIRE_URL = URL_SECRET;
    t.env.COACH_REVIEW_FIRE_TOKEN = "owner-secret-token";
    await switchOn(a);
    await rest(a, "POST", "/sessions", session);
    await settle();
    expect(t.outbound).toEqual([]);
    expect((await rest(a, "POST", "/coach/routines/review/run")).status).toBe(400);
  });

  it(`#186 automatic reviews are capped at ${MAX_AUTO_REVIEWS_PER_DAY} a day for each user`, async () => {
    for (const [who, url, token] of [[a, URL_A, "token-of-a"], [b, URL_B, "token-of-b"]] as const) {
      await switchOn(who);
      await saveTrigger(who, url, token);
    }
    const seed = t.sqlite.prepare(
      "INSERT INTO routine_starts (routine, started_by, session_id, status, created_at, user_id) VALUES ('review', 'session', 0, 'started', ?, ?)",
    );
    const hoursAgo = (h: number) => nowStamp(new Date(Date.now() - h * 3_600_000));
    for (let i = 0; i < MAX_AUTO_REVIEWS_PER_DAY; i++) seed.run(hoursAgo(2), 2);
    // Older than a day, so they do not count.
    for (let i = 0; i < MAX_AUTO_REVIEWS_PER_DAY; i++) seed.run(hoursAgo(25), 3);
    await rest(a, "POST", "/sessions", session);
    await rest(b, "POST", "/sessions", session);
    await settle();
    expect(fired()).toEqual([[URL_B, "Bearer token-of-b"]]);
    // Run now is a deliberate tap and stays available.
    expect((await rest(a, "POST", "/coach/routines/review/run")).status).toBe(200);
  });
});

describe("#186 the weekly question is per user", () => {
  const weekly = (userId: number) => t.rows("SELECT topic FROM coach_questions WHERE user_id = ? AND topic IS NOT NULL", userId);

  it("#186 opening Today creates it only for a user whose coach is on and connected", async () => {
    await switchOn(a);
    await switchOn(b);
    await tool(a, "get_overview");
    await tool(b, "get_overview");
    await rest(b, "PUT", "/coach/enabled", { enabled: false });
    for (const who of [a, b, null]) expect((await rest(who, "GET", `/today?date=${MONDAY}`)).status).toBe(200);
    expect(weekly(2)).toEqual([{ topic: `week_days:${MONDAY}` }]);
    expect(weekly(3)).toEqual([]);
    expect(weekly(1)).toEqual([]);
  });

  it("#186 one user's review creates it for that user only", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse(`${MONDAY}T12:00:00Z`));
    try {
      await switchOn(a);
      await switchOn(b);
      expect((await tool(a, "start_daily_review")).isError).toBe(false);
      expect(weekly(2)).toEqual([{ topic: `week_days:${MONDAY}` }]);
      expect(weekly(3)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("#186 a member's feedback waits for the owner", () => {
  const TEXT = "made-up-member-idea";

  it("#186 before approval it is in nothing Claude reads, and nothing is sent to GitHub with it", async () => {
    await switchOn(a);
    expect((await rest(null, "PUT", "/coach/enabled", { enabled: true })).status).toBe(200);
    expect((await rest(a, "POST", "/feedback", { text: TEXT })).status).toBe(200);
    const reads = async () =>
      [
        (await tool(null, "start_daily_review")).text,
        (await tool(null, "get_overview")).text,
        (await tool(null, "get_schema")).text,
        (await tool(null, "query", { sql: "SELECT * FROM app_feedback" })).text,
        (await tool(a, "start_daily_review")).text,
      ].join("\n");
    expect(await reads()).not.toContain(TEXT);
    expect((await rest(null, "GET", "/feedback")).status).toBe(200); // the owner reads it in the app to approve it
    expect(JSON.stringify(t.outbound)).not.toContain(TEXT);

    const [{ id }] = t.rows("SELECT id FROM app_feedback") as { id: number }[];
    expect((await rest(null, "POST", `/feedback/${id}/review`, { decision: "approve", text: TEXT })).status).toBe(200);
    expect((await tool(null, "start_daily_review")).text).toContain(TEXT);
  });
});

describe("#186 the build and copy shown in the app", () => {
  it("#186 gives every user the deployed commit's time, with no instance id on the shared deployment", async () => {
    t.env.DEPLOYED_COMMIT_EPOCH = "1930000000";
    for (const who of [a, b, null]) {
      expect((await rest(who, "GET", "/about")).body).toEqual({ deployed_epoch: 1930000000, instance: null });
    }
  });

  it("#186 gives an added instance its id, and nothing when the build has no commit time", async () => {
    t.env.INSTANCE_ID = "u2";
    expect((await rest(null, "GET", "/about")).body).toEqual({ deployed_epoch: null, instance: "u2" });
  });
});
