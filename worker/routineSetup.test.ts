// Automatic coach reviews set up in the app (#149), through the real worker on an in-memory SQLite: the API, and
// that the saved token reaches no export, status or query result. Made-up data only.
import { timingSafeEqual } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";
import app from "./index";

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

let sqlite: DatabaseSync;
let env: Record<string, unknown>;

beforeEach(() => {
  sqlite = new DatabaseSync(":memory:");
  for (const f of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) sqlite.exec(readFileSync(join(MIGRATIONS, f), "utf8"));
  env = { DB: d1(sqlite), APP_TOKEN: APP, MCP_TOKEN: MCP };
  sqlite.exec("INSERT INTO profile (key, value) VALUES ('coach_enabled', 'on')"); // the switch: coachSwitch.test.ts
});

const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} } as unknown as ExecutionContext;
const get = async (path: string, token: string | null = APP) =>
  app.fetch(new Request(ORIGIN + path, { headers: token ? { Authorization: `Bearer ${token}` } : {} }), env as never, ctx);

async function rpc(method: string, params: unknown = {}) {
  const res = await app.fetch(
    new Request(`${ORIGIN}/mcp/${MCP}`, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) }),
    env as never,
    ctx,
  );
  return (await res.json()) as { result?: any; error?: { message: string } };
}
const call = async (name: string, args: unknown = {}) => rpc("tools/call", { name, arguments: args });
const toolNames = async () => ((await rpc("tools/list")).result.tools as { name: string }[]).map((t) => t.name);

const send = (method: string, path: string, body?: unknown) =>
  app.fetch(
    new Request(ORIGIN + path, { method, headers: { Authorization: `Bearer ${APP}` }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) }),
    env as never,
    ctx,
  );

const URL_OK = "https://api.anthropic.com/v1/claude_code/routines/trig_abc123/fire";
const TRIGGER_TOKEN = "t".repeat(24); // low entropy on purpose: the secret scanner must not flag it

describe("#149 routine setup API", () => {
  it("#149 starts with no trigger, saves one, and never returns the token", async () => {
    expect(await (await get("/api/coach/routine-setup")).json()).toEqual({ source: null, triage: true });
    expect(await (await get("/api/coach/connector")).json()).toMatchObject({ automatic: false });
    const res = await send("PUT", "/api/coach/routine-setup", { url: URL_OK, token: TRIGGER_TOKEN });
    expect(res.status).toBe(200);
    expect(await res.text()).not.toContain(TRIGGER_TOKEN);
    expect(await (await get("/api/coach/routine-setup")).json()).toEqual({ source: "app", triage: true });
    expect(await (await get("/api/coach/connector")).json()).toMatchObject({ automatic: true });
    expect(await (await send("DELETE", "/api/coach/routine-setup")).json()).toEqual({ source: null, triage: true });
  });

  it("#149 refuses a URL that isn't Anthropic's, and the app token is required", async () => {
    const bad = await send("PUT", "/api/coach/routine-setup", { url: "https://example.com/hook", token: TRIGGER_TOKEN });
    expect(bad.status).toBe(400);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM _routine_secrets").get()).toEqual({ n: 0 });
    expect((await get("/api/coach/routine-setup", null)).status).toBe(401);
    expect((await get("/api/coach/routine-setup", MCP)).status).toBe(401);
  });

  it("#149 is refused while the Claude coach is off", async () => {
    sqlite.exec("UPDATE profile SET value = 'off' WHERE key = 'coach_enabled'");
    expect((await send("PUT", "/api/coach/routine-setup", { url: URL_OK, token: TRIGGER_TOKEN })).status).toBe(400);
  });

  it("#149 the token is in neither the data export, the status, the schema nor what the query tool reads", async () => {
    await send("PUT", "/api/coach/routine-setup", { url: URL_OK, token: TRIGGER_TOKEN });
    const exported = await (await get("/api/export")).text();
    expect(exported).not.toContain(TRIGGER_TOKEN);
    expect(exported).not.toContain("_routine_secrets");
    expect((await get("/api/export?format=csv&table=_routine_secrets")).status).toBe(400);
    expect(JSON.stringify(await call("get_schema"))).not.toContain("_routine_secrets");
    const tables = sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
    for (const { name } of tables) {
      const out = await call("query", { sql: `SELECT * FROM "${name}"` });
      expect(JSON.stringify(out), name).not.toContain(TRIGGER_TOKEN);
    }
    for (const sql of ["SELECT token FROM _routine_secrets", "SELECT * FROM _other_internal", "select * from _ROUTINE_SECRETS", "WITH x AS (SELECT * FROM \"_routine_secrets\") SELECT * FROM x"]) {
      expect(JSON.stringify(await call("query", { sql })), sql).not.toContain(TRIGGER_TOKEN);
    }
  });

  it("#149 an added instance offers the review only", async () => {
    env.INSTANCE_ID = "u2";
    expect(await (await get("/api/coach/routine-setup")).json()).toEqual({ source: null, triage: false });
    await send("PUT", "/api/coach/routine-setup", { url: URL_OK, token: TRIGGER_TOKEN });
    expect(await (await get("/api/coach/routines")).json()).toEqual({ review: true, worker: false });
  });
});
