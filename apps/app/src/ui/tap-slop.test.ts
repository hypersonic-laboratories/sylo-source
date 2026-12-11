import { describe, expect, it } from "vitest";
import { isSwipe, TAP_SLOP } from "./tap-slop.ts";

describe("a tap or a swipe", () => {
  const down = { x: 200, y: 600 };

  it("is a tap while the finger stays within the touch slop", () => {
    expect(isSwipe(down, down)).toBe(false);
    expect(isSwipe(down, { x: 204, y: 603 })).toBe(false);
    expect(isSwipe(down, { x: 200 + TAP_SLOP, y: 600 })).toBe(false);
  });

  it("is a swipe past the slop, in any direction", () => {
    expect(isSwipe(down, { x: 200, y: 600 - TAP_SLOP - 1 })).toBe(true);
    expect(isSwipe(down, { x: 200, y: 900 })).toBe(true);
    expect(isSwipe(down, { x: 100, y: 604 })).toBe(true);
    expect(isSwipe(down, { x: 208, y: 608 })).toBe(true);
  });

  it("takes the slop as an argument", () => {
    expect(isSwipe(down, { x: 220, y: 600 }, 24)).toBe(false);
  });
});
