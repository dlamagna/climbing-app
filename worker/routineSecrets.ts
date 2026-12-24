// The coach review routine's API trigger saved from the app (Coach → set up automatic reviews), for copies
// that have no worker secrets. The token is a secret: it lives in _routine_secrets, a table that the data export,
// get_schema and the connector's query tool leave out, and no API response ever returns it.

import type { ScopedDb } from "./scoped";
import { COACH_OFF_MESSAGE, coachEnabled } from "./coachSwitch";
import { BadRequest } from "./errors";

import { FIRE_URL } from "./fireUrl";
export { FIRE_URL };

const MAX_TOKEN = 500;

export async function savedTrigger(db: ScopedDb): Promise<{ url: string; token: string } | null> {
  const row = await db.prepare("SELECT url, token FROM _routine_secrets WHERE routine = 'review'").first<{ url: string; token: string }>();
  return row ?? null;
}

// Checks what the form sent. Only Anthropic's routine trigger URLs are accepted, so the token is never sent anywhere else.
export function parseTrigger(body: unknown): { url: string; token: string } {
  const b = (body ?? {}) as Record<string, unknown>;
  const url = typeof b.url === "string" ? b.url.trim() : "";
  const token = typeof b.token === "string" ? b.token.trim() : "";
  if (!FIRE_URL.test(url)) {
    throw new BadRequest("That isn't a routine trigger URL. It looks like https://api.anthropic.com/v1/claude_code/routines/trig_.../fire");
  }
  if (token.length > MAX_TOKEN || !/^[\x21-\x7E]+$/.test(token)) throw new BadRequest("Paste the token shown with the trigger URL.");
  return { url, token };
}

export async function saveTrigger(db: ScopedDb, body: unknown): Promise<void> {
  if (!(await coachEnabled(db))) throw new BadRequest(COACH_OFF_MESSAGE);
  const { url, token } = parseTrigger(body);
  await db
    .prepare(
      `INSERT INTO _routine_secrets (routine, url, token) VALUES ('review', ?, ?)
       ON CONFLICT (user_id, routine) DO UPDATE SET url = excluded.url, token = excluded.token, updated_at = strftime('%Y-%m-%dT%H:%M:%SZ', 'now')`,
    )
    .bind(url, token)
    .run();
}

export const removeTrigger = (db: ScopedDb) => db.prepare("DELETE FROM _routine_secrets WHERE routine = 'review'").run();
