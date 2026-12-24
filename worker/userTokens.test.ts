// Per-user app and connector tokens (#185) and what a member may not do (#210). Real tokens through the real
// worker: nothing here replaces the lookup. Made-up data only.
import { createHash } from "node:crypto";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { resetCooldowns } from "./routines";
import { APP_TOKEN, MCP_TOKEN, addUser, polyfillTimingSafeEqual, testApp, type TestApp } from "./testkit";

beforeAll(polyfillTimingSafeEqual);

const D = "2031-03-10";
const MARK = "alpha"; // in the owner's text
const FIRE = "https://api.anthropic.com/v1/claude_code/routines";
const SECRETS = {
  COACH_REVIEW_FIRE_URL: `${FIRE}/trig_madeupreview/fire`,
  COACH_REVIEW_FIRE_TOKEN: "made-up-review-fire-token",
  ISSUE_WORKER_FIRE_URL: `${FIRE}/trig_madeupworker/fire`,
  ISSUE_WORKER_FIRE_TOKEN: "made-up-worker-fire-token",
};
const GITHUB = { GITHUB_TOKEN: "made-up-github-token", GITHUB_REPO: "test-owner/test-repo" };
const OWNER_ONLY = ["get_schema", "list_issues", "query", "report_issue", "resolve_feedback"];

type User = ReturnType<typeof addUser>;
const OWNER = { id: 1, app: APP_TOKEN, mcp: MCP_TOKEN };

let t: TestApp;
let b: User;

function setup(extra: Record<string, unknown> = {}) {
  resetCooldowns();
  t = testApp(extra);
  b = addUser(t.sqlite, 2);
  t.sqlite.exec("INSERT INTO profile (key, value, user_id) VALUES ('coach_enabled', 'on', 1), ('coach_enabled', 'on', 2)");
}
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse(`${D}T12:00:00Z`));
  setup();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const api = (who: User, method: string, path: string, body?: unknown) => t.send(method, `/api${path}`, { body, token: who.app });
const message = (method: string, params?: unknown) => ({ jsonrpc: "2.0", id: 1, method, params });
const rpc = async (who: User, method: string, params?: unknown) => (await t.send("POST", "/mcp", { body: message(method, params), token: who.mcp })).body;
async function call(who: User, name: string, args: Record<string, unknown> = {}) {
  const body = await rpc(who, "tools/call", { name, arguments: args });
  return {
    unknown: body.error?.code === -32602,
    isError: body.result?.isError === true,
    text: (body.result?.content[0].text ?? body.error?.message) as string,
  };
}
const session = (notes: string) => ({ date: D, type: "boulder", duration_min: 60, rpe: 6, notes });
const deactivate = (id: number) => t.sqlite.prepare("UPDATE users SET active = 0 WHERE id = ?").run(id);
const notesSeenBy = async (who: User) => (await api(who, "GET", `/history?from=${D}&to=${D}`)).body.sessions.map((s: any) => s.notes);

async function statuses(token: string | null) {
  const rest = await t.send("GET", "/api/profile", { token });
  const header = await t.send("POST", "/mcp", { body: message("ping"), token });
  const path = token ? await t.send("POST", `/mcp/${token}`, { body: message("ping"), token: null }) : header;
  return { rest: rest.status, header: header.status, path: path.status, bodies: [rest.body, header.body, path.body] };
}

describe("#185 a token identifies its user", () => {
  it("#185 two users see only their own data over the app", async () => {
    await api(OWNER, "POST", "/sessions", session(`${MARK} notes`));
    await api(b, "POST", "/sessions", session("bravo notes"));
    expect(await notesSeenBy(OWNER)).toEqual([`${MARK} notes`]);
    expect(await notesSeenBy(b)).toEqual(["bravo notes"]);
    expect(t.rows("SELECT user_id, notes FROM sessions ORDER BY id")).toEqual([
      { user_id: 1, notes: `${MARK} notes` },
      { user_id: 2, notes: "bravo notes" },
    ]);
  });

  it("#185 two users see only their own data over the connector, token in the header or the URL", async () => {
    await call(OWNER, "log_session", session(`${MARK} notes`));
    await call(b, "log_session", session("bravo notes"));
    const report = await t.send("POST", `/mcp/${b.mcp}`, { body: message("tools/call", { name: "get_report", arguments: { report: "sessions" } }), token: null });
    expect(report.body.result.content[0].text).toContain("bravo notes");
    expect(report.body.result.content[0].text).not.toContain(MARK);
    expect((await call(OWNER, "get_overview")).text).not.toContain("bravo");
    expect((await call(b, "get_overview")).text).not.toContain(MARK);
  });

  it("#185 the APP_TOKEN and MCP_TOKEN secrets keep working as user 1", async () => {
    expect((await api(OWNER, "POST", "/sessions", session("x"))).status).toBe(200);
    await call(OWNER, "add_coach_note", { text: "made-up note" });
    expect(t.rows("SELECT user_id FROM sessions")).toEqual([{ user_id: 1 }]);
    expect(t.rows("SELECT user_id FROM coach_notes")).toEqual([{ user_id: 1 }]);
  });

  it("#185 once the secrets are removed, the owner's stored token hashes work on their own", async () => {
    const sha = (s: string) => createHash("sha256").update(s).digest("hex");
    t.sqlite.prepare("UPDATE users SET token_hash = ?, mcp_token_hash = ? WHERE id = 1").run(sha("new-made-up-app"), sha("new-made-up-mcp"));
    delete t.env.APP_TOKEN;
    delete t.env.MCP_TOKEN;
    expect(await statuses(APP_TOKEN)).toMatchObject({ rest: 401 });
    expect(await statuses(MCP_TOKEN)).toMatchObject({ header: 401, path: 401 });
    expect(await statuses("new-made-up-app")).toMatchObject({ rest: 200, header: 401, path: 401 });
    expect(await statuses("new-made-up-mcp")).toMatchObject({ rest: 401, header: 200, path: 200 });
  });

  it.each([
    ["missing", null],
    ["unknown", "made-up-token-nobody-has"],
    ["the stored hash itself", createHash("sha256").update("made-up-app-token-of-user-2").digest("hex")],
  ])("#185 a %s token is refused everywhere", async (_, token) => {
    expect(await statuses(token)).toMatchObject({ rest: 401, header: 401, path: 401 });
  });

  it("#185 an app token is refused on the connector and a connector token on the app", async () => {
    for (const who of [OWNER, b]) {
      expect(await statuses(who.app), "app token").toMatchObject({ rest: 200, header: 401, path: 401 });
      expect(await statuses(who.mcp), "connector token").toMatchObject({ rest: 401, header: 200, path: 200 });
    }
  });

  it("#185 a deactivated user's tokens stop working at once, with the same answer as an unknown token", async () => {
    expect(await statuses(b.app)).toMatchObject({ rest: 200 });
    deactivate(b.id);
    const unknown = await statuses("made-up-token-nobody-has");
    for (const token of [b.app, b.mcp]) expect(await statuses(token)).toEqual(unknown);
    expect((await api(b, "POST", "/sessions", session("x"))).status).toBe(401);
    expect(t.count("sessions")).toBe(0);
  });

  it("#185 deactivating user 1 also refuses the Worker secrets", async () => {
    deactivate(1);
    expect(await statuses(APP_TOKEN)).toMatchObject({ rest: 401 });
    expect(await statuses(MCP_TOKEN)).toMatchObject({ header: 401, path: 401 });
  });

  it("#185 a token hash stored for two users identifies neither", async () => {
    addUser(t.sqlite, 3);
    t.sqlite.exec("UPDATE users SET token_hash = (SELECT token_hash FROM users WHERE id = 2) WHERE id = 3");
    expect(await statuses(b.app)).toMatchObject({ rest: 401 });
  });

  it("#185 an export holds no token or hash", async () => {
    const file = JSON.stringify((await api(b, "GET", "/export")).body);
    const sha = (s: string) => createHash("sha256").update(s).digest("hex");
    for (const secret of [b.app, b.mcp, sha(b.app), sha(b.mcp)]) expect(file).not.toContain(secret);
  });
});

describe("#185 the connector URL", () => {
  it("#185 the owner still gets it", async () => {
    expect((await api(OWNER, "GET", "/coach/connector/url")).body.url).toContain(`/mcp/${MCP_TOKEN}`);
  });

  it("#185 a member never gets the deployment's MCP_TOKEN", async () => {
    const r = await api(b, "GET", "/coach/connector/url");
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ url: null, problem: expect.stringContaining("owner") });
    expect(JSON.stringify(r.body)).not.toContain(MCP_TOKEN);
  });
});

describe("#185 Worker-secret routine triggers belong to the owner", () => {
  beforeEach(() => setup(SECRETS));

  it("#185 a member can neither see nor fire them", async () => {
    expect((await api(b, "GET", "/coach/routines")).body).toEqual({ review: false, worker: false });
    expect((await api(b, "GET", "/coach/connector")).body).toMatchObject({ automatic: false, triage: false });
    expect((await api(b, "GET", "/coach/routine-setup")).body).toEqual({ source: null, triage: false });
    expect((await api(b, "POST", "/coach/routines/review/run")).status).toBe(400);
    expect((await api(b, "POST", "/coach/routines/worker/run")).status).toBe(400);
    expect((await api(b, "POST", "/coach/routine-setup/test")).status).toBe(400);
    expect(t.outbound).toEqual([]);
  });

  it("#185 a member's logged session starts nothing, over the app or the connector", async () => {
    await api(b, "POST", "/sessions", session("x"));
    await call(b, "log_session", session("y"));
    expect(t.outbound).toEqual([]);
    expect(t.count("routine_starts")).toBe(0);
  });

  it("#185 the owner still has both", async () => {
    expect((await api(OWNER, "GET", "/coach/routines")).body).toEqual({ review: true, worker: true });
    expect((await api(OWNER, "POST", "/coach/routines/worker/run")).status).toBe(200);
    expect(t.outbound.map((o) => o.url)).toEqual([SECRETS.ISSUE_WORKER_FIRE_URL]);
  });
});

describe("#210 issue tools and triage are the owner's", () => {
  beforeEach(() => setup(GITHUB));
  const listed = async (who: User) => ((await rpc(who, "tools/list")).result.tools as { name: string }[]).map((x) => x.name);

  it("#210 the tool list and instructions differ by role", async () => {
    expect(await listed(OWNER)).toEqual(expect.arrayContaining(OWNER_ONLY));
    const theirs = await listed(b);
    for (const name of OWNER_ONLY) expect(theirs).not.toContain(name);
    const instructions = async (who: User) => (await rpc(who, "initialize")).result.instructions as string;
    expect(await instructions(OWNER)).toContain("report_issue");
    expect(await instructions(b)).not.toContain("report_issue");
  });

  it("#210 a member's call to an owner tool is unknown and reaches nothing", async () => {
    for (const name of OWNER_ONLY) {
      expect((await call(b, name, { title: "x", body: "y", sql: "SELECT 1", id: 1, outcome: "declined" })).unknown, name).toBe(true);
    }
    expect(t.outbound).toEqual([]);
  });
});

describe("#210 a member's feedback waits for the owner", () => {
  beforeEach(() => setup(GITHUB));
  const list = async (who: User) => (await api(who, "GET", "/feedback")).body as any[];
  const review = async (who: User) => JSON.parse((await call(who, "start_daily_review")).text).changes.new_feedback as { text: string }[];
  const add = async (who: User, text: string) => (await api(who, "POST", "/feedback", { text })).body.id as number;

  it("#210 they add, edit and see their own, and nobody else's", async () => {
    await add(OWNER, `${MARK} idea`);
    const c = addUser(t.sqlite, 3);
    await add(c, "charlie idea");
    const id = await add(b, "bravo idea");
    expect((await api(b, "PUT", `/feedback/${id}`, { text: "bravo idea, edited" })).status).toBe(200);
    expect(await list(b)).toEqual([
      expect.objectContaining({ id, text: "bravo idea, edited", status: "waiting_approval", own: true, can_edit: true, can_delete: true, can_review: false }),
    ]);
    expect((await api(b, "GET", "/feedback/waiting")).body).toEqual({ count: 0 });
  });

  it("#210 they cannot touch another person's item or approve anything", async () => {
    const owners = await add(OWNER, `${MARK} idea`);
    const c = addUser(t.sqlite, 3);
    const theirs = await add(c, "charlie idea");
    const mine = await add(b, "bravo idea");
    const before = t.rows("SELECT * FROM app_feedback ORDER BY id");
    for (const id of [owners, theirs]) {
      expect((await api(b, "PUT", `/feedback/${id}`, { text: "taken over" })).status).toBe(404);
      expect((await api(b, "DELETE", `/feedback/${id}`)).status).toBe(404);
    }
    for (const id of [theirs, mine]) {
      expect((await api(b, "POST", `/feedback/${id}/review`, { decision: "approve", text: "bravo idea" })).status).toBe(403);
    }
    expect(t.rows("SELECT * FROM app_feedback ORDER BY id")).toEqual(before);
  });

  it("#210 it reaches the review only after the owner approves it, and nothing goes to GitHub for the sender", async () => {
    const id = await add(b, "bravo idea");
    expect(await review(OWNER)).toEqual([]);
    expect((await call(OWNER, "query", { sql: "SELECT text FROM app_feedback" })).isError).toBe(true);
    expect((await api(OWNER, "GET", "/feedback/waiting")).body).toEqual({ count: 1 });
    expect(await list(OWNER)).toEqual([expect.objectContaining({ id, own: false, can_review: true, source_name: "Member 2" })]);
    expect(t.outbound).toEqual([]);

    expect((await api(OWNER, "POST", `/feedback/${id}/review`, { decision: "approve", text: "bravo idea" })).status).toBe(200);
    expect(await review(OWNER)).toEqual([expect.objectContaining({ text: "bravo idea" })]);
    expect((await api(b, "PUT", `/feedback/${id}`, { text: "changed after approval" })).status).toBe(400);
    expect((await api(b, "DELETE", `/feedback/${id}`)).status).toBe(400);
    expect(await list(b)).toEqual([expect.objectContaining({ status: "approved", can_edit: false, can_delete: false })]);
  });

  it("#210 the member's own review never carries feedback", async () => {
    await add(b, "bravo idea");
    expect(await review(b)).toEqual([]);
  });

  it("#210 a replayed send is stored once, and two members' keys do not collide", async () => {
    const c = addUser(t.sqlite, 3);
    const send = (who: User) => t.send("POST", "/api/feedback", { body: { text: "made-up idea" }, token: who.app, key: "same-key" });
    const first = (await send(b)).body.id;
    expect((await send(b)).body.id).toBe(first);
    expect((await send(c)).body.id).not.toBe(first);
    expect(t.count("app_feedback")).toBe(2);
  });
});
