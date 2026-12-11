// The autonomy slider's arithmetic: where a release lands (a throw carries at most one stop), the give past the ends, the detents, how lit
// each layer is along the way, one pitch for the three rows, the beams' seeded starts, and that every word on it keeps its contrast.
import { describe, expect, it } from "vitest";

import { contrast } from "@/design/chatTheme";
import { colors, syloLight } from "@/design/tokens";

import { beamPhases, detentOf, END_GIVE, followP, layerOpacities, MIN_PITCH, pitchOf, stopFromRelease } from "./slider-math";

describe("a release", () => {
  it("lands on the nearest stop when the finger lets go still", () => {
    expect(stopFromRelease(0.3, 0)).toBe(0);
    expect(stopFromRelease(0.6, 0)).toBe(1);
    expect(stopFromRelease(1.49, 0)).toBe(1);
    expect(stopFromRelease(1.51, 0)).toBe(2);
  });

  it("carries a throw on to the next stop (the projection, as the onboarding track's)", () => {
    // 2 stops a second projects ~1 stop on: a short flick from Conservative reaches Proactive
    expect(stopFromRelease(0.1, 2)).toBe(1);
    expect(stopFromRelease(1.9, -2)).toBe(1);
    // a slow drift doesn't
    expect(stopFromRelease(0.1, 0.4)).toBe(0);
  });

  it("never throws more than one stop past where the finger let go: Conservative can't be flung to Transcendence", () => {
    expect(stopFromRelease(0, 40)).toBe(1);
    expect(stopFromRelease(0.4, 40)).toBe(1);
    expect(stopFromRelease(2, -40)).toBe(1);
    // from where it was let go, not where it started: past the middle, a flick does reach the end
    expect(stopFromRelease(0.6, 40)).toBe(2);
  });

  it("stays on the track, whatever the throw or the rubber band", () => {
    expect(stopFromRelease(-0.3, -10)).toBe(0);
    expect(stopFromRelease(2.3, 10)).toBe(2);
  });
});

describe("a drag", () => {
  it("follows the finger 1:1 between the ends", () => {
    expect(followP(0, 44, 88)).toBeCloseTo(0.5);
    expect(followP(1, -88, 88)).toBeCloseTo(0);
    expect(followP(0, 176, 88)).toBeCloseTo(2);
  });

  it("gives past either end, less the further it goes, and never as far as the give", () => {
    const past = (dy: number) => (followP(2, dy, 88) - 2) * 88;
    expect(past(10)).toBeGreaterThan(0);
    expect(past(10)).toBeLessThan(10);
    expect(past(200)).toBeGreaterThan(past(100));
    expect(past(10_000)).toBeLessThan(END_GIVE);
    expect(followP(0, -10_000, 88) * 88).toBeGreaterThan(-END_GIVE);
  });

  it("ticks at 0.5 and 1.5", () => {
    expect([0, 0.49, 0.5, 1.2, 1.49, 1.5, 2, 2.4, -0.2].map(detentOf)).toEqual([0, 0, 1, 1, 1, 2, 2, 2, 0]);
  });
});

describe("the look along the way", () => {
  const at = (p: number) => layerOpacities(p);
  it("is calm at Conservative: the plain thumb and its shadow, nothing else", () => {
    expect(at(0)).toEqual({ half: 0, deep: 0, shadow: 1, blue: 0, violet: 0, wash: 0, rim: 0, white: 0, field: 0 });
  });
  it("is half lit midway to Proactive, its words halfway to white", () => {
    const o = at(0.5);
    expect([o.half, o.shadow, o.blue, o.wash, o.rim, o.deep, o.field]).toEqual([0.5, 0.5, 0.5, 0.45, 0.5, 0, 0]);
    expect(o.white).toBeCloseTo(0.5);
  });
  it("is the half gradient at Proactive, with the blue glow, the wash and the rim", () => {
    expect(at(1)).toEqual({ half: 1, deep: 0, shadow: 0, blue: 1, violet: 0, wash: 0.9, rim: 1, white: 1, field: 0 });
  });
  it("trades the blue glow for the violet on the way down, the streams still dark at 1.5", () => {
    const o = at(1.5);
    expect([o.deep, o.blue, o.violet, o.field]).toEqual([0.5, 0.5, 0.5, 0]);
  });
  it("is fully alive at Transcendence", () => {
    expect(at(2)).toEqual({ half: 1, deep: 1, shadow: 0, blue: 0, violet: 1, wash: 0.9, rim: 1, white: 1, field: 1 });
  });
  it("crosses dark words to white only in a narrow window mid-drag", () => {
    expect(at(0.39).white).toBe(0);
    expect(at(0.61).white).toBe(1);
  });
  it("changes nothing past the ends", () => {
    expect(at(-0.3)).toEqual(at(0));
    expect(at(2.3)).toEqual(at(2));
  });
});

describe("the rows' pitch", () => {
  it("is the tallest row, never under 88 pt", () => {
    expect(pitchOf([62, 80, 70])).toBe(MIN_PITCH);
    expect(pitchOf([62, 120.2, 70])).toBe(121);
  });
  it("is nothing until all three have measured", () => {
    expect(pitchOf([])).toBe(0);
    expect(pitchOf([90, undefined, 90])).toBe(0);
    expect(pitchOf([90, 0, 90])).toBe(0);
  });
});

describe("the beams", () => {
  const periods = [3600, 5900, 4300, 6700];
  it("start at a seeded point in their own period: the same every time, each already on its way", () => {
    const a = beamPhases(periods);
    expect(beamPhases(periods)).toEqual(a);
    a.forEach((d, i) => {
      expect(d).toBeLessThanOrEqual(0);
      expect(d).toBeGreaterThan(-(periods[i] as number));
    });
    expect(new Set(a.map((d, i) => Math.round((d / (periods[i] as number)) * 10))).size).toBeGreaterThan(1);
  });
});

describe("contrast", () => {
  const minOver = (fg: string, bgs: readonly string[]) => Math.min(...bgs.map((bg) => contrast(fg, bg)));
  it("keeps the secondary line at 4.5:1 or better over the track's wash, in both themes", () => {
    expect(minOver(colors.light.text.secondary, syloLight.soft.light.colors)).toBeGreaterThanOrEqual(4.5);
    expect(minOver(colors.dark.text.secondary, syloLight.soft.dark.colors)).toBeGreaterThanOrEqual(4.5);
  });
  it("keeps white words at 4.66:1 or better on the half and the deep gradients", () => {
    expect(minOver("#FFFFFF", syloLight.deepCta.half.colors)).toBeGreaterThanOrEqual(4.66);
    expect(minOver("#FFFFFF", syloLight.deepCta.label.colors)).toBeGreaterThanOrEqual(4.66);
  });
  it("keeps the primary and secondary words readable on the plain thumb", () => {
    expect(contrast(colors.light.text.secondary, colors.light.bg.surfaceRaised)).toBeGreaterThanOrEqual(4.5);
    expect(contrast(colors.dark.text.secondary, colors.dark.bg.muted)).toBeGreaterThanOrEqual(4.5);
  });
});
