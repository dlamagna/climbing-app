import { describe, expect, it } from "vitest";
import { groupDates } from "./historyGroups";

describe("groupDates (#171)", () => {
  const today = "2026-12-18";
  it("keeps the current month ungrouped and collapses earlier months of the year", () => {
    const g = groupDates(["2026-11-30", "2026-12-18", "2026-12-02", "2026-11-05", "2026-10-31"], today);
    expect(g.map((x) => [x.key, x.kind, x.dates])).toEqual([
      ["recent", "recent", ["2026-12-18", "2026-12-02"]],
      ["2026-11", "month", ["2026-11-30", "2026-11-05"]],
      ["2026-10", "month", ["2026-10-31"]],
    ]);
    expect(g[1].label).toBe("November");
  });
  it("groups days from before this year by year", () => {
    const g = groupDates(["2025-12-31", "2025-01-01", "2024-06-10", "2026-01-02"], today);
    expect(g.map((x) => [x.key, x.kind, x.label])).toEqual([
      ["2026-01", "month", "January"],
      ["2025", "year", "2025"],
      ["2024", "year", "2024"],
    ]);
    expect(g[1].dates).toEqual(["2025-12-31", "2025-01-01"]);
  });
  it("handles no dates and duplicates", () => {
    expect(groupDates([], today)).toEqual([]);
    expect(groupDates(["2026-12-01", "2026-12-01"], today)[0].dates).toEqual(["2026-12-01"]);
  });
});
