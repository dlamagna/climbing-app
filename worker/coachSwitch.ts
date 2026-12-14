// The "Claude coach" switch in Profile & settings. Off means no Claude features: the MCP endpoint refuses tools
// and prompts, nothing starts a routine or creates coach questions, and the app shows no coach. Without an
// explicit choice it is on only for a copy that already uses Claude (connectorUsed), so new copies start off.
//
// The choice is a reserved row in the profile table (no migration). It isn't a fact about the climber: getProfile
// and updateProfile leave it alone, so neither MCP nor a profile save can read it as one or change it.

import { connectorUsed } from "./connector";

export const COACH_KEY = "coach_enabled";
export const COACH_OFF_MESSAGE = "Claude coach is turned off in the app";

export async function coachEnabled(db: D1Database): Promise<boolean> {
  const row = await db.prepare("SELECT value FROM profile WHERE key = ?").bind(COACH_KEY).first<{ value: string }>();
  return row ? row.value === "on" : connectorUsed(db);
}

export async function setCoachEnabled(db: D1Database, on: boolean): Promise<void> {
  await db
    .prepare(
      `INSERT INTO profile (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')`,
    )
    .bind(COACH_KEY, on ? "on" : "off")
    .run();
}
