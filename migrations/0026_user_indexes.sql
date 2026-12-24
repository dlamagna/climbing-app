-- Indexes led by user_id for reads that walked too many rows (#192). Rows read are a daily limit all users share.
-- Only additions; every table already has an index or primary key starting with user_id.

-- "Was this session already followed up?" searched every user's starts.
CREATE INDEX routine_starts_user_chain ON routine_starts(user_id, started_by, routine, session_id);
-- A session's benchmark results, without reading all of the user's results.
CREATE INDEX benchmarks_user_session ON benchmarks(user_id, session_id);
-- One injury's updates.
CREATE INDEX injury_updates_user_injury ON injury_updates(user_id, injury_id, date);
