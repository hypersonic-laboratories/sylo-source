import { describe, expect, it } from "vitest";

import { nav } from "@/design/tokens";

import { capsuleMax, DIVIDER_W, fitsAside } from "./bar-size";

describe("the bar's width", () => {
  it("sizes the capsule to its apps, with the divider when the slot has one", () => {
    expect(capsuleMax(5)).toBe(nav.pad * 2 + 5 * nav.slot);
    expect(capsuleMax(6, true)).toBe(nav.pad * 2 + 6 * nav.slot + DIVIDER_W);
  });

  it("draws the panel's ☰ only where the strip beside the panel holds it", () => {
    const need = nav.circle + 2 * nav.side;
    expect(fitsAside(300 + need, 300)).toBe(true);
    expect(fitsAside(300 + need - 1, 300)).toBe(false);
    expect(fitsAside(390, 300)).toBe(true);
    // 320 and 360 wide windows: the strip would run off the edge
    expect(fitsAside(320, 300)).toBe(false);
    expect(fitsAside(360, 300)).toBe(false);
  });
});
