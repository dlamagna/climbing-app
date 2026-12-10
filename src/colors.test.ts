import { describe, expect, it } from "vitest";
import { COLORS_KEY, NO_COLORS, applyColors, colorProblem, contrast, getColors, setColors, textOn } from "./colors";

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};

describe("contrast", () => {
  it("is 21 for black on white and 1 for the same colour", () => {
    expect(contrast("#000000", "#ffffff")).toBeCloseTo(21, 0);
    expect(contrast("#336699", "#336699")).toBeCloseTo(1, 5);
  });
  it("picks light text on dark and dark text on light", () => {
    expect(textOn("#101216")).toBe("#f1f0ec");
    expect(textOn("#f4f3ef")).toBe("#15161a");
  });
});

describe("colorProblem", () => {
  it("accepts dark or light backgrounds with a distinct accent", () => {
    expect(colorProblem({ bg: "#101216", accent: "#ff8a4c" }, "#101216")).toBeNull();
    expect(colorProblem({ bg: "#f4f3ef", accent: "#c0392b" }, "#101216")).toBeNull();
    expect(colorProblem(NO_COLORS, "#101216")).toBeNull();
  });
  it("rejects a mid-tone background that no text colour reads well on", () => {
    expect(colorProblem({ bg: "#787878", accent: null }, "#101216")).toMatch(/background/);
  });
  it("rejects an accent too close to the background, using the theme background when none is set", () => {
    expect(colorProblem({ bg: "#202020", accent: "#252525" }, "#101216")).toMatch(/highlight/);
    expect(colorProblem({ bg: null, accent: "#111111" }, "#101216")).toMatch(/highlight/);
  });
});

describe("storage", () => {
  it("round-trips, forgets when reset, and ignores bad values", () => {
    const store = memory();
    setColors({ bg: "#112233", accent: "#ffaa00" }, store);
    expect(getColors(store)).toEqual({ bg: "#112233", accent: "#ffaa00" });
    setColors(NO_COLORS, store);
    expect(store.getItem(COLORS_KEY)).toBeNull();
    store.setItem(COLORS_KEY, JSON.stringify({ bg: "red", accent: "url(x)" }));
    expect(getColors(store)).toEqual(NO_COLORS);
    store.setItem(COLORS_KEY, "not json");
    expect(getColors(store)).toEqual(NO_COLORS);
    expect(getColors(null)).toEqual(NO_COLORS);
  });
});

describe("applyColors", () => {
  it("sets and then clears the custom properties", () => {
    const props: Record<string, string> = {};
    const doc = {
      documentElement: {
        style: { setProperty: (k: string, v: string) => (props[k] = v), removeProperty: (k: string) => delete props[k] },
      },
      querySelector: () => null,
    } as unknown as Document;
    applyColors({ bg: "#112233", accent: "#ffaa00" }, doc);
    expect(props["--bg"]).toBe("#112233");
    expect(props["--accent"]).toBe("#ffaa00");
    expect(props["--accent-ink"]).toBe("#15161a");
    expect(props["--text"]).toBe("#f1f0ec");
    applyColors(NO_COLORS, doc);
    expect(props).toEqual({});
  });
});
