// Connecting a coach (#148): the connector status and URL endpoints, what counts as "used", and that an added
// instance's connector has no issue or feedback triage. The real worker on an in-memory SQLite. Made-up data only.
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
const GITHUB = { GITHUB_TOKEN: "g".repeat(8), GITHUB_REPO: "someone/climbing-app" };
const TRIAGE_TOOLS = ["list_issues", "report_issue", "resolve_feedback"];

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
const status = async () => (await get("/api/coach/connector")).json() as Promise<{ enabled: boolean; used: boolean; automatic: boolean; triage: boolean; urlShown: boolean }>;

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

describe("#148 connector URL", () => {
  it("#148 is served to the app token only, uncached", async () => {
    for (const token of [null, MCP, "x".repeat(32)]) {
      const res = await get("/api/coach/connector/url", token);
      expect(res.status).toBe(401);
      expect(await res.text()).not.toContain(MCP);
    }
    const res = await get("/api/coach/connector/url");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    expect(await res.json()).toEqual({ url: `${ORIGIN}/mcp/${MCP}` });
  });

  it("#237 the app is told it can show the URL, on an added instance too", async () => {
    expect((await status()).urlShown).toBe(true);
    env.INSTANCE_ID = "u2";
    expect((await status()).urlShown).toBe(true);
  });

  it("#148 is null while MCP_TOKEN is unset or the example placeholder", async () => {
    for (const token of [undefined, "replace-me-with-a-random-value"]) {
      env.MCP_TOKEN = token;
      expect(await (await get("/api/coach/connector/url")).json()).toEqual({ url: null });
    }
  });

  it("#148 works as a connector URL when the token needs encoding", async () => {
    env.MCP_TOKEN = "odd token&?#";
    const { url } = (await (await get("/api/coach/connector/url")).json()) as { url: string };
    const res = await app.fetch(
      new Request(url, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }) }),
      env as never,
      ctx,
    );
    expect(res.status).toBe(200);
  });

  it("#148 the token is in neither the data export nor the status nor what the query tool reads", async () => {
    await call("get_overview");
    expect(await (await get("/api/export")).text()).not.toContain(MCP);
    expect(await (await get("/api/coach/connector")).text()).not.toContain(MCP);
    const tables = sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[];
    for (const { name } of tables) {
      const out = await call("query", { sql: `SELECT * FROM "${name}"` });
      expect(JSON.stringify(out), name).not.toContain(MCP);
    }
  });
});

describe("#148 connector used", () => {
  it("#148 is false on a new copy, also after the connector is only added and listed", async () => {
    expect(await status()).toEqual({ enabled: true, used: false, automatic: false, triage: true, urlShown: true });
    await rpc("initialize");
    await rpc("tools/list");
    await call("no_such_tool");
    expect((await status()).used).toBe(false);
  });

  it("#148 is true after the first tool call", async () => {
    await call("get_overview");
    await call("get_overview");
    expect((await status()).used).toBe(true);
    expect(sqlite.prepare("SELECT COUNT(*) AS n FROM connector_use").get()).toEqual({ n: 1 });
  });

  it.each([
    ["a review run", "INSERT INTO coach_runs (outcome, seen_through) VALUES ('no_change', '2026-01-01T00:00:00Z')"],
    ["a coach note", "INSERT INTO coach_notes (date, text) VALUES ('2026-01-01', 'Rest')"],
    ["a coach question", "INSERT INTO coach_questions (question) VALUES ('Any trips?')"],
  ])("#148 counts %s from before this was recorded", async (_name, sql) => {
    sqlite.exec(sql);
    expect((await status()).used).toBe(true);
  });

  it("#148 asks no weekly question until a coach is connected", async () => {
    const monday = "2026-01-05";
    const count = () => sqlite.prepare("SELECT COUNT(*) AS n FROM coach_questions").get() as { n: number };
    await get(`/api/today?date=${monday}`);
    expect(count().n).toBe(0);
    await call("get_overview");
    await get(`/api/today?date=${monday}`);
    expect(count().n).toBe(1);
  });

  it("#148 reports whether logged sessions start the review", async () => {
    env.COACH_REVIEW_FIRE_URL = "https://api.anthropic.com/v1/claude_code/routines/trig_example/fire";
    env.COACH_REVIEW_FIRE_TOKEN = "t".repeat(8);
    expect((await status()).automatic).toBe(true);
  });
});

describe("#148 triage tools and prompts", () => {
  const review = async () => JSON.parse((await call("start_daily_review")).result.content[0].text);
  beforeEach(() => {
    Object.assign(env, GITHUB);
    sqlite.exec("INSERT INTO app_feedback (text) VALUES ('Louder timer beeps')");
  });

  it("#148 the owner instance offers them and its review triages feedback", async () => {
    expect(await toolNames()).toEqual(expect.arrayContaining(TRIAGE_TOOLS));
    expect((await rpc("initialize")).result.instructions).toContain("resolve_feedback");
    const r = await review();
    expect(r.changes.new_feedback).toHaveLength(1);
    expect(r.instructions).toContain("report_issue");
    expect(r.instructions).toContain("\n\n8. Finish with record_coach_run");
  });

  it("#148 the app is told whether this copy triages feedback", async () => {
    expect((await status()).triage).toBe(true);
    env.INSTANCE_ID = "u2";
    expect((await status()).triage).toBe(false);
  });

  it("#148 an added instance neither lists nor runs them, even with a GitHub token", async () => {
    env.INSTANCE_ID = "u2";
    const names = await toolNames();
    for (const name of TRIAGE_TOOLS) {
      expect(names).not.toContain(name);
      expect((await call(name, { id: 1, status: "declined" })).error?.message).toContain("Unknown tool");
    }
    expect(sqlite.prepare("SELECT status FROM app_feedback").get()).toEqual({ status: "new" });
  });

  it("#148 an added instance's prompts never tell the coach to triage", async () => {
    env.INSTANCE_ID = "u2";
    const r = await review();
    expect(r.changes.new_feedback).toEqual([]);
    expect(r.reasons.join()).not.toContain("feedback");
    expect(r.instructions).toContain("\n\n7. Finish with record_coach_run");
    const listed = JSON.stringify([(await rpc("tools/list")).result, (await rpc("prompts/list")).result]);
    const texts = [r.instructions, (await rpc("initialize")).result.instructions, listed, (await call("get_schema")).result.content[0].text];
    for (const text of texts) expect(text).not.toMatch(/report_issue|list_issues|resolve_feedback|GitHub issue \(|triage/i);
  });
});

describe("#147 the connector never reads unapproved feedback", () => {
  const SECRET_TEXT = "Unapproved sample text";
  beforeEach(() => {
    const ins = sqlite.prepare("INSERT INTO app_feedback (text, status, source_instance, source_name) VALUES (?, ?, 'u2', 'Sample User')");
    ins.run(SECRET_TEXT + " waiting", "waiting_approval");
    ins.run(SECRET_TEXT + " rejected", "rejected");
  });

  it("#147 query refuses app_feedback however it is written", async () => {
    const sqls = [
      "SELECT text, source_name FROM app_feedback",
      "select * from APP_FEEDBACK",
      'SELECT * FROM "app_feedback"',
      "SELECT * FROM [app_feedback]",
      "SELECT * FROM `app_feedback`",
      "SELECT * FROM main.app_feedback",
      "WITH x AS (SELECT * FROM app_feedback) SELECT * FROM x",
    ];
    for (const sql of sqls) {
      const out = await call("query", { sql });
      expect(JSON.stringify(out), sql).not.toContain(SECRET_TEXT);
      expect(JSON.stringify(out), sql).not.toContain("Sample User");
      expect(JSON.stringify(out), sql).toMatch(/can't be queried/);
    }
  });

  it("#147 get_schema leaves the table out, and the review payload holds neither item", async () => {
    expect(JSON.stringify(await call("get_schema"))).not.toContain("app_feedback");
    const review = JSON.stringify(await call("start_daily_review"));
    expect(review).not.toContain(SECRET_TEXT);
    expect(review).not.toContain("Sample User");
  });
});
