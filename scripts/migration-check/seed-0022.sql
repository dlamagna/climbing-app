-- Made-up rows for a database as it was before the shared-database migrations (up to 0022): at least one in every
-- table, with the links between them. Used by scripts/migration-check/run.mjs only.
INSERT INTO checkins (date, sleep_hours, feeling, note) VALUES ('2030-01-05', 7.5, 4, 'made-up'), ('2030-01-06', 6, 2, NULL);
INSERT INTO profile (key, value) VALUES ('goal', 'made-up goal'), ('level', 'made-up level');
INSERT INTO plan (date, title, source) VALUES ('2030-01-05', 'made-up plan', 'app');
INSERT INTO sessions (date, type, duration_min, rpe, plan_id, client_id) VALUES ('2030-01-05', 'boulder', 60, 6, (SELECT MAX(id) FROM plan), 'made-up-session');
INSERT INTO hang_logs (date, preset, on_s, off_s, reps, sets, set_rest_s, completed_reps, client_id) VALUES ('2030-01-05', 'made-up', 7, 3, 6, 1, 0, 6, 'made-up-hang');
INSERT INTO injuries (body_part, started_on, session_id, client_id) VALUES ('made-up', '2030-01-05', (SELECT MAX(id) FROM sessions), 'made-up-injury');
INSERT INTO injury_updates (injury_id, date, pain) VALUES ((SELECT MAX(id) FROM injuries), '2030-01-06', 2);
INSERT INTO benchmarks (date, name, value, session_id) VALUES ('2030-01-05', 'made-up', '1', (SELECT MAX(id) FROM sessions));
INSERT INTO coach_notes (date, text) VALUES ('2030-01-05', 'made-up');
INSERT INTO climber_notes (text, client_id) VALUES ('made-up', 'made-up-note');
INSERT INTO coach_runs (outcome, seen_through) VALUES ('no_change', '2030-01-05T00:00:00Z');
INSERT INTO coach_questions (question, topic, run_id) VALUES ('made-up?', 'made-up', (SELECT MAX(id) FROM coach_runs));
INSERT INTO app_feedback (text, client_id) VALUES ('made-up', 'made-up-feedback');
INSERT INTO routine_starts (routine, started_by, status, created_at) VALUES ('review', 'app', 'started', '2030-01-05T00:00:00Z');
INSERT OR IGNORE INTO connector_use (id) VALUES (1);
INSERT INTO _routine_secrets (routine, url, token) VALUES ('review', 'made-up-url', 'made-up-token');
