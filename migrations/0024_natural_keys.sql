-- Shared database, part 2 (#181): natural keys include the user, so two users can hold the same date, profile key
-- or client_id. user_id keeps its default of 1 for now: every copied row becomes user 1's (checkins, profile and
-- _routine_secrets get the column here, connector_use already has it).
--
-- Rebuilt: checkins, profile, connector_use and _routine_secrets (rename the old table aside, create the new
-- one, copy, drop the old; the new CREATE statement keeps the plain table name). None has a
-- foreign key pointing at it, so dropping the old table cascades into nothing. The parent tables (sessions,
-- injuries, plan, coach_runs) are NOT rebuilt: D1 enforces foreign keys, and dropping a parent fires ON DELETE
-- CASCADE / SET NULL on its children. Their keys are surrogate ids, so only their unique indexes change.

ALTER TABLE checkins RENAME TO checkins_old;
CREATE TABLE checkins (
  date TEXT NOT NULL,
  sleep_hours REAL,
  sleep_quality INTEGER,
  feeling INTEGER,
  drinks INTEGER,
  protein TEXT,
  weight_kg REAL,
  note TEXT,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  user_id INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (user_id, date)
);
INSERT INTO checkins (date, sleep_hours, sleep_quality, feeling, drinks, protein, weight_kg, note, updated_at)
  SELECT date, sleep_hours, sleep_quality, feeling, drinks, protein, weight_kg, note, updated_at FROM checkins_old;
DROP TABLE checkins_old;

ALTER TABLE profile RENAME TO profile_old;
CREATE TABLE profile (
  key TEXT NOT NULL,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  user_id INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (user_id, key)
);
INSERT INTO profile (key, value, updated_at) SELECT key, value, updated_at FROM profile_old;
DROP TABLE profile_old;

ALTER TABLE connector_use RENAME TO connector_use_old;
CREATE TABLE connector_use (
  id INTEGER NOT NULL CHECK (id = 1),
  first_used_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  user_id INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (user_id, id)
);
INSERT INTO connector_use (id, first_used_at, user_id) SELECT id, first_used_at, user_id FROM connector_use_old;
DROP TABLE connector_use_old;
CREATE INDEX connector_use_user ON connector_use(user_id);

ALTER TABLE _routine_secrets RENAME TO _routine_secrets_old;
CREATE TABLE _routine_secrets (
  routine TEXT NOT NULL,
  url TEXT NOT NULL,
  token TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  user_id INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (user_id, routine)
);
INSERT INTO _routine_secrets (routine, url, token, updated_at) SELECT routine, url, token, updated_at FROM _routine_secrets_old;
DROP TABLE _routine_secrets_old;

-- Global unique indexes become per-user ones (index changes only, no table rebuild).
DROP INDEX sessions_client_id;
CREATE UNIQUE INDEX sessions_client_id ON sessions(user_id, client_id);
DROP INDEX hang_logs_client_id;
CREATE UNIQUE INDEX hang_logs_client_id ON hang_logs(user_id, client_id);
DROP INDEX injuries_client_id;
CREATE UNIQUE INDEX injuries_client_id ON injuries(user_id, client_id);
DROP INDEX climber_notes_client_id;
CREATE UNIQUE INDEX climber_notes_client_id ON climber_notes(user_id, client_id);
DROP INDEX app_feedback_client_id;
CREATE UNIQUE INDEX app_feedback_client_id ON app_feedback(user_id, client_id);
DROP INDEX coach_questions_topic;
CREATE UNIQUE INDEX coach_questions_topic ON coach_questions(user_id, topic);
