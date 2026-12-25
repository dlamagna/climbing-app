// The stored colour of each gym and outdoor location (#157). A place gets the next free palette slot the first time
// the History chart is loaded after a session there, and keeps it: rows are never changed or removed.
import { gymKey } from "./gyms";
import type { ScopedDb } from "./scoped";

export interface GymColor {
  outdoor: number; // 1 = an outdoor location, 0 = a gym
  gym_key: string; // gymKey(name)
  slot: number; // 0, 1, 2 ... in order of first use; the app turns it into a colour (src/gymChart.ts)
}

const placeId = (outdoor: number, key: string) => `${outdoor}:${key}`;

const stored = async (db: ScopedDb): Promise<GymColor[]> =>
  (await db.prepare("SELECT outdoor, gym_key, slot FROM gym_colors ORDER BY slot").all<GymColor>()).results;

// Every place of the user with its colour, adding the ones that have none yet in the order they were first used.
export async function gymColors(db: ScopedDb): Promise<GymColor[]> {
  const [known, used] = await Promise.all([
    stored(db),
    db
      .prepare(
        "SELECT gym, COALESCE(outdoor, 0) AS outdoor FROM sessions WHERE gym IS NOT NULL GROUP BY gym, COALESCE(outdoor, 0) ORDER BY MIN(date), MIN(id)",
      )
      .all<{ gym: string; outdoor: number }>(),
  ]);
  const have = new Set(known.map((c) => placeId(c.outdoor, c.gym_key)));
  const missing = new Map<string, { outdoor: number; key: string }>();
  for (const { gym, outdoor } of used.results) {
    const key = gymKey(gym);
    const id = placeId(outdoor, key);
    if (key && !have.has(id)) missing.set(id, { outdoor, key });
  }
  if (!missing.size) return known;
  // Rows are never deleted on their own, so their count is the next free slot. Each insert counts for itself, and a
  // request racing this one adds nothing twice.
  const insert = db.prepare(
    "INSERT INTO gym_colors (outdoor, gym_key, slot) SELECT ?, ?, COUNT(*) FROM gym_colors WHERE true ON CONFLICT (user_id, outdoor, gym_key) DO NOTHING",
  );
  try {
    await db.batch([...missing.values()].map((p) => insert.bind(p.outdoor, p.key)));
  } catch (e) {
    // History must still load (the day's write allowance may be used up); the new places are tried again next time.
    console.error("gym colours not saved", e);
    return known;
  }
  return stored(db);
}
