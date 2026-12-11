import { describe, expect, it } from "vitest";

import { isLargeScreen, turnRule, usesRail } from "./screen-size.ts";

describe("isLargeScreen", () => {
  it("keeps a phone small, however it is held", () => {
    expect(isLargeScreen(412, 915)).toBe(false);
    expect(isLargeScreen(915, 412)).toBe(false);
  });

  it("treats a folded foldable's cover screen as a phone", () => {
    expect(isLargeScreen(360, 800)).toBe(false);
  });

  it("treats an unfolded foldable and a tablet as large, in either orientation", () => {
    expect(isLargeScreen(673, 841)).toBe(true);
    expect(isLargeScreen(841, 673)).toBe(true);
    expect(isLargeScreen(800, 1280)).toBe(true);
  });

  it("cuts at 600dp on the short side", () => {
    expect(isLargeScreen(599, 1200)).toBe(false);
    expect(isLargeScreen(600, 1200)).toBe(true);
  });
});

describe("turnRule", () => {
  it("keeps a phone upright unless a screen that wants the long side is open", () => {
    expect(turnRule(false, false)).toBe("upright");
    expect(turnRule(false, true)).toBe("sensor");
  });

  it("leaves a tablet or an unfolded foldable free to turn, open screens or not", () => {
    expect(turnRule(true, false)).toBe("free");
    expect(turnRule(true, true)).toBe("free");
  });

  it("holds the open viewer's rule through a fold: folded under an open viewer is a phone that may turn, not one locked upright", () => {
    // unfolded (large) with the viewer open, then folded (not large), then unfolded again
    expect([true, false, true].map((large) => turnRule(large, true))).toEqual(["free", "sensor", "free"]);
  });
});

describe("usesRail", () => {
  it("is a phone turned on its side", () => {
    expect(usesRail(false, 844, 390)).toBe(true);
    expect(usesRail(false, 390, 844)).toBe(false);
  });

  it("is never a tablet or an unfolded foldable, which keep the layout they have upright", () => {
    expect(usesRail(true, 1024, 768)).toBe(false);
    expect(usesRail(true, 841, 673)).toBe(false);
  });
});
