import { describe, expect, it } from "vitest";
import { NO_FILTER, filterFeedback, highlightPieces } from "./feedbackFilter";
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
