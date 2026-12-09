// Colour theme: follow the phone (default), or force dark or light. The choice is remembered in
// localStorage and applied before the first render, so the app never flashes the wrong colours.

export type Theme = "system" | "dark" | "light";
export const THEMES: { value: Theme; label: string }[] = [
  { value: "system", label: "Phone setting" },
  { value: "dark", label: "Dark" },
  { value: "light", label: "Light" },
];

export const THEME_KEY = "climb.theme";
const BARS: Record<Exclude<Theme, "system">, string> = { dark: "#101216", light: "#f4f3ef" };

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const isTheme = (v: unknown): v is Theme => v === "system" || v === "dark" || v === "light";

// Storage can throw (private mode, blocked site data): fall back to following the phone.
export function getTheme(store: Store | null = safeStore()): Theme {
  try {
    const v = store?.getItem(THEME_KEY);
    return isTheme(v) ? v : "system";
  } catch {
    return "system";
  }
}

export function setTheme(theme: Theme, store: Store | null = safeStore()) {
  try {
    if (theme === "system") store?.removeItem(THEME_KEY);
    else store?.setItem(THEME_KEY, theme);
  } catch {
    // ignore
  }
}

// Sets data-theme on <html> (none = follow the phone) and tints the browser bar to match.
export function applyTheme(theme: Theme, doc: Document = document) {
  const root = doc.documentElement;
  if (theme === "system") root.removeAttribute("data-theme");
  else root.setAttribute("data-theme", theme);
  const meta = doc.querySelector('meta[name="theme-color"]');
  if (theme === "system") {
    const light = typeof matchMedia === "function" && matchMedia("(prefers-color-scheme: light)").matches;
    meta?.setAttribute("content", BARS[light ? "light" : "dark"]);
  } else meta?.setAttribute("content", BARS[theme]);
}

function safeStore(): Store | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}
