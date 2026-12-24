// The "Claude coach" switch in Profile & settings. Off means no Claude features: the MCP endpoint refuses tools
// and prompts, nothing starts a routine or creates coach questions, and the app shows no coach. New copies start
// off; migration 0019 saved "on" for copies that already held data, and without a saved choice it is on for a
// copy that already uses Claude (connectorUsed).
//
// The choice is a reserved row in the profile table: "off", "on", or "on:<id>" when it was switched on here, where
// <id> is the newest session at that moment (see loggedWhileOff). It isn't a fact about the climber: getProfile
// and updateProfile leave it alone, so neither MCP nor a profile save can read it as one or change it.

import type { ScopedDb } from "./scoped";
import { connectorUsed } from "./connector";

export const COACH_KEY = "coach_enabled";
export const COACH_OFF_MESSAGE = "Claude coach is turned off in the app";

const savedRow = (db: ScopedDb) =>
  db.prepare("SELECT value FROM profile WHERE key = ?").bind(COACH_KEY).first<{ value: string }>();

export async function coachEnabled(db: ScopedDb): Promise<boolean> {
  const row = await savedRow(db);
  return row ? row.value.startsWith("on") : connectorUsed(db);
}

export async function setCoachEnabled(db: ScopedDb, on: boolean): Promise<void> {
  if ((await coachEnabled(db)) === on) {
    // Nothing changes; only remember that it was chosen.
    await db.prepare("INSERT OR IGNORE INTO profile (key, value) VALUES (?, ?)").bind(COACH_KEY, on ? "on" : "off").run();
    return;
  }
  const newest = on ? await db.prepare("SELECT MAX(id) AS id FROM sessions").first<{ id: number | null }>() : null;
  await db
    .prepare(
      `INSERT INTO profile (key, value) VALUES (?, ?)
       ON CONFLICT (user_id, key) DO UPDATE SET value = excluded.value, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')`,
    )
    .bind(COACH_KEY, on ? `on:${newest?.id ?? 0}` : "off")
    .run();
}

// Whether a session was already there when the coach was switched on, so it never starts a routine. By id, not
// time: ids only grow (AUTOINCREMENT) and timestamps are only to the second.
export async function loggedWhileOff(db: ScopedDb, sessionId: number): Promise<boolean> {
  const newest = /^on:(\d+)$/.exec((await savedRow(db))?.value ?? "")?.[1];
  return newest !== undefined && sessionId <= Number(newest);
}
