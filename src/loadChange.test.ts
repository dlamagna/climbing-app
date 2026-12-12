import { describe, expect, it } from "vitest";
import { changeLabel, loadChange, pctChange } from "./loadChange";

describe("loadChange", () => {
  it("signs and tones the change", () => {
    expect(loadChange(25)).toEqual({ text: "+25%", tone: "up" });
    expect(loadChange(-10)).toEqual({ text: "-10%", tone: "down" });
    expect(loadChange(0)).toEqual({ text: "0%", tone: "flat" });
    expect(loadChange(0.4)).toEqual({ text: "0%", tone: "flat" });
  });
  it("is null with nothing to show", () => {
    expect(loadChange(null)).toBeNull();
    expect(loadChange(undefined)).toBeNull();
    expect(changeLabel(null, "previous week")).toBeNull();
  });
  it("labels what it compares with", () => {
    expect(changeLabel(30, "4-week average")).toBe("+30% vs 4-week average");
  });
  it("computes % change, null without a previous value", () => {
    expect(pctChange(150, 100)).toBe(50);
    expect(pctChange(50, 100)).toBe(-50);
    expect(pctChange(50, 0)).toBeNull();
  });
});
