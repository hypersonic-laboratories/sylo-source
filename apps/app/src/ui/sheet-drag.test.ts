import { describe, expect, it } from "vitest";

import { dismissesSheet, sheetOffset } from "./sheet-drag";

describe("the idea sheet's drag", () => {
  it("follows the finger down and resists going up", () => {
    expect(sheetOffset(80)).toBe(80);
    expect(sheetOffset(0)).toBe(0);
    expect(sheetOffset(-100)).toBeGreaterThan(-20);
    expect(sheetOffset(-100)).toBeLessThan(0);
  });

  it("lets go past a quarter of its height, or on a flick down, and springs back otherwise", () => {
    expect(dismissesSheet(180, 0, 600)).toBe(true);
    expect(dismissesSheet(100, 0, 600)).toBe(false);
    expect(dismissesSheet(30, 900, 600)).toBe(true);
    expect(dismissesSheet(30, 300, 600)).toBe(false);
    expect(dismissesSheet(-200, -900, 600)).toBe(false);
  });
});
