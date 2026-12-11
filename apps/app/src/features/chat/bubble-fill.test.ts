import { describe, expect, it } from "vitest";

import { BUBBLE_GROW_MS, BUBBLE_SETTLE_MS, drawnSize, easesFromDots } from "./bubble-fill";

const dots = { width: 72, height: 40 };

describe("easesFromDots", () => {
  it("eases only where the dots' bubble was larger than the first words", () => {
    expect(easesFromDots({ from: dots, box: { width: 40, height: 40 }, reduced: false })).toBe(true);
  });

  it("has nothing to ease when the words are already as large or larger: the box is the bubble", () => {
    expect(easesFromDots({ from: dots, box: { width: 200, height: 40 }, reduced: false })).toBe(false);
    expect(easesFromDots({ from: dots, box: { width: 72.3, height: 62 }, reduced: false })).toBe(false);
  });

  it("never eases with no dots to come from, or under Reduce Motion", () => {
    expect(easesFromDots({ from: undefined, box: { width: 40, height: 40 }, reduced: false })).toBe(false);
    expect(easesFromDots({ from: dots, box: { width: 40, height: 40 }, reduced: true })).toBe(false);
  });
});

describe("drawnSize", () => {
  it("is never smaller than the box, in either direction", () => {
    expect(drawnSize({ width: 72, height: 40 }, { width: 120, height: 62 })).toEqual({ width: 120, height: 62 });
    expect(drawnSize({ width: 72, height: 40 }, { width: 40, height: 62 })).toEqual({ width: 72, height: 62 });
  });

  it("keeps the larger eased size while it shrinks into the box", () => {
    expect(drawnSize({ width: 60, height: 40 }, { width: 40, height: 40 })).toEqual({ width: 60, height: 40 });
  });
});

describe("the layer's life", () => {
  it("outlasts its movement, so it never cuts the movement short", () => {
    expect(BUBBLE_SETTLE_MS).toBeGreaterThan(BUBBLE_GROW_MS);
  });

  it("is short: tens-per-day motion stays within 250 ms", () => {
    expect(BUBBLE_SETTLE_MS).toBeLessThanOrEqual(250);
  });
});
