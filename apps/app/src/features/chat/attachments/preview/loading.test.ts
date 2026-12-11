import { describe, expect, it } from "vitest";
import { BAR_FLOOR, barFill, fractionOf, percentOf, SETTLE_MS } from "./loading";

describe("how far a file has come", () => {
  it("is the share of its bytes, and nothing while its size is not known", () => {
    expect(fractionOf(0, 30_000_000)).toBe(0);
    expect(fractionOf(7_500_000, 30_000_000)).toBe(0.25);
    expect(fractionOf(40, 30)).toBe(1);
    expect(fractionOf(5, 0)).toBeUndefined();
    expect(fractionOf(Number.NaN, 10)).toBeUndefined();
  });

  it("draws the bar from a sliver and says whole percents", () => {
    expect(barFill(0)).toBe(BAR_FLOOR);
    expect(barFill(0.5)).toBe(0.5);
    expect(barFill(2)).toBe(1);
    expect(percentOf(0.256)).toBe(26);
  });

  it("waits a moment before it draws any placeholder, so a file that comes at once shows none", () => {
    expect(SETTLE_MS).toBeGreaterThanOrEqual(100);
    expect(SETTLE_MS).toBeLessThanOrEqual(250);
  });
});
