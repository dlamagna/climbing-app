-- Shared database, part 1 (#180): a users table, and every row says whose it is. Additive only: user 1 is the
-- owner, and every existing row becomes theirs through the column default. Tables with a natural primary key
-- (checkins, profile) are rebuilt in the next part.
--
-- user_id has no inline REFERENCES clause: SQLite refuses ALTER TABLE ADD COLUMN ... REFERENCES with a default
-- other than NULL while foreign keys are enforced (as on D1). Rows are tied to users by the default and by the
-- isolation tests (#192) instead.
CREATE TABLE users (
  id INTEGER PRIMARY KEY,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  token_hash TEXT,
  mcp_token_hash TEXT,
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1))
);
INSERT INTO users (id) VALUES (1);

ALTER TABLE sessions ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE hang_logs ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE timer_presets ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE injuries ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE injury_updates ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE plan ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE coach_notes ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE benchmarks ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE climber_notes ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE coach_runs ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE coach_questions ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE app_feedback ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE connector_use ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1;
ALTER TABLE routine_starts ADD COLUMN user_id INTEGER NOT NULL DEFAULT 1;

CREATE INDEX sessions_user ON sessions(user_id, date);
CREATE INDEX hang_logs_user ON hang_logs(user_id, date);
CREATE INDEX timer_presets_user ON timer_presets(user_id);
CREATE INDEX injuries_user ON injuries(user_id);
CREATE INDEX injury_updates_user ON injury_updates(user_id);
CREATE INDEX plan_user ON plan(user_id, date);
CREATE INDEX coach_notes_user ON coach_notes(user_id, date);
CREATE INDEX benchmarks_user ON benchmarks(user_id, date);
CREATE INDEX climber_notes_user ON climber_notes(user_id);
CREATE INDEX coach_runs_user ON coach_runs(user_id);
CREATE INDEX coach_questions_user ON coach_questions(user_id);
CREATE INDEX app_feedback_user ON app_feedback(user_id);
CREATE INDEX connector_use_user ON connector_use(user_id);
CREATE INDEX routine_starts_user ON routine_starts(user_id);
