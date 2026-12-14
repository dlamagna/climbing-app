-- Whether a Claude connector has been used on this copy (#148): the Coach tab shows only the setup steps until
-- then. One row, written on the first MCP tool call. Copies that already have coach data count as used without
-- it (worker/connector.ts). Additive: no existing table changes.
CREATE TABLE connector_use (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  first_used_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
