-- The "Claude coach" switch (worker/coachSwitch.ts) is off on a new copy. A copy that already holds data when it
-- upgrades keeps the coach: it may have used Claude only through tools that leave no trace the app can tell
-- apart. A new database is empty here (the timer presets are not user data), so it gets no row and stays off.
-- A choice already saved is left as it is.
INSERT OR IGNORE INTO profile (key, value)
SELECT 'coach_enabled', 'on'
WHERE EXISTS (SELECT 1 FROM sessions)
   OR EXISTS (SELECT 1 FROM checkins)
   OR EXISTS (SELECT 1 FROM hang_logs)
   OR EXISTS (SELECT 1 FROM injuries)
   OR EXISTS (SELECT 1 FROM plan)
   OR EXISTS (SELECT 1 FROM benchmarks)
   OR EXISTS (SELECT 1 FROM coach_notes)
   OR EXISTS (SELECT 1 FROM climber_notes)
   OR EXISTS (SELECT 1 FROM app_feedback)
   OR EXISTS (SELECT 1 FROM profile WHERE key != 'timezone');
