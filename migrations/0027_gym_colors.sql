-- A colour per gym and outdoor location, kept so it stays the same over time (#157). `slot` is a palette position,
-- not a colour value: the app picks the light or dark step of it. Gyms and locations are separate lists (#120), so
-- the key has the outdoor flag, and the name is stored in its comparison form (case, accents and spacing ignored).
CREATE TABLE gym_colors (
  outdoor INTEGER NOT NULL,
  gym_key TEXT NOT NULL,
  slot INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%SZ', 'now')),
  user_id INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (user_id, outdoor, gym_key)
);
