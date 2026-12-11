import { describe, expect, it } from "vitest";

import { LAND_CAP_MS, startsAtOnce } from "./landing.ts";

describe("when the intro's script starts", () => {
  it("waits for the stack's fade on a phone that came from signing in: the mark opens on a page that is there", () => {
    expect(startsAtOnce("ios", false)).toBe(false);
    expect(startsAtOnce("android", false)).toBe(false);
  });

  it("starts at once where nothing fades: the app opened on it, or the web, whose stack draws no transition", () => {
    expect(startsAtOnce("ios", true)).toBe(true);
    expect(startsAtOnce("web", false)).toBe(true);
  });

  it("never waits long: past the stack's 350 ms fade, and under a second", () => {
    expect(LAND_CAP_MS).toBeGreaterThan(350);
    expect(LAND_CAP_MS).toBeLessThan(1000);
  });
});
