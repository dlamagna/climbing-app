// The Claude connector (#148): whether one has been used on this copy, and the URL to add it with. The URL
// contains MCP_TOKEN, so it only goes to an APP_TOKEN-authenticated request and is never logged or stored.

import { tokenMatches } from "./auth";

// Data only the connector can write also counts, so a copy that used one before this was recorded (or whose
// data was imported) isn't sent back to the setup steps. Server-made questions have a topic.
const USED_SQL = `SELECT
  EXISTS (SELECT 1 FROM connector_use)
  OR EXISTS (SELECT 1 FROM coach_runs)
  OR EXISTS (SELECT 1 FROM coach_notes)
  OR EXISTS (SELECT 1 FROM coach_questions WHERE topic IS NULL) AS used`;

export async function connectorUsed(db: D1Database): Promise<boolean> {
  return Boolean((await db.prepare(USED_SQL).first<{ used: number }>())?.used);
}

export async function markConnectorUsed(db: D1Database): Promise<void> {
  await db.prepare("INSERT OR IGNORE INTO connector_use (id) VALUES (1)").run();
}

// null when MCP_TOKEN is unset or still the example placeholder, which /mcp refuses anyway.
export function connectorUrl(origin: string, token: string | undefined): string | null {
  return token && tokenMatches(token, token) ? `${origin}/mcp/${encodeURIComponent(token)}` : null;
}
