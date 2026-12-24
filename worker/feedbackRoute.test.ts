// #146: /api/feedback on an added instance goes through the FEEDBACK binding (a fake here) and never to its own
// database. Made-up data only.
import { timingSafeEqual } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { beforeAll, describe, expect, it } from "vitest";
import app from "./index";
import type { BridgeResult, FeedbackService } from "./sharedFeedback";

beforeAll(() => {
  const subtle = crypto.subtle as SubtleCrypto & { timingSafeEqual?: (a: ArrayBufferView, b: ArrayBufferView) => boolean };
  if (!subtle.timingSafeEqual) subtle.timingSafeEqual = (a, b) => timingSafeEqual(a, b);
});

const APP = "a".repeat(32);
const ORIGIN = "https://climb.example";
const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} } as unknown as ExecutionContext;

const ok = <T,>(value: T): BridgeResult<T> => ({ ok: true, value });
function setup(overrides: Partial<FeedbackService> = {}) {
  const calls: unknown[][] = [];
  const FEEDBACK: FeedbackService = {
    list: async () => (calls.push(["list"]), ok([])),
    add: async (body, key) => (calls.push(["add", body, key]), ok({ id: 7 })),
    edit: async (id, body) => (calls.push(["edit", id, body]), ok(null)),
    remove: async (id) => (calls.push(["remove", id]), ok(null)),
    ...overrides,
  };
  // Any use of the instance's own database for feedback fails the test. Only signing in reads it: whether user 1 is
  // still active (#185).
  const signIn = { bind: () => signIn, first: async () => ({ id: 1, is_owner: 1, active: 1 }) };
  const DB = {
    prepare: (sql: string) => {
      if (sql === "SELECT id, is_owner, active FROM users WHERE id = ?") return signIn;
      throw new Error(`the instance's own database was used: ${sql}`);
    },
  };
  return { calls, env: { DB, APP_TOKEN: APP, INSTANCE_ID: "u2", FEEDBACK } };
}
const req = (env: object, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) =>
  app.fetch(
    new Request(ORIGIN + path, {
      method,
      headers: { Authorization: `Bearer ${APP}`, ...(body === undefined ? {} : { "Content-Type": "application/json" }), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
    env as never,
    ctx,
  );

describe("#146 /api/feedback on an added instance", () => {
  it("#146 passes list, add, edit and delete to the binding", async () => {
    const { calls, env } = setup();
    expect(await (await req(env, "GET", "/api/feedback")).json()).toEqual([]);
    const added = await req(env, "POST", "/api/feedback", { text: "Idea", priority: "P2" }, { "Idempotency-Key": "key-1" });
    expect(await added.json()).toEqual({ id: 7 });
    expect((await req(env, "PUT", "/api/feedback/7", { text: "Better idea" })).status).toBe(200);
    expect((await req(env, "DELETE", "/api/feedback/7")).status).toBe(200);
    expect(calls).toEqual([["list"], ["add", { text: "Idea", priority: "P2" }, "key-1"], ["edit", 7, { text: "Better idea" }], ["remove", 7]]);
  });

  it("#146 maps the owner's errors to the statuses the app already handles", async () => {
    const { env } = setup({
      edit: async () => ({ ok: false, status: 400, message: "Only feedback waiting for approval can be edited" }),
      remove: async () => ({ ok: false, status: 404, message: "Feedback 9 not found" }),
    });
    const edit = await req(env, "PUT", "/api/feedback/7", { text: "x" });
    expect([edit.status, await edit.json()]).toEqual([400, { error: "Only feedback waiting for approval can be edited" }]);
    const gone = await req(env, "DELETE", "/api/feedback/9");
    expect([gone.status, await gone.json()]).toEqual([404, { error: "Feedback 9 not found" }]);
  });

  it("#146 says so when the binding is missing, and still needs the app token", async () => {
    const { env } = setup();
    const res = await req({ ...env, FEEDBACK: undefined }, "GET", "/api/feedback");
    expect(res.status).toBe(400);
    const anon = await app.fetch(new Request(`${ORIGIN}/api/feedback`), env as never, ctx);
    expect(anon.status).toBe(401);
  });
});

describe("#147 approval is the owner's only", () => {
  it("#147 an added instance can't approve, and sees no waiting count, without touching its database", async () => {
    const { calls, env } = setup();
    const res = await req(env, "POST", "/api/feedback/7/review", { decision: "approve" });
    expect(res.status).toBe(403);
    expect(await (await req(env, "GET", "/api/feedback/waiting")).json()).toEqual({ count: 0 });
    expect(calls).toEqual([]);
  });
});

describe("#147 the owner's routes", () => {
  function owner() {
    const sqlite = new DatabaseSync(":memory:");
    const dir = join(import.meta.dirname, "..", "migrations");
    for (const f of readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) sqlite.exec(readFileSync(join(dir, f), "utf8"));
    const stmt = (sql: string, params: (string | number | null)[] = []) => ({
      bind: (...p: (string | number | null)[]) => stmt(sql, p),
      first: async () => (sqlite.prepare(sql).get(...params) as Record<string, unknown> | undefined) ?? null,
      all: async () => ({ results: sqlite.prepare(sql).all(...params) }),
      run: async () => ({ meta: { changes: Number(sqlite.prepare(sql).run(...params).changes) } }),
    });
    const DB = { prepare: (sql: string) => stmt(sql) };
    const ins = sqlite.prepare("INSERT INTO app_feedback (text, status, source_instance, source_name) VALUES (?, 'waiting_approval', 'u2', 'Sample User')");
    const id = Number(ins.run("Sample idea").lastInsertRowid);
    ins.run("Another idea");
    return { sqlite, id, env: { DB, APP_TOKEN: APP } };
  }

  it("#147 counts the waiting items, approves with the shown text and refuses without a token", async () => {
    const { sqlite, id, env } = owner();
    expect(await (await req(env, "GET", "/api/feedback/waiting")).json()).toEqual({ count: 2 });
    const stale = await req(env, "POST", `/api/feedback/${id}/review`, { decision: "approve", text: "Old text" });
    expect(stale.status).toBe(400);
    const ok = await req(env, "POST", `/api/feedback/${id}/review`, { decision: "approve", text: "Sample idea", priority: "P1" });
    expect(ok.status).toBe(200);
    expect(sqlite.prepare("SELECT status, priority FROM app_feedback WHERE id = ?").get(id)).toEqual({ status: "approved", priority: "P1" });
    expect(await (await req(env, "GET", "/api/feedback/waiting")).json()).toEqual({ count: 1 });
    for (const [method, path] of [["GET", "/api/feedback/waiting"], ["POST", `/api/feedback/${id}/review`]]) {
      const res = await app.fetch(new Request(ORIGIN + path, { method, body: method === "POST" ? "{}" : undefined }), env as never, ctx);
      expect(res.status).toBe(401);
    }
  });
});
