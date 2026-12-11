import { describe, expect, it } from "vitest";
import { layerOrigin } from "./origin";

describe("layerOrigin", () => {
  it("gives phones points, so a half-unit pivot never reaches React Native's whole-number parser", () => {
    // The thinking dots turn about x = 141 + 8i: 70.5% of the box, which iOS read as 0, 5% and a z of 16%.
    expect(layerOrigin([141, 32], 100, "ios")).toEqual([70.5, 16, 0]);
    expect(layerOrigin([67, 126], 200, "android")).toEqual([67, 126, 0]);
    for (const value of layerOrigin([133, 126], 96, "ios")) {
      expect(typeof value).toBe("number");
    }
  });

  it("keeps the web's exact percentages, which browsers parse whole", () => {
    expect(layerOrigin([141, 32], 100, "web")).toBe("70.5% 16%");
    expect(layerOrigin([100, 186], 240, "web")).toBe("50% 93%");
  });
});
