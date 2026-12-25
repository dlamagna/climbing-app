// Token checks on every REST route, through the real worker (worker/index.ts) on an in-memory SQLite.
// A missing, wrong, empty or example-placeholder token is refused with 401 and nothing is read or written.
// Made-up data only.
import { beforeAll, describe, expect, it } from "vitest";
import app from "./index";
import { APP_TOKEN, MCP_TOKEN, polyfillTimingSafeEqual, testApp } from "./testkit";

beforeAll(polyfillTimingSafeEqual);

type Route = [method: string, path: string, body?: unknown];

// Every route registered under /api. The last test fails when a route is added without a line here.
const ROUTES: Route[] = [
  ["GET", "/today?date=2031-03-10"],
  ["GET", "/history?from=2031-03-01&to=2031-03-10"],
  ["GET", "/load?date=2031-03-10"],
  ["GET", "/weights?from=2031-03-01&to=2031-03-10"],
  ["GET", "/checkins/2031-03-10"],
  ["PUT", "/checkins/2031-03-10", { drinks: 1 }],
  ["DELETE", "/checkins/2031-03-10"],
  ["POST", "/sessions", { date: "2031-03-10", type: "boulder", duration_min: 60, rpe: 6 }],
  ["GET", "/sessions/1"],
  ["PUT", "/sessions/1", { date: "2031-03-10", type: "boulder", duration_min: 60, rpe: 6 }],
  ["DELETE", "/sessions/1"],
  ["GET", "/gyms"],
  ["GET", "/locations"],
  ["POST", "/hangs", { date: "2031-03-10", preset: "Max hangs", on_s: 10, off_s: 3, reps: 5, sets: 2, set_rest_s: 120, completed_reps: 10 }],
  ["PATCH", "/hangs/by-key/k1/session", { rpe: 5 }],
  ["DELETE", "/hangs/by-key/k1/session"],
  ["POST", "/hangs/by-key/k1/done"],
  ["PUT", "/hangs/by-key/k1/warmup", { warmup: true }],
  ["POST", "/sessions/1/warmup"],
  ["DELETE", "/hangs/1"],
  ["GET", "/presets"],
  ["POST", "/presets", { name: "Test preset" }],
  ["PUT", "/presets/1", { name: "Renamed" }],
  ["DELETE", "/presets/1"],
  ["GET", "/session-notes"],
  ["GET", "/injuries"],
  ["POST", "/injuries", { body_part: "finger", started_on: "2031-03-01" }],
  ["POST", "/injuries/1/updates", { date: "2031-03-10", pain: 2 }],
  ["PUT", "/injuries/1", { body_part: "elbow", started_on: "2031-03-01" }],
  ["DELETE", "/injuries/1"],
  ["DELETE", "/injuries/1/updates/2031-03-10"],
  ["POST", "/injuries/1/resolve", { date: "2031-03-10" }],
  ["POST", "/injuries/1/reopen", {}],
  ["GET", "/plan?from=2031-03-10&today=2031-03-10"],
  ["PUT", "/plan/1/status", { status: null }],
  ["POST", "/plan", { date: "2031-03-11", title: "Easy day" }],
  ["DELETE", "/plan/1"],
  ["PUT", "/coach/questions/1", { skip: true }],
  ["GET", "/coach/notes"],
  ["POST", "/coach/notes", { text: "A note" }],
  ["GET", "/coach/runs"],
  ["GET", "/coach/connector"],
  ["PUT", "/coach/enabled", { enabled: true }],
  ["GET", "/coach/connector/url"],
  ["GET", "/coach/routines"],
  ["POST", "/coach/routines/review/run"],
  ["GET", "/coach/routine-setup"],
  ["PUT", "/coach/routine-setup", { url: "https://api.anthropic.com/v1/claude_code/routines/trig_abc123/fire", token: "tok" }],
  ["DELETE", "/coach/routine-setup"],
  ["POST", "/coach/routine-setup/test"],
  ["PUT", "/coach/climbing-days", { days: [] }],
  ["GET", "/feedback"],
  ["POST", "/feedback", { text: "An idea" }],
  ["PUT", "/feedback/1", { text: "A better idea" }],
  ["DELETE", "/feedback/1"],
  ["GET", "/feedback/waiting"],
  ["POST", "/feedback/1/review", { decision: "reject" }],
  ["GET", "/benchmarks"],
  ["POST", "/benchmarks", { date: "2031-03-10", name: "Test", value: 1 }],
  ["DELETE", "/benchmarks/1"],
  ["GET", "/setup"],
  ["GET", "/about"],
  ["GET", "/profile"],
  ["PUT", "/profile", { name: "Test climber" }],
  ["GET", "/export"],
];

const TOKENS: [string, string | null][] = [
  ["no token", null],
  ["an empty token", ""],
  ["a wrong token", "x".repeat(32)],
  ["a token of the right start but wrong length", APP_TOKEN.slice(1)],
  ["the MCP token", MCP_TOKEN],
];

const tables = (t: ReturnType<typeof testApp>) =>
  (t.rows("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name") as { name: string }[]).map(
    (r) => [r.name, t.count(r.name)],
  );

describe("REST API token checks", () => {
  for (const [what, token] of TOKENS) {
    it(`refuses every route with ${what}, and changes nothing`, async () => {
      const t = testApp();
      const before = tables(t);
      for (const [method, path, body] of ROUTES) {
        const r = await t.send(method, `/api${path}`, { body, token });
        expect([method, path, r.status, r.body], `${method} ${path}`).toEqual([method, path, 401, { error: "Unauthorized" }]);
      }
      expect(tables(t)).toEqual(before);
    });
  }

  it("accepts the right token as a Bearer header, any case of the scheme", async () => {
    const t = testApp();
    expect((await t.send("GET", "/api/setup")).status).toBe(200);
    const lower = await t.send("GET", "/api/setup", { token: null, headers: { Authorization: `bearer ${APP_TOKEN}` } });
    expect(lower.status).toBe(200);
  });

  it("refuses everything when the token is not set, or still the example placeholder", async () => {
    for (const configured of [undefined, "replace-me-with-a-long-random-token"]) {
      const t = testApp({ APP_TOKEN: configured });
      for (const given of [configured ?? "anything", "replace-me", ""]) {
        const r = await t.send("GET", "/api/profile", { token: given || null });
        expect(r.status).toBe(401);
      }
    }
  });

  it("does not let the REST token open the MCP endpoints, nor the MCP token the REST ones", async () => {
    const t = testApp();
    expect((await t.send("POST", "/mcp", { body: {}, token: APP_TOKEN })).status).toBe(401);
    expect((await t.send("POST", `/mcp/${APP_TOKEN}`, { body: {}, token: null })).status).toBe(401);
    expect((await t.send("POST", "/mcp", { body: {}, token: null })).status).toBe(401);
    expect((await t.send("POST", "/mcp/wrong", { body: {}, token: MCP_TOKEN })).status).toBe(401);
    expect((await t.send("GET", "/api/profile", { token: MCP_TOKEN })).status).toBe(401);
  });

  it("covers every route the worker registers under /api", () => {
    const norm = (m: string, p: string) => `${m} ${p.replace(/:[A-Za-z]+/g, "*").replace(/\/(\d{4}-\d{2}-\d{2}|\d+|k1|review)(?=\/|$)/g, "/*")}`;
    const have = new Set(ROUTES.map(([m, p]) => norm(m, `/api${p.split("?")[0]}`)));
    const registered = app.routes.filter((r) => r.path.startsWith("/api/") && r.method !== "ALL").map((r) => norm(r.method, r.path));
    expect(registered.length).toBeGreaterThan(50);
    expect(registered.filter((r) => !have.has(r))).toEqual([]);
  });
});
