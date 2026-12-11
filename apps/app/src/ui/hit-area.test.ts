import { describe, expect, it } from "vitest";
import { layout } from "../design/tokens.ts";
import { CHIP_HEIGHT, CHIP_REACH, CITE_HIT, HIT_TARGET, inlineHit, MIN_TARGET, ROW_TARGET, slopToReach } from "./hit-area.ts";

describe("slopToReach", () => {
  it("takes a small control to the least target on each side", () => {
    expect(slopToReach(16)).toBe(9);
    expect(16 + 2 * slopToReach(16)).toBeGreaterThanOrEqual(MIN_TARGET);
  });

  it("rounds up, so an odd gap never leaves the target a point short", () => {
    expect(slopToReach(17)).toBe(9);
    expect(17 + 2 * slopToReach(17)).toBeGreaterThanOrEqual(MIN_TARGET);
  });

  it("reaches no further for a control already big enough", () => {
    expect(slopToReach(34)).toBe(0);
    expect(slopToReach(50)).toBe(0);
  });

  it("takes another target where a screen asks for the app's 44", () => {
    expect(slopToReach(16, 44)).toBe(14);
  });
});

describe("inlineHit", () => {
  it("pads an inline link to the target each way and takes its sides back, so nothing moves", () => {
    const hit = inlineHit(17, 14);
    expect(17 + 2 * hit.paddingHorizontal).toBeGreaterThanOrEqual(MIN_TARGET);
    expect(14 + 2 * hit.paddingVertical).toBeGreaterThanOrEqual(MIN_TARGET);
    expect(hit.marginHorizontal).toBe(-hit.paddingHorizontal);
  });

  it("is the citation's reach", () => {
    expect(CITE_HIT).toEqual({ paddingVertical: 11, paddingHorizontal: 9, marginHorizontal: -9 });
  });
});

describe("ROW_TARGET", () => {
  it("is the 48 a whole row is to press, taller than the app's 44", () => {
    expect(ROW_TARGET).toBe(48);
  });
});

describe("CHIP_REACH", () => {
  it("makes a chip's own box at least the row target to press, above and below the pill it draws", () => {
    expect(CHIP_REACH).toBe(6);
    expect(CHIP_HEIGHT + 2 * CHIP_REACH).toBeGreaterThanOrEqual(ROW_TARGET);
  });
});

describe("HIT_TARGET", () => {
  it("is the app's 44 (layout.hit): the one floor for a control on a calls surface, never a second literal", () => {
    expect(HIT_TARGET).toBe(layout.hit);
    expect(HIT_TARGET).toBe(44);
    expect(HIT_TARGET).toBeGreaterThan(MIN_TARGET);
  });
});
