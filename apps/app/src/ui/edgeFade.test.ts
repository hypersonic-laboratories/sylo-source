import { describe, expect, it } from "vitest";
import { expectHeaderFade } from "./edgeFade.guard.ts";
import { MEASURED_SHOWS, SHOWS_OVER_TOLERANCE, SHOWS_UNDER_TOLERANCE } from "./edgeFade.measured.ts";
import { alphaAt, alphaAtPoints, drawnStops, FADE_CURVE, fadeCss, fadeGradient, fadeStops, MAX_STEP_PER_PERCENT, SAMPLES } from "./edgeFadeCurve.ts";

describe("the header fade's contract (sharp messages, one smooth gradient to the page, no blur)", () => {
  const stops = fadeStops();

  it("draws the table's own shape: the page's colour whole (alpha 1) at the top, exactly nothing at the foot", () => {
    expect(stops).toHaveLength(SAMPLES);
    expect(stops[0]).toEqual({ at: 0, alpha: 1 });
    expect(stops[stops.length - 1]).toEqual({ at: 1, alpha: 0 });
    for (const s of stops) {
      expect(s.alpha).toBeGreaterThanOrEqual(0);
      // the page's own colour at full strength is no band (it is the background); only a slab of it that does not ease away would be, and the next test forbids that
      expect(s.alpha).toBeLessThanOrEqual(1);
    }
  });

  it("falls at every step, from the top to the foot: no plateau, so no band", () => {
    for (let i = 1; i < stops.length; i++) expect(stops[i].alpha).toBeLessThan(stops[i - 1].alpha);
    for (let i = 1; i < FADE_CURVE.length; i++) expect(FADE_CURVE[i].alpha).toBeLessThan(FADE_CURVE[i - 1].alpha);
  });

  it("has even, in-order positions from 0 to 1", () => {
    stops.forEach((s, i) => expect(s.at).toBeCloseTo(i / (stops.length - 1), 9));
  });

  it(`is smooth: no more than ${MAX_STEP_PER_PERCENT} of change over 1% of the fade's height, and its slope only ever eases into the foot`, () => {
    let max = 0;
    for (let p = 0; p < 100; p++) max = Math.max(max, Math.abs(alphaAt((p + 1) / 100) - alphaAt(p / 100)));
    expect(max).toBeLessThanOrEqual(MAX_STEP_PER_PERCENT);
    // the drawn stops (a gradient's straight lines between them) are as smooth
    for (let i = 1; i < stops.length; i++)
      expect((stops[i - 1].alpha - stops[i].alpha) / ((stops[i].at - stops[i - 1].at) * 100)).toBeLessThanOrEqual(MAX_STEP_PER_PERCENT);
    // the last tenth lands softly: it moves less than any tenth above it
    const tenth = (a: number) => alphaAt(a) - alphaAt(a + 0.1);
    expect(tenth(0.9)).toBeLessThan(tenth(0.8));
    expect(alphaAt(1) - alphaAt(0.99)).toBeLessThan(0.002);
  });

  it("is never less faded than measured at the same depth, and never so faded it is a band", () => {
    for (const m of MEASURED_SHOWS) {
      const shows = 1 - alphaAt(m.at);
      expect(shows).toBeLessThanOrEqual(m.shows + SHOWS_OVER_TOLERANCE);
      expect(shows).toBeGreaterThanOrEqual(m.shows - SHOWS_UNDER_TOLERANCE);
    }
  });

  it("leaves what is behind the avatar, the pill and the buttons no more than half in view over the header's upper half", () => {
    for (const at of [0.05, 0.2, 0.4]) expect(1 - alphaAt(at)).toBeLessThanOrEqual(0.5);
  });

  it("reads the same along a header of any height", () => {
    for (const h of [47, 118, 163.5]) {
      expect(alphaAtPoints(0, h)).toBeCloseTo(1, 2);
      expect(alphaAtPoints(h, h)).toBe(0);
      expect(alphaAtPoints(h * 0.5, h)).toBeCloseTo(alphaAt(0.5), 2);
      let prev = Number.POSITIVE_INFINITY;
      for (let y = 0; y <= h; y += 0.5) {
        const a = alphaAtPoints(y, h);
        expect(a).toBeLessThanOrEqual(prev + 1e-9);
        prev = a;
      }
    }
  });

  it("writes the CSS the web draws: the page's colour only, top first, mirrored for the bottom edge", () => {
    const css = fadeCss("#121212");
    expect(css.startsWith("linear-gradient(to bottom, rgba(18,18,18,1) 0.00%")).toBe(true);
    expect(css.endsWith("rgba(18,18,18,0) 100.00%)")).toBe(true);
    // one colour, never a tint: every stop is the page's rgb
    expect([...css.matchAll(/rgba\(([^,]+,[^,]+,[^,]+),/g)].every((m) => m[1] === "18,18,18")).toBe(true);
    const bottom = fadeGradient("#121212", "bottom");
    expect(bottom[0].color).toBe("rgba(18,18,18,0)");
    expect(bottom[bottom.length - 1].color).toBe("rgba(18,18,18,1)");
    expect(bottom.map((g) => g.at)).toEqual([...bottom.map((g) => g.at)].sort((x, y) => x - y));
  });
});

describe("the fade under a status bar (no word reads under the clock)", () => {
  /** The fade heights a phone draws: the pre-measure strip, a tab title's fade, a measured chat header, a tall one. */
  const HEIGHTS = (strip: number) => [strip, strip + 76, strip + 100 + 12, 189, 210];

  it("is the window's fade unchanged where there is no status bar, and the bottom edge's the plain curve", () => {
    for (const h of [47, 118, 160, 189]) expect(drawnStops("top", 0, h)).toEqual(fadeStops());
    expect(drawnStops("bottom", 62, 189)).toEqual(fadeStops());
  });

  for (const strip of [24, 32, 47, 59, 62]) {
    it(`holds the page's colour whole (alpha 1) over the whole ${strip} pt strip, then eases to nothing at the foot, at every fade height (and obeys every rule of the header fade as drawn)`, () => {
      for (const h of HEIGHTS(strip)) {
        expectHeaderFade(strip, h, "strip");
        const stops = drawnStops("top", strip, h);
        const hold = Math.min(strip, 0.6 * h);
        for (let y = 0; y <= hold; y += 1) expect(alphaAtPoints(y, h, stops), `nothing shows in the strip at ${y}`).toBe(1);
        expect(alphaAtPoints(h, h, stops)).toBe(0);
      }
    });
  }

  it("leaves the strip with no slope (a zero derivative at the join) and eases in: the first step below the strip falls less than the step after it", () => {
    for (const strip of [24, 47, 62]) {
      const h = 189;
      const stops = drawnStops("top", strip, h);
      const at = (y: number) => alphaAtPoints(y, h, stops);
      // a point in the first tenth of the ramp falls less than one in its second tenth: no crease where the strip meets the ramp
      const rest = h - strip;
      expect(at(strip) - at(strip + rest * 0.05)).toBeLessThan(at(strip + rest * 0.05) - at(strip + rest * 0.1));
      expect(at(strip) - at(strip + 1)).toBeLessThan(0.0015);
    }
  });

  it("is still only the page's colour (one rgb at every stop), top first", () => {
    const g = fadeGradient("#121212", "top", drawnStops("top", 30, 189));
    expect(g.every((x) => /^rgba\(18,18,18,/.test(x.color))).toBe(true);
    expect(g[0].color).toBe("rgba(18,18,18,1)");
    // the strip is the page's colour whole, so the stop at its foot is too
    expect(g[1].color).toBe("rgba(18,18,18,1)");
    expect(g[g.length - 1].color).toBe("rgba(18,18,18,0)");
  });
});
