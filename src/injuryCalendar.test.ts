import { describe, expect, it } from "vitest";
import { injuriesByDay } from "./injuryCalendar";
import type { Injury } from "./types";

// Made-up sample data only.
const inj = (id: number, started_on: string, resolved_on: string | null, updates: Injury["updates"] = []): Injury => ({
  id, body_part: "Finger", side: null, description: null, started_on, resolved_on, updates,
});
const upd = (date: string, pain: number) => ({ date, pain, trend: null, stiffness: null, red_flags: null, note: null });

describe("injuriesByDay", () => {
  it("marks every day from start to healed date, inclusive", () => {
    const days = injuriesByDay([inj(1, "2026-03-05", "2026-03-07")], "2026-03", "2026-03-20");
    expect(Object.keys(days)).toEqual(["2026-03-05", "2026-03-06", "2026-03-07"]);
  });

  it("keeps an active injury going up to today, not into the future", () => {
    const days = injuriesByDay([inj(1, "2026-03-18", null)], "2026-03", "2026-03-20");
    expect(Object.keys(days)).toEqual(["2026-03-18", "2026-03-19", "2026-03-20"]);
  });

  it("clips injuries that span months to the month shown", () => {
    const list = [inj(1, "2026-02-27", "2026-03-02")];
    expect(Object.keys(injuriesByDay(list, "2026-03", "2026-03-20"))).toEqual(["2026-03-01", "2026-03-02"]);
    expect(Object.keys(injuriesByDay(list, "2026-02", "2026-03-20"))).toEqual(["2026-02-27", "2026-02-28"]);
  });

  it("lists daily pain scores on their day", () => {
    const i = inj(1, "2026-03-05", null, [upd("2026-03-06", 4), upd("2026-02-28", 2)]);
    const days = injuriesByDay([i], "2026-03", "2026-03-08");
    expect(days["2026-03-06"].pain).toEqual([{ injury: i, pain: 4 }]);
    expect(days["2026-03-05"].pain).toEqual([]);
  });

  it("is empty for a month with no injuries", () => {
    expect(injuriesByDay([inj(1, "2026-01-05", "2026-01-09")], "2026-03", "2026-03-20")).toEqual({});
  });
});
