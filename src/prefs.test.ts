import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { coachInMore, setCoachInMore } from "./prefs";

beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
  vi.stubGlobal("window", new EventTarget());
});
afterEach(() => vi.unstubAllGlobals());

describe("where Coach lives", () => {
  it("is under More until moved", () => {
    expect(coachInMore()).toBe(true);
  });

  it("remembers the switch in both directions", () => {
    setCoachInMore(false);
    expect(coachInMore()).toBe(false);
    setCoachInMore(true);
    expect(coachInMore()).toBe(true);
  });
});
