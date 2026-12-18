-- The coach review routine's API trigger (URL and token), saved from the app instead of as worker secrets, so
-- a copy without worker secrets can still run automatic reviews. The leading underscore keeps the table out of
-- get_schema, the data export and the connector's query tool (worker/routineSecrets.ts). Additive: no existing
-- table changes, and a new copy has no row, so nothing starts.
CREATE TABLE _routine_secrets (
  routine TEXT PRIMARY KEY,       -- 'review'
  url TEXT NOT NULL,
  token TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now'))
);
