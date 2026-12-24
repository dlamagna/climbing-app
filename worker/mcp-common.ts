// Pieces shared by the MCP tool lists in worker/mcp.ts and worker/mcp-writes.ts.

import { type UserEnv, getProfile, todayIn } from "./db";
import { isOwnerInstance } from "./instance";

/** A request's env plus whether its user is the owner (users.is_owner), looked up once per request. */
export type McpEnv = UserEnv & { isOwner: boolean };

// Issue and feedback triage: the owner, on the owner's own deployment (#148, #184).
export const isTriage = (env: McpEnv): boolean => env.isOwner && isOwnerInstance(env);

export interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
  enabled?: (env: McpEnv) => boolean; // hidden from tools/list, and unknown when called, when false
  run: (args: any, env: McpEnv) => Promise<unknown>;
}

export const dateSchema = { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: "YYYY-MM-DD" };

// Today in the climber's timezone (profile.timezone, set by the app).
export async function todayFor(env: UserEnv): Promise<string> {
  return todayIn((await getProfile(env.db)).timezone);
}

// The date a tool was given, defaulting to today in the climber's timezone.
export async function today(env: UserEnv, date?: string): Promise<string> {
  return date || todayFor(env);
}
