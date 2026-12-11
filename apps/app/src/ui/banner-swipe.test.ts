import { describe, expect, it } from "vitest";

import { bannerOffset, DISMISS_AT, DISMISS_VELOCITY, dismissesBanner, PULL } from "./banner-swipe";

describe("the banner's swipe", () => {
  it("follows a finger moving up, and a finger pulling down at a fraction", () => {
    expect(bannerOffset(-40)).toBe(-40);
    expect(bannerOffset(0)).toBe(0);
    expect(bannerOffset(100)).toBe(100 * PULL);
  });

  it("dismisses past 30 % of its height, up", () => {
    expect(dismissesBanner(-100 * DISMISS_AT - 1, 0, 100)).toBe(true);
    expect(dismissesBanner(-100 * DISMISS_AT + 1, 0, 100)).toBe(false);
    expect(dismissesBanner(-10, 0, 72)).toBe(false);
  });

  it("dismisses on a flick up, however short", () => {
    expect(dismissesBanner(-8, -DISMISS_VELOCITY - 1, 72)).toBe(true);
    expect(dismissesBanner(-8, -DISMISS_VELOCITY + 1, 72)).toBe(false);
  });

  it("never dismisses on a pull down, however fast", () => {
    expect(dismissesBanner(60, 2000, 72)).toBe(false);
  });
});
