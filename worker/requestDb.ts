// Bootstrap for the scoped handle (#183): where the Worker's bindings are declared and where a request becomes one
// user's request. Everything after this takes `env.db` (a ScopedDb) and never the raw database.
// Until tokens identify users (#185) every request is the owner's.
import { SCOPED_TABLES, type ScopedDb, scoped } from "./scoped";
import type { FeedbackService } from "./sharedFeedback";
import { getUser, isOwnerUser } from "./users";

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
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

/** The bindings plus the requesting user's database handle. */
export type UserEnv = Env & { db: ScopedDb };

export const OWNER_ID = 1;

/** The user a request acts for. The one place #185 replaces with a token lookup. */
export const requestUserId = (): number => OWNER_ID;

export const userEnv = (env: Env, userId: number): UserEnv => ({ ...env, db: scoped(env.DB, userId) });

/** Whether the request's user is the owner (users.is_owner). No users row means no. */
export const isOwnerRequest = async (env: UserEnv): Promise<boolean> => isOwnerUser(await getUser(env.DB, env.db.userId));

/** SQL written by Claude for the MCP query tool. It reads every user's rows, so only the owner's requests run it. */
export async function ownerQuery(env: UserEnv, sql: string): Promise<Record<string, unknown>[]> {
  if (!(await isOwnerRequest(env))) throw new Error("query is only for the app's owner, use get_report");
  return (await env.DB.prepare(sql).all<Record<string, unknown>>()).results;
}

/** A table's columns, for a CSV header even when the user has no rows. The name must be one of SCOPED_TABLES. */
export async function tableColumns(env: Env, table: string): Promise<string[]> {
  if (!SCOPED_TABLES.includes(table)) throw new Error(`unknown table ${table}`);
  const { results } = await env.DB.prepare(`PRAGMA table_info(${table})`).all<{ name: string }>();
  return results.map((col) => col.name);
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
