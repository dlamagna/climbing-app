import { beforeEach, describe, expect, it } from "vitest";
import { clearViews, hasViews, loadView, resetViews, saveScroll, saveView, savedScroll } from "./viewState";

describe("view state", () => {
  beforeEach(resetViews);

  it("returns the initial value until something is saved", () => {
    expect(loadView("p.tab", "a")).toBe("a");
    saveView("p.tab", "b");
    expect(loadView("p.tab", "a")).toBe("b");
  });

  it("keeps falsy values such as 0 and false", () => {
    saveView("p.n", 0);
    saveView("p.f", false);
    expect(loadView("p.n", 5)).toBe(0);
    expect(loadView("p.f", true)).toBe(false);
  });

  it("clears one form's draft and leaves the others", () => {
    saveView("log.new.notes", "made up note");
    saveView("log.edit.1.notes", "another");
    expect(hasViews("log.new.")).toBe(true);
    clearViews("log.new.");
    expect(hasViews("log.new.")).toBe(false);
    expect(loadView("log.new.notes", "")).toBe("");
    expect(loadView("log.edit.1.notes", "")).toBe("another");
  });

  it("remembers scroll per page, 0 by default", () => {
    expect(savedScroll("history")).toBe(0);
    saveScroll("history", 420);
    expect(savedScroll("history")).toBe(420);
    expect(savedScroll("coach")).toBe(0);
  });
});
