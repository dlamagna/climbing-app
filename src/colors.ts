// Custom background and highlight (accent) colours (#135), on top of the dark/light theme. Remembered in
// localStorage, applied as inline custom properties on <html>. Pure helpers are unit tested in colors.test.ts.

export interface CustomColors {
  bg: string | null; // #rrggbb
  accent: string | null; // #rrggbb
}

export const NO_COLORS: CustomColors = { bg: null, accent: null };
export const COLORS_KEY = "climb.colors";
export const MIN_TEXT_CONTRAST = 4.5; // body text on the background
export const MIN_ACCENT_CONTRAST = 3; // the highlight against the background (large text / UI parts)

const DARK_TEXT = "#15161a";
const LIGHT_TEXT = "#f1f0ec";
const HEX = /^#[0-9a-f]{6}$/i;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

// WCAG relative luminance and contrast ratio.
export function luminance(hex: string): number {
  const [r, g, b] = rgb(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

// The readable text colour for a background: whichever of the two theme text colours contrasts more.
export const textOn = (bg: string) => (contrast(bg, LIGHT_TEXT) >= contrast(bg, DARK_TEXT) ? LIGHT_TEXT : DARK_TEXT);

// null = fine, else why the pair is not allowed. `bg` falls back to the theme's own background when unset
// (pass it so an accent can be checked against what is really shown).
export function colorProblem(c: CustomColors, themeBg: string): string | null {
  const bg = c.bg ?? themeBg;
  if (c.bg && contrast(c.bg, textOn(c.bg)) < MIN_TEXT_CONTRAST) return "That background is too mid-toned for readable text. Pick a darker or lighter one.";
  if (c.accent && contrast(c.accent, bg) < MIN_ACCENT_CONTRAST) return "The highlight is too close to the background colour. Pick one that stands out more.";
  return null;
}

const isHex = (v: unknown): v is string => typeof v === "string" && HEX.test(v);

export function getColors(store: Store | null = safeStore()): CustomColors {
  try {
    const raw = store?.getItem(COLORS_KEY);
    const v = raw ? JSON.parse(raw) : null;
    return { bg: isHex(v?.bg) ? v.bg.toLowerCase() : null, accent: isHex(v?.accent) ? v.accent.toLowerCase() : null };
  } catch {
    return NO_COLORS;
  }
}

export function setColors(c: CustomColors, store: Store | null = safeStore()) {
  try {
    if (!c.bg && !c.accent) store?.removeItem(COLORS_KEY);
    else store?.setItem(COLORS_KEY, JSON.stringify(c));
  } catch {
    // ignore
  }
}

const BG_VARS = ["--bg", "--surface", "--surface-2", "--border", "--text", "--muted"];
const ACCENT_VARS = ["--accent", "--accent-ink"];

// Sets (or clears) the inline overrides. Surfaces and borders are mixed from the background and the text colour.
export function applyColors(c: CustomColors, doc: Document = document) {
  const style = doc.documentElement.style;
  for (const v of [...BG_VARS, ...ACCENT_VARS]) style.removeProperty(v);
  if (c.bg) {
    const text = textOn(c.bg);
    const dark = text === LIGHT_TEXT;
    style.setProperty("color-scheme", dark ? "dark" : "light");
    style.setProperty("--bg", c.bg);
    style.setProperty("--text", text);
    style.setProperty("--surface", `color-mix(in srgb, ${c.bg}, ${text} 6%)`);
    style.setProperty("--surface-2", `color-mix(in srgb, ${c.bg}, ${text} 12%)`);
    style.setProperty("--border", `color-mix(in srgb, ${c.bg}, ${text} 20%)`);
    style.setProperty("--muted", `color-mix(in srgb, ${c.bg}, ${text} 62%)`);
    doc.querySelector('meta[name="theme-color"]')?.setAttribute("content", c.bg);
  } else style.removeProperty("color-scheme");
  if (c.accent) {
    style.setProperty("--accent", c.accent);
    style.setProperty("--accent-ink", textOn(c.accent));
  }
}

function safeStore(): Store | null {
  try {
    return localStorage;
  } catch {
    return null;
  }
}
