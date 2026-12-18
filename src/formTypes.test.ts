import { describe, expect, it } from "vitest";
import { SESSION_TYPES, formTypes } from "./types";

describe("log form types (#174)", () => {
  it("offers climbing types only", () => {
    expect(formTypes().map((t) => t.value)).toEqual(["boulder", "board", "lead", "toprope"]);
  });
  it("keeps the type of an existing session selectable when editing", () => {
    expect(formTypes(["endurance"]).map((t) => t.value)).toContain("endurance");
  });
  it("keeps every type labelled for history", () => {
    expect(SESSION_TYPES.find((t) => t.value === "endurance")?.label).toBe("Endurance");
  });
});
