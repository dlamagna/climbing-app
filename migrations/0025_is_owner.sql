-- Shared database, owner role (#210): one owner, everyone else a member. Additive only. Existing rows keep
-- working: user 1 is the owner. Nothing reads the column yet; the per-request user arrives with per-user tokens.
ALTER TABLE users ADD COLUMN is_owner INTEGER NOT NULL DEFAULT 0 CHECK (is_owner IN (0, 1));
UPDATE users SET is_owner = 1 WHERE id = 1;
