// Filter and keyword search for the feedback list (#129). Pure functions, unit tested in feedbackFilter.test.ts.

import type { AppFeedback, FeedbackPriority } from "./types";

export interface FeedbackFilter {
  priority: FeedbackPriority | null;
  status: AppFeedback["status"] | null;
  query: string;
}

export const NO_FILTER: FeedbackFilter = { priority: null, status: null, query: "" };

// Lower-cased words of a search box; every word must appear in the text.
export const searchWords = (query: string) => query.toLowerCase().split(/\s+/).filter(Boolean);

export function filterFeedback<T extends Pick<AppFeedback, "priority" | "status" | "text">>(items: readonly T[], f: FeedbackFilter): T[] {
  const words = searchWords(f.query);
  return items.filter((i) => {
    if (f.priority && i.priority !== f.priority) return false;
    if (f.status && i.status !== f.status) return false;
    const text = i.text.toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

export type Piece = { text: string; match: boolean };

// Splits text into pieces so the words searched for can be wrapped in <mark>. Case-insensitive; the
// original text is kept as written. No words = one unmatched piece.
export function highlightPieces(text: string, query: string): Piece[] {
  const words = [...new Set(searchWords(query))].sort((a, b) => b.length - a.length);
  if (!words.length) return [{ text, match: false }];
  const re = new RegExp(`(${words.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`, "gi");
  return text
    .split(re)
    .filter((t) => t !== "")
    .map((t) => ({ text: t, match: re.test(t) && ((re.lastIndex = 0), true) }));
}

export const FEEDBACK_PAGE_SIZE = 10;

// One page of a list (1-based). The page is clamped into range, so deleting the last item on the final
// page or narrowing a filter never leaves an empty page.
export function paginate<T>(items: readonly T[], page: number, size = FEEDBACK_PAGE_SIZE) {
  const pages = Math.max(1, Math.ceil(items.length / size));
  const current = Math.min(Math.max(1, Math.floor(page) || 1), pages);
  return { items: items.slice((current - 1) * size, current * size), page: current, pages };
}
