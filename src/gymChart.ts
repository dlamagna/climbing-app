// Weekly chart "by gym" view (#157): each week's minutes per gym or outdoor location. Pure; drawn by
// components/GymWeekChart.tsx.
import { gymKey, normalizeGym } from "../worker/gyms";
import { addDays } from "../worker/load";
import { type MixSession, inRange } from "../worker/typeGroups";

export interface PlaceColor {
  outdoor: number;
  gym_key: string;
  slot: number;
}

export interface Place {
  id: string;
  label: string;
  slot: number | null; // null: no gym on the session, or no colour stored for it (drawn neutral)
}

export interface GymWeeks {
  places: Place[]; // places with time in these weeks, in slot order, "no place" last
  weeks: Record<string, number>[]; // per week, minutes by place id
}

// The 8 palette hues (styles.css --gym-1..8) solid, then striped two ways, so 24 places stay distinct.
export const HUES = 8;
export const swatchClass = (slot: number | null) =>
  slot === null ? "gym-none" : `gym-${(slot % HUES) + 1}${["", " gym-stripes", " gym-bars"][Math.floor(slot / HUES) % 3]}`;

export const NO_PLACE = "none";

export function gymWeeks(sessions: readonly MixSession[], weekStarts: readonly string[], colors: readonly PlaceColor[]): GymWeeks {
  const places = new Map<string, Place>();
  const placeOf = (s: MixSession) => {
    const name = normalizeGym(s.gym);
    const outdoor = s.outdoor ? 1 : 0;
    const id = name ? `${outdoor}:${gymKey(name)}` : NO_PLACE;
    if (!places.has(id)) {
      const slot = name ? (colors.find((c) => c.outdoor === outdoor && c.gym_key === gymKey(name))?.slot ?? null) : null;
      places.set(id, { id, slot, label: name ? `${name}${outdoor ? " (outdoor)" : ""}` : "No gym or crag" });
    }
    return id;
  };
  const weeks = weekStarts.map((start) => {
    const minutes: Record<string, number> = {};
    for (const s of inRange(sessions, start, addDays(start, 6))) {
      if (!s.duration_min) continue;
      const id = placeOf(s);
      minutes[id] = (minutes[id] ?? 0) + s.duration_min;
    }
    return minutes;
  });
  const rank = (p: Place) => (p.id === NO_PLACE ? Infinity : (p.slot ?? Number.MAX_SAFE_INTEGER));
  return { places: [...places.values()].sort((a, b) => rank(a) - rank(b) || a.label.localeCompare(b.label)), weeks };
}
