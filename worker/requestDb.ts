// Bootstrap for the scoped handle (#183): where the Worker's bindings are declared and where a request becomes one
// user's request. Everything after this takes `env.db` (a ScopedDb) and never the raw database.
// The request's user is the one its token belongs to (#185).
import { hashToken, isPlaceholder, tokenMatches } from "./auth";
import { isOwnerInstance } from "./instance";
import { QUERY_TABLES, type CopyTable, type QueryCopy } from "./queryCopy";
import { SCOPED_TABLES, type ScopedDb, scoped } from "./scoped";
import type { FeedbackService } from "./sharedFeedback";
import { type TokenKind, type User, getUser, userByTokenHash } from "./users";

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  QUERY_COPY?: DurableObjectNamespace<QueryCopy>; // where the query tool's SQL runs (#229)
  APP_TOKEN?: string;
  MCP_TOKEN?: string;
  GITHUB_TOKEN?: string; // optional, enables the issue tools (see worker/github.ts)
  GITHUB_REPO?: string; // "owner/repo"
  GITHUB_ROADMAP_ISSUE?: string; // optional: number of the roadmap issue new issues are listed in
  DEPLOYED_COMMIT_EPOCH?: string; // set by CI on deploy: the deployed commit's time in unix seconds (#70)
  INSTANCE_ID?: string; // set on added instances only (#145)
  FEEDBACK?: FeedbackService; // added instances only: the owner's feedback, through a service binding (#146)
  // Optional secrets: the API triggers of the coach review and issue worker routines, so the app can start
  // them (worker/routines.ts). Each URL is the one shown with its token at claude.ai/code/routines.
  COACH_REVIEW_FIRE_URL?: string;
  COACH_REVIEW_FIRE_TOKEN?: string;
  ISSUE_WORKER_FIRE_URL?: string;
  ISSUE_WORKER_FIRE_TOKEN?: string;
}

/** The bindings plus the requesting user's database handle and role (users.is_owner, #210). */
export type UserEnv = Env & { db: ScopedDb; isOwner: boolean };

export const OWNER_ID = 1;

export const userEnv = (env: Env, userId: number, isOwner = userId === OWNER_ID): UserEnv => ({
  ...env,
  db: scoped(env.DB, userId),
  isOwner,
});

/**
 * The active user a token belongs to, or null. The APP_TOKEN and MCP_TOKEN secrets are user 1's; every other
 * token is found by its hash. An app token is not a connector token, nor the reverse.
 */
export async function requestUser(env: Env, kind: TokenKind, token: string | undefined): Promise<User | null> {
  if (!token || isPlaceholder(token)) return null;
  const secret = kind === "app" ? env.APP_TOKEN : env.MCP_TOKEN;
  const user = tokenMatches(token, secret) ? await getUser(env.DB, OWNER_ID) : await userByTokenHash(env.DB, kind, await hashToken(token));
  return user?.active ? user : null;
}

/**
 * The owner of the whole app: the owner of a deployment that is not an added instance (#145). Only they have
 * the issue tools, triage, feedback approval and the issue worker.
 */
export const isAppOwner = (env: UserEnv): boolean => env.isOwner && isOwnerInstance(env);

/** The owner's handle, for the one thing a member writes there: their feedback (worker/sharedFeedback.ts). */
export const ownerDb = (env: Env): ScopedDb => scoped(env.DB, OWNER_ID);

/** A table's columns, for a CSV header even when the user has no rows. The name must be one of SCOPED_TABLES. */
export async function tableColumns(env: Env, table: string): Promise<string[]> {
  if (!SCOPED_TABLES.includes(table)) throw new Error(`unknown table ${table}`);
  const { results } = await env.DB.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>();
  return results.map((col) => col.name);
}

/** A table's columns with their declared types, from the live schema, for the query tool's copy (#229). */
export async function tableLayout(env: Env, table: string): Promise<CopyTable["columns"]> {
  if (!QUERY_TABLES.includes(table)) throw new Error(`unknown table ${table}`);
  const { results } = await env.DB.prepare(`PRAGMA table_info(${table})`).all<{ name: string; type: string; pk: number }>();
  return results.map((c) => ({ name: c.name, type: c.type, pk: c.pk > 0 }));
}

/** The CREATE statements of the schema, for get_schema. The schema holds no user rows. */
export async function schemaSql(env: Env): Promise<string[]> {
  const { results } = await env.DB.prepare(
    "SELECT sql FROM sqlite_master WHERE type IN ('table', 'view', 'index') AND sql IS NOT NULL AND name NOT LIKE '\\_%' ESCAPE '\\' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE 'd1_%'",
  ).all<{ sql: string }>();
  return results.map((r) => r.sql);
}

/** The newest applied migration, for the export file. d1_migrations is wrangler's table, shared by all users. */
export const lastMigration = (env: Env): Promise<string | null> =>
  env.DB.prepare("SELECT name FROM d1_migrations ORDER BY id DESC LIMIT 1")
    .first<string>("name")
    .catch(() => null); // a database set up some other way may not have it
