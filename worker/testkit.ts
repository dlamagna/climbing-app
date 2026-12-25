// Test helper: runs the real worker (worker/index.ts) against an in-memory SQLite with every migration applied,
// standing in for D1. Used by the route tests; not part of the deployed bundle (excluded from worker/tsconfig.json).
// Made-up data only.
import { createHash, timingSafeEqual } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { vi } from "vitest";
import app from "./index";
import { type CopyStorage, QueryCopy } from "./queryCopy";
import { type ScopedDb, scoped } from "./scoped";

export const APP_TOKEN = "a".repeat(32);
export const MCP_TOKEN = "m".repeat(32);
export const ORIGIN = "https://climb.example";
const MIGRATIONS = join(import.meta.dirname, "..", "migrations");

// Node's WebCrypto has no timingSafeEqual (the Workers runtime does); call this in beforeAll.
export function polyfillTimingSafeEqual() {
  const subtle = crypto.subtle as SubtleCrypto & { timingSafeEqual?: (a: ArrayBufferView, b: ArrayBufferView) => boolean };
  if (!subtle.timingSafeEqual) subtle.timingSafeEqual = (a, b) => timingSafeEqual(a, b);
}

const bindable = (v: unknown): SQLInputValue => (v === undefined ? null : typeof v === "boolean" ? Number(v) : (v as SQLInputValue));
const reads = (sql: string) => /^\s*(select|with|pragma)\b/i.test(sql) || /\breturning\b/i.test(sql);

// A D1Database look-alike over node:sqlite: prepare/bind with all, first, run and raw, and an all-or-nothing batch.
export function d1Over(db: DatabaseSync): D1Database {
  const stmt = (sql: string, params: SQLInputValue[] = []) => {
    const exec = () => {
      try {
        if (reads(sql)) return { results: db.prepare(sql).all(...params) as Record<string, unknown>[], meta: { changes: 0 } };
        const r = db.prepare(sql).run(...params);
        return { results: [] as Record<string, unknown>[], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
      } catch (e) {
        throw new Error(`D1_ERROR: ${(e as Error).message}`);
      }
    };
    return {
      sql,
      bind: (...p: unknown[]) => stmt(sql, p.map(bindable)),
      all: async () => ({ success: true, ...exec() }),
      run: async () => ({ success: true, ...exec() }),
      first: async (column?: string) => {
        const row = exec().results[0] ?? null;
        return column && row ? row[column] : row;
      },
      raw: async () => exec().results.map((r) => Object.values(r)),
      exec,
    };
  };
  type Stmt = ReturnType<typeof stmt>;
  return {
    prepare: (sql: string) => stmt(sql),
    batch: async (stmts: Stmt[]) => {
      db.exec("BEGIN");
      try {
        const out = stmts.map((s) => ({ success: true, ...s.exec() }));
        db.exec("COMMIT");
        return out;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
  } as unknown as D1Database;
}

export function migratedSqlite(): DatabaseSync {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON"); // D1 enforces them too
  for (const f of readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql")).sort()) db.exec(readFileSync(join(MIGRATIONS, f), "utf8"));
  return db;
}

// A Durable Object's SQLite storage over node:sqlite, standing in for the query tool's copy (#229).
export function copyStorage() {
  const db = new DatabaseSync(":memory:");
  const values = new Map<string, unknown>();
  const storage: CopyStorage = {
    sql: {
      exec(query, ...bindings) {
        const statement = db.prepare(query);
        const columnNames = statement.columns().map((c) => c.name);
        const rows = statement.all(...(bindings as SQLInputValue[])).map((row) => columnNames.map((n) => (row as any)[n]));
        return { columnNames, raw: () => rows, rowsRead: rows.length };
      },
    },
    kv: {
      get: <T>(key: string) => structuredClone(values.get(key)) as T | undefined,
      put: (key, value) => void values.set(key, structuredClone(value)),
    },
    transactionSync(closure) {
      db.exec("BEGIN");
      try {
        const out = closure();
        db.exec("COMMIT");
        return out;
      } catch (e) {
        db.exec("ROLLBACK");
        throw e;
      }
    },
    sync: async () => undefined,
  };
  return { db, values, storage };
}

// The QUERY_COPY namespace: one QueryCopy per name, each with a database of its own.
export function copyNamespace() {
  const objects = new Map<string, QueryCopy & { fake: ReturnType<typeof copyStorage> }>();
  const getByName = (name: string) => {
    let object = objects.get(name);
    if (!object) {
      const fake = copyStorage();
      object = Object.assign(new QueryCopy({ storage: fake.storage } as never, {}), { fake });
      objects.set(name, object);
    }
    return object;
  };
  return { objects, getByName };
}

// A member of the shared database with their own made-up app and connector tokens, stored as the worker expects
// them: the SHA-256 of the token in hex.
export function addUser(db: DatabaseSync, id: number, active = true) {
  const app = `made-up-app-token-of-user-${id}`;
  const mcp = `made-up-mcp-token-of-user-${id}`;
  const sha = (token: string) => createHash("sha256").update(token).digest("hex");
  db.prepare("INSERT INTO users (id, token_hash, mcp_token_hash, active) VALUES (?, ?, ?, ?)").run(id, sha(app), sha(mcp), Number(active));
  return { id, app, mcp };
}

export interface Reply {
  status: number;
  body: any;
  res: Response;
}

export interface TestApp {
  sqlite: DatabaseSync;
  env: Record<string, unknown>;
  /** Requests the worker tried to send out (the routine trigger). fetch is stubbed, so a test never reaches the network. */
  outbound: { url: string; init?: RequestInit }[];
  /** A request to the worker. Default token is APP_TOKEN; pass null for none. A body that is not a string is sent as JSON. */
  send(method: string, path: string, opts?: { body?: unknown; token?: string | null; key?: string; headers?: Record<string, string> }): Promise<Reply>;
  /** Rows of a query, straight from the database. */
  rows(sql: string, ...params: unknown[]): Record<string, unknown>[];
  count(table: string): number;
}

export function testApp(extraEnv: Record<string, unknown> = {}): TestApp {
  const sqlite = migratedSqlite();
  const outbound: { url: string; init?: RequestInit }[] = [];
  vi.stubGlobal("fetch", async (url: unknown, init?: RequestInit) => {
    outbound.push({ url: String(url), init });
    return new Response(JSON.stringify({ claude_code_session_url: "https://claude.example/session/abc" }), { status: 200 });
  });
  const env: Record<string, unknown> = { DB: d1Over(sqlite), APP_TOKEN, MCP_TOKEN, QUERY_COPY: copyNamespace(), ...extraEnv };
  const ctx = { waitUntil: () => undefined, passThroughOnException: () => undefined, props: {} } as unknown as ExecutionContext;
  return {
    sqlite,
    env,
    outbound,
    async send(method, path, opts = {}) {
      const { body, token = APP_TOKEN, key, headers = {} } = opts;
      const h: Record<string, string> = { ...headers };
      if (token) h.Authorization = `Bearer ${token}`;
      if (key) h["Idempotency-Key"] = key;
      if (body !== undefined) h["Content-Type"] = "application/json";
      const res = await app.fetch(
        new Request(ORIGIN + path, { method, headers: h, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) }),
        env as never,
        ctx,
      );
      const text = await res.clone().text();
      let parsed: any = text;
      try {
        parsed = JSON.parse(text);
      } catch {
        /* not JSON: csv or plain text */
      }
      return { status: res.status, body: parsed, res };
    },
    rows: (sql, ...params) => sqlite.prepare(sql).all(...params.map(bindable)) as Record<string, unknown>[],
    count: (table) => Number((sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n),
  };
}

export interface TwoUsers {
  sqlite: DatabaseSync;
  /** The raw database. Tests only: application code never gets one. */
  raw: D1Database;
  a: ScopedDb;
  b: ScopedDb;
  idA: number;
  idB: number;
  /** Rows of a table straight from SQLite (all users unless a user id is given), in id order. */
  table(name: string, userId?: number): Record<string, unknown>[];
  /** How many rows of a table belong to a user, straight from SQLite. */
  countFor(name: string, userId: number): number;
}

// Two users besides the owner (user 1), each with a scoped handle. Neither is user 1, so a row that lands on the
// column default shows up as belonging to neither. Pass the sqlite of a testApp() to run them against the real worker.
export function twoUsers(sqlite: DatabaseSync = migratedSqlite()): TwoUsers {
  const make = () => Number(sqlite.prepare("INSERT INTO users DEFAULT VALUES").run().lastInsertRowid);
  const idA = make();
  const idB = make();
  const raw = d1Over(sqlite);
  const table = (name: string, userId?: number) =>
    (userId === undefined
      ? sqlite.prepare(`SELECT * FROM ${name} ORDER BY rowid`).all()
      : sqlite.prepare(`SELECT * FROM ${name} WHERE user_id = ? ORDER BY rowid`).all(userId)) as Record<string, unknown>[];
  return {
    sqlite,
    raw,
    a: scoped(raw, idA),
    b: scoped(raw, idB),
    idA,
    idB,
    table,
    countFor: (name, userId) => table(name, userId).length,
  };
}
