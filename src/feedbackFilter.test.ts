import { describe, expect, it } from "vitest";
import { NO_FILTER, filterFeedback, highlightPieces, paginate } from "./feedbackFilter";
import type { AppFeedback } from "./types";

// Made-up sample data only.
const item = (text: string, priority: AppFeedback["priority"], status: AppFeedback["status"]) => ({ text, priority, status });
const items = [
  item("The timer beep is too quiet", "P1", "new"),
  item("Add a dark mode", "P2", "filed"),
  item("Crash when saving a session", "P0", "filed"),
  item("Timer: allow longer rests", null, "declined"),
];

describe("filterFeedback", () => {
  it("returns everything with no filter", () => {
    expect(filterFeedback(items, NO_FILTER)).toHaveLength(4);
  });

  it("filters by priority and by status", () => {
    expect(filterFeedback(items, { ...NO_FILTER, priority: "P0" }).map((i) => i.text)).toEqual(["Crash when saving a session"]);
    expect(filterFeedback(items, { ...NO_FILTER, status: "filed" })).toHaveLength(2);
    expect(filterFeedback(items, { ...NO_FILTER, priority: "P2", status: "filed" })).toHaveLength(1);
    expect(filterFeedback(items, { ...NO_FILTER, priority: "P0", status: "new" })).toHaveLength(0);
  });

  it("searches words case-insensitively, all words required", () => {
    expect(filterFeedback(items, { ...NO_FILTER, query: "TIMER" })).toHaveLength(2);
    expect(filterFeedback(items, { ...NO_FILTER, query: "timer quiet" })).toHaveLength(1);
    expect(filterFeedback(items, { ...NO_FILTER, query: "  " })).toHaveLength(4);
    expect(filterFeedback(items, { ...NO_FILTER, query: "nothing like this" })).toHaveLength(0);
  });

  it("combines search with filters", () => {
    expect(filterFeedback(items, { priority: "P1", status: null, query: "timer" })).toHaveLength(1);
  });
});

describe("highlightPieces", () => {
  it("marks every occurrence of each word, keeping the original case", () => {
    expect(highlightPieces("Timer beep, timer rests", "timer")).toEqual([
      { text: "Timer", match: true },
      { text: " beep, ", match: false },
      { text: "timer", match: true },
      { text: " rests", match: false },
    ]);
  });

  it("handles several words and regex characters safely", () => {
    const pieces = highlightPieces("Cost (v2) is $5", "(v2) $5");
    expect(pieces.filter((p) => p.match).map((p) => p.text)).toEqual(["(v2)", "$5"]);
  });

  it("returns the whole text when there is nothing to match", () => {
    expect(highlightPieces("hello", "")).toEqual([{ text: "hello", match: false }]);
    expect(highlightPieces("hello", "zzz")).toEqual([{ text: "hello", match: false }]);
  });
});

describe("paginate", () => {
  const list = Array.from({ length: 23 }, (_, i) => i);
  it("returns 10 per page with the page count", () => {
    expect(paginate(list, 1)).toMatchObject({ page: 1, pages: 3, items: list.slice(0, 10) });
    expect(paginate(list, 3).items).toEqual([20, 21, 22]);
  });
  it("clamps out-of-range pages and handles an empty list", () => {
    expect(paginate(list, 9).page).toBe(3);
    expect(paginate(list, 0).page).toBe(1);
    expect(paginate([], 4)).toEqual({ items: [], page: 1, pages: 1 });
  });
  it("exactly one full page is one page", () => {
    expect(paginate(list.slice(0, 10), 1).pages).toBe(1);
  });
});
