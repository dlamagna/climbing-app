import { describe, expect, it } from "vitest";
import { aboutLine } from "./about";

describe("#186 the build line", () => {
  it("#186 shows the deployed commit's time, and the copy's id on an added instance", () => {
    expect(aboutLine({ deployed_epoch: 1_930_000_000, instance: null })).toBe("Version of 2031-02-27 23:06 UTC");
    expect(aboutLine({ deployed_epoch: 1_930_000_000, instance: "u2" })).toBe("Version of 2031-02-27 23:06 UTC · copy u2");
    expect(aboutLine({ deployed_epoch: null, instance: "u2" })).toBe("copy u2");
  });

  it("#186 says nothing when there is nothing to show", () => {
    expect(aboutLine(null)).toBeNull();
    expect(aboutLine({ deployed_epoch: null, instance: null })).toBeNull();
  });
});
