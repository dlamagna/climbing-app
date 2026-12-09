import { describe, expect, it } from "vitest";
import { THEME_KEY, applyTheme, getTheme, setTheme } from "./theme";

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};

describe("theme storage", () => {
  it("defaults to following the phone", () => {
    expect(getTheme(memory())).toBe("system");
    expect(getTheme(null)).toBe("system");
  });

  it("remembers a chosen theme and forgets it when set back to the phone setting", () => {
    const store = memory();
    setTheme("light", store);
    expect(getTheme(store)).toBe("light");
    setTheme("system", store);
    expect(store.getItem(THEME_KEY)).toBeNull();
  });

  it("ignores an unknown stored value", () => {
    const store = memory();
    store.setItem(THEME_KEY, "purple");
    expect(getTheme(store)).toBe("system");
  });

  it("survives storage that throws", () => {
    const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } };
    expect(getTheme(broken)).toBe("system");
    expect(() => setTheme("dark", broken)).not.toThrow();
  });
});

describe("applyTheme", () => {
  const fakeDoc = () => {
    const attrs: Record<string, string> = {};
    const meta: Record<string, string> = {};
    const doc = {
      documentElement: { setAttribute: (k: string, v: string) => (attrs[k] = v), removeAttribute: (k: string) => delete attrs[k] },
      querySelector: () => ({ setAttribute: (k: string, v: string) => (meta[k] = v) }),
    };
    return { doc: doc as unknown as Document, attrs, meta };
  };

  it("sets data-theme and the browser bar colour for a forced theme", () => {
    const { doc, attrs, meta } = fakeDoc();
    applyTheme("light", doc);
    expect(attrs["data-theme"]).toBe("light");
    expect(meta.content).toBe("#f4f3ef");
    applyTheme("dark", doc);
    expect(attrs["data-theme"]).toBe("dark");
    expect(meta.content).toBe("#101216");
  });

  it("removes data-theme to follow the phone", () => {
    const { doc, attrs } = fakeDoc();
    applyTheme("dark", doc);
    applyTheme("system", doc);
    expect(attrs["data-theme"]).toBeUndefined();
  });
});
