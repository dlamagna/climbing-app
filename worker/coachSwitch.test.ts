// The "Claude coach" switch: its default, both states, and what the server refuses while it is off. The real
// worker on an in-memory SQLite, with Claude's fire endpoint stubbed. Made-up data only.
import { timingSafeEqual } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { seed } from "../demo/seed";
import { COACH_OFF_MESSAGE, coachEnabled } from "./coachSwitch";
import app from "./index";
import { resetCooldowns } from "./routines";

beforeAll(() => {
  const subtle = crypto.subtle as SubtleCrypto & { timingSafeEqual?: (a: ArrayBufferView, b: ArrayBufferView) => boolean };
  if (!subtle.timingSafeEqual) subtle.timingSafeEqual = (a, b) => timingSafeEqual(a, b);
});

function d1(db: DatabaseSync): D1Database {
  const stmt = (sql: string, params: SQLInputValue[] = []) => ({
    sql,
    bind: (...p: SQLInputValue[]) => stmt(sql, p),
    first: async (column?: string) => {
      const row = (db.prepare(sql).get(...params) as Record<string, unknown> | undefined) ?? null;
      return column && row ? row[column] : row;
    },
    all: async () => ({ results: db.prepare(sql).all(...params) }),
    run: async () => ({ meta: { changes: Number(db.prepare(sql).run(...params).changes) } }),
  });
  return {
    prepare: (sql: string) => stmt(sql),
    batch: async (stmts: ReturnType<typeof stmt>[]) => {
      const out = [];
      for (const s of stmts) out.push(/^\s*(select|pragma)|returning/i.test(s.sql) ? await s.all() : await s.run());
      return out;
    },
  } as unknown as D1Database;
}

// Low-entropy on purpose, so the secret scanner in CI does not flag a test value.
const APP = "a".repeat(32);
const MCP = "m".repeat(32);
const ORIGIN = "https://climb.example";
const MIGRATIONS = join(import.meta.dirname, "..", "migrations");
const MONDAY = "2026-01-05";

let sqlite: DatabaseSync;
let env: Record<string, unknown>;
let fired: string[];
let background: Promise<unknown>[];
const ctx = { waitUntil: (p: Promise<unknown>) => void background.push(p), passThroughOnException: () => undefined, props: {} } as unknown as ExecutionContext;

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  for (const f of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) sqlite.exec(readFileSync(join(MIGRATIONS, f), "utf8"));
  env = {
    DB: d1(sqlite),
    APP_TOKEN: APP,
    MCP_TOKEN: MCP,
    COACH_REVIEW_FIRE_URL: "https://api.anthropic.com/v1/claude_code/routines/trig_review1/fire",
    COACH_REVIEW_FIRE_TOKEN: "t".repeat(8),
  };
  fired = [];
  background = [];
  resetCooldowns();
  vi.stubGlobal("fetch", async (url: string) => {
    fired.push(url);
    return new Response("{}");
  });
});
afterEach(() => vi.unstubAllGlobals());

async function request(method: string, path: string, body?: unknown, token = APP) {
  const res = await app.fetch(
    new Request(ORIGIN + path, { method, headers: { Authorization: `Bearer ${token}` }, body: body === undefined ? undefined : JSON.stringify(body) }),
    env as never,
    ctx,
  );
  await Promise.all(background);
  return { status: res.status, body: (await res.json()) as any };
}
const get = async (path: string) => (await request("GET", path)).body;
const flip = (enabled: unknown) => request("PUT", "/api/coach/enabled", { enabled });
const logSession = () => request("POST", "/api/sessions", { date: MONDAY, type: "boulder", duration_min: 60, rpe: 6 });
const useConnector = () => sqlite.exec("INSERT INTO connector_use (id) VALUES (1)");
const count = (table: string) => (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;

const rpc = async (method: string, params: unknown = {}) =>
  (await request("POST", `/mcp/${MCP}`, { jsonrpc: "2.0", id: 1, method, params }, "")).body as { result?: any; error?: { message: string } };
const call = (name: string, args: unknown = {}) => rpc("tools/call", { name, arguments: args });

describe("coach switch default", () => {
  it("is off on a new copy, and its setup stays untouched", async () => {
    expect((await get("/api/coach/connector")).enabled).toBe(false);
    await get(`/api/today?date=${MONDAY}`);
    expect(count("coach_questions")).toBe(0);
    expect(await get("/api/setup")).toEqual({ fresh: true });
  });

  it.each([
    ["a connector call", "INSERT INTO connector_use (id) VALUES (1)"],
    ["a review run", "INSERT INTO coach_runs (outcome, seen_through) VALUES ('no_change', '2026-01-01T00:00:00Z')"],
    ["a coach note", "INSERT INTO coach_notes (date, text) VALUES ('2026-01-01', 'Rest')"],
  ])("is on for a copy that already uses Claude: %s", async (_name, sql) => {
    sqlite.exec(sql);
    expect((await get("/api/coach/connector")).enabled).toBe(true);
  });

  it("an explicit choice wins either way, and is saved for every device", async () => {
    expect((await flip(true)).body.enabled).toBe(true);
    expect((await get("/api/coach/connector")).enabled).toBe(true);
    useConnector();
    await flip(false);
    expect((await get("/api/coach/connector")).enabled).toBe(false);
    expect(await get("/api/setup")).toEqual({ fresh: true }); // the choice alone isn't logged data
  });

  const migration = () => sqlite.exec(readFileSync(join(MIGRATIONS, "0019_coach_switch.sql"), "utf8"));
  const saved = () => sqlite.prepare("SELECT value FROM profile WHERE key = 'coach_enabled'").get();

  it("upgrade: a new database gets no choice and stays off", async () => {
    migration();
    sqlite.exec("INSERT INTO profile (key, value) VALUES ('timezone', 'Etc/UTC')"); // set by the app itself
    migration();
    expect(saved()).toBeUndefined();
    expect(await coachEnabled(env.DB as D1Database)).toBe(false);
  });

  it.each([
    ["a plan written over the connector", "INSERT INTO plan (date, title, source) VALUES ('2026-01-01', 'Easy', 'coach')"],
    ["filed feedback", "INSERT INTO app_feedback (text, status) VALUES ('Louder beeps', 'filed')"],
    ["a logged session", "INSERT INTO sessions (date, type, duration_min, rpe) VALUES ('2026-01-01', 'boulder', 60, 5)"],
    ["a check-in", "INSERT INTO checkins (date) VALUES ('2026-01-01')"],
  ])("upgrade: a copy with only %s comes out on", async (_name, sql) => {
    sqlite.exec(sql);
    migration();
    expect(saved()).toEqual({ value: "on" });
    expect(await coachEnabled(env.DB as D1Database)).toBe(true);
  });

  it("upgrade: a choice already saved is kept", async () => {
    await flip(false);
    await logSession();
    migration();
    expect(await coachEnabled(env.DB as D1Database)).toBe(false);
  });

  it("is on in the public demo's sample data", async () => {
    await seed(env.DB as never);
    expect(await coachEnabled(env.DB as D1Database)).toBe(true);
  });
});

describe("coach switch can only be changed by the app", () => {
  it("needs the app token and a boolean", async () => {
    expect((await request("PUT", "/api/coach/enabled", { enabled: true }, MCP)).status).toBe(401);
    for (const bad of ["on", 1, null, undefined]) expect((await flip(bad)).status).toBe(400);
    expect(await coachEnabled(env.DB as D1Database)).toBe(false);
  });

  it("MCP update_profile can't set or remove it", async () => {
    await flip(true);
    for (const value of ["off", null]) {
      const out = JSON.parse((await call("update_profile", { values: { coach_enabled: value, goal: "Climb" } })).result.content[0].text);
      expect(out.warnings.join()).toContain("coach_enabled");
      expect(out.profile).toEqual({ goal: "Climb" });
      expect(await coachEnabled(env.DB as D1Database)).toBe(true);
    }
  });

  it("the query tool can't write it", async () => {
    await flip(true);
    const out = await call("query", { sql: "WITH x AS (SELECT 1) UPDATE profile SET value = 'off'" });
    expect(out.result.isError).toBe(true);
    expect(await coachEnabled(env.DB as D1Database)).toBe(true);
  });

  it("is not a profile fact: a profile save ignores it and no review is asked for it", async () => {
    await flip(true);
    await request("PUT", "/api/profile", { coach_enabled: "off" });
    expect(await get("/api/profile")).toEqual({});
    expect(await coachEnabled(env.DB as D1Database)).toBe(true);
    const review = JSON.parse((await call("start_daily_review")).result.content[0].text);
    expect(review.changes.profile_keys).toEqual([]);
  });
});

describe("coach switch off: the server refuses", () => {
  beforeEach(async () => {
    useConnector();
    await flip(false);
    sqlite.exec("DELETE FROM connector_use");
  });

  it("every MCP tool, with a plain message, without counting it as connector use", async () => {
    const tools = (await rpc("tools/list")).result.tools as { name: string }[];
    expect(tools.length).toBeGreaterThan(10);
    for (const { name } of tools) {
      expect((await call(name)).result, name).toEqual({ content: [{ type: "text", text: COACH_OFF_MESSAGE }], isError: true });
    }
    expect(count("connector_use")).toBe(0);
    expect(count("coach_questions")).toBe(0);
  });

  it("MCP prompts", async () => {
    for (const name of ["daily_review", "morning_log", "training_log"]) {
      expect((await rpc("prompts/get", { name })).error?.message).toBe(COACH_OFF_MESSAGE);
    }
  });

  it("MCP still checks the token first", async () => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_overview" } });
    const res = await app.fetch(new Request(`${ORIGIN}/mcp/wrong`, { method: "POST", body }), env as never, ctx);
    expect(res.status).toBe(401);
    expect(await res.text()).toBe("Unauthorized");
  });

  it("starting a routine: after a logged session, and Run now", async () => {
    expect((await logSession()).status).toBe(200);
    const run = await request("POST", "/api/coach/routines/review/run");
    expect(run).toEqual({ status: 400, body: { error: COACH_OFF_MESSAGE } });
    expect(await get("/api/coach/routines")).toEqual({ review: false, worker: false });
    expect((await get("/api/coach/runs")).auto).toMatchObject({ enabled: false, missed: null, running: [] });
    expect(fired).toEqual([]);
    expect(count("routine_starts")).toBe(0);
  });

  it("creating coach questions: the weekly one and Plan my climbing days", async () => {
    useConnector();
    await get(`/api/today?date=${MONDAY}`);
    expect((await request("PUT", "/api/coach/climbing-days", { days: [], note: "rest" })).status).toBe(400);
    expect(count("coach_questions")).toBe(0);
  });

  it("but logging and a plan added by hand keep working", async () => {
    expect((await logSession()).status).toBe(200);
    expect((await request("POST", "/api/plan", { date: MONDAY, title: "Easy climbing" })).status).toBe(200);
    expect(await get(`/api/plan?from=${MONDAY}`)).toHaveLength(1);
  });
});

describe("coach switch on: as before", () => {
  beforeEach(async () => {
    await flip(true);
  });

  it("a new copy gets the setup steps, then tools work and count as use", async () => {
    expect(await get("/api/coach/connector")).toMatchObject({ enabled: true, used: false });
    expect((await call("get_overview")).result.isError).toBeUndefined();
    expect(count("connector_use")).toBe(1);
    await get(`/api/today?date=${MONDAY}`);
    expect(count("coach_questions")).toBe(1);
  });

  it("a logged session starts the review", async () => {
    await logSession();
    expect(fired).toHaveLength(1);
  });

  it("switching on starts no review for a session logged while off", async () => {
    await flip(false);
    await logSession();
    await flip(true);
    await flip(true);
    await request("POST", "/api/plan", { date: MONDAY, title: "Easy climbing" }); // any later write
    expect(fired).toEqual([]);
    await logSession(); // the next one does
    expect(fired).toHaveLength(1);
  });
});
