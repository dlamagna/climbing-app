// Keeps each page's view state (tab, filter, page number, scroll position) while you move between
// pages, so coming back finds it as it was left (#141). Pages remount on every navigation, so the
// state lives here, in memory for the life of the app (a reload starts fresh).

const saved = new Map<string, unknown>();
const scrolls = new Map<string, number>();

export function loadView<T>(key: string, initial: T): T {
  return saved.has(key) ? (saved.get(key) as T) : initial;
}

export function saveView<T>(key: string, value: T) {
  saved.set(key, value);
}

// Unsaved form input is kept the same way, under one prefix per form.
export function hasViews(prefix: string): boolean {
  return [...saved.keys()].some((k) => k.startsWith(prefix));
}

export function clearViews(prefix: string) {
  for (const k of [...saved.keys()]) if (k.startsWith(prefix)) saved.delete(k);
}

export function saveScroll(route: string, y: number) {
  scrolls.set(route, y);
}

export function savedScroll(route: string): number {
  return scrolls.get(route) ?? 0;
}

export function resetViews() {
  saved.clear();
  scrolls.clear();
}
