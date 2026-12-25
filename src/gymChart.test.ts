import { describe, expect, it } from "vitest";
import { gymWeeks, swatchClass } from "./gymChart";

// Made-up places and dates; 2031-03-03 is a Monday.
const s = (date: string, duration_min: number, gym: string | null, outdoor = 0) => ({ date, duration_min, gym, outdoor, type: "boulder", rpe: 5 });
const colors = [
  { outdoor: 0, gym_key: "granite loft", slot: 1 },
  { outdoor: 0, gym_key: "boulder barn", slot: 0 },
  { outdoor: 1, gym_key: "boulder barn", slot: 2 },
];

describe("#157 weekly time per gym", () => {
  it("adds up minutes per place and week, in slot order, with placeless time last", () => {
    const out = gymWeeks(
      [
        s("2031-03-03", 60, null),
        s("2031-03-04", 90, "Granite Loft"),
        s("2031-03-05", 30, "granite  loft"),
        s("2031-03-09", 45, "Boulder Barn"),
        s("2031-03-10", 120, "Boulder Barn", 1),
        s("2031-02-01", 500, "Old Hall"), // outside the weeks shown
      ],
      ["2031-03-03", "2031-03-10"],
      colors,
    );
    expect(out.places.map((p) => [p.label, p.slot])).toEqual([
      ["Boulder Barn", 0],
      ["Granite Loft", 1],
      ["Boulder Barn (outdoor)", 2],
      ["No gym or crag", null],
    ]);
    expect(out.weeks).toEqual([{ none: 60, "0:granite loft": 120, "0:boulder barn": 45 }, { "1:boulder barn": 120 }]);
  });

  it("draws a place without a stored colour neutral", () => {
    expect(gymWeeks([s("2031-03-03", 60, "New Wall")], ["2031-03-03"], []).places).toEqual([{ id: "0:new wall", label: "New Wall", slot: null }]);
  });

  it("gives the first 24 slots distinct looks", () => {
    expect(new Set(Array.from({ length: 24 }, (_, i) => swatchClass(i))).size).toBe(24);
    expect([swatchClass(0), swatchClass(8), swatchClass(17), swatchClass(null)]).toEqual(["gym-1", "gym-1 gym-stripes", "gym-2 gym-bars", "gym-none"]);
  });
});
