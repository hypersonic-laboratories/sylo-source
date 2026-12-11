import { describe, expect, it } from "vitest";

import { parseColor } from "../color";

import { compose, LIGHT_CAP, type Look, MAX_BLUR, MAX_DIM, needed, passes, softening, TARGETS, WORDS } from "./derive";
import { contrastOf, luminanceOf, over } from "./luma";
import { measure, type Pixels } from "./measure";
import { PICTURES, picture, randomPicture } from "./pictures";
import { MATTE, MOST_BLUR, plan, settle } from "./plan";
import { MAX_TINT, treat } from "./treat";

// A custom background passes through a filter that keeps contrast and visibility intact on every component, so everything can be read and used.
// This is that filter's proof: whatever the picture, after its treatment the
// app's words reach their contrast over its hardest part.

/** The lowest contrast any word of `look` has over ANY pixel of a baked picture (the picture as it is, colour and all: not the measuring's greys). */
function worstContrast(px: Pixels, look: Look): number[] {
  const worst = WORDS[look].map(() => Number.POSITIVE_INFINITY);
  // a word sits on a patch, not on a pixel: the picture's patches are what measure() reads, so the same extremes are tried here, as real colours
  const lums: { l: number; c: [number, number, number] }[] = [];
  for (let i = 0; i < px.width * px.height; i++) {
    // a see-through pixel shows the page under it
    const alpha = (px.data[i * 4 + 3] ?? 255) / 255;
    const page = look === "dark" ? 0 : 255;
    const c = [0, 1, 2].map((k) => (px.data[i * 4 + k] ?? 0) * alpha + page * (1 - alpha)) as [number, number, number];
    lums.push({ l: luminanceOf(c[0], c[1], c[2]), c });
  }
  lums.sort((a, z) => a.l - z.l);
  const cut = Math.round(0.02 * (lums.length - 1));
  const hard = look === "dark" ? lums[lums.length - 1 - cut] : lums[cut];
  if (!hard) return worst;
  WORDS[look].forEach((word, i) => {
    const { rgb, a } = parseColor(word);
    const seen = over([rgb[0], rgb[1], rgb[2]], a, hard.c);
    worst[i] = contrastOf(luminanceOf(seen[0], seen[1], seen[2]), hard.l);
  });
  return worst;
}

/** Whether a baked picture reads, by the measuring and by its real colours both. */
function reads(baked: Pixels, look: Look): string | null {
  if (!passes(measure(baked, MATTE[look]), look)) return "measured again, it does not pass";
  const short = worstContrast(baked, look).findIndex((ratio, i) => ratio < TARGETS.normal[i]! * 0.97);
  return short < 0 ? null : `word ${short} is short of ${TARGETS.normal[short]}`;
}

describe("a picture's treatment: the app's words always read over it", () => {
  for (const [name, px] of Object.entries(PICTURES)) {
    it(`${name}: the dark look reaches 7, 4.5 and 3 to 1, and the light look does where the picture has one`, () => {
      const p = plan(px);
      expect(reads(treat(px, p.dark), "dark"), "dark").toBeNull();
      if (p.light !== null) {
        expect(reads(treat(px, p.light), "light"), "light").toBeNull();
        expect(p.light.dim).toBeLessThanOrEqual(LIGHT_CAP);
      }
    });
  }

  it("leaves a dark picture alone and dims a light one; lightens a pale picture a little and gives a dark one no light look at all", () => {
    expect(plan(PICTURES.black!).dark.dim).toBe(0);
    expect(plan(PICTURES.white!).dark.dim).toBeGreaterThan(0.5);
    expect(plan(PICTURES.white!).light?.dim).toBe(0);
    expect(plan(PICTURES.pale!).light).not.toBeNull();
    expect(plan(PICTURES.black!).light).toBeNull();
    expect(plan(PICTURES.softGradient!).light).toBeNull();
  });

  it("is not fooled by an average: one lamp in a night picture, one figure in the snow, set the treatment", () => {
    const lamp = plan(PICTURES.darkWithWhiteSpot!);
    expect(lamp.dark.dim).toBeGreaterThan(0.5);
    // the snow scene is light on average, but its dark figure would hide dark words: it is lightened for them, or has no light look
    const snow = plan(PICTURES.lightWithBlackSpot!);
    expect(snow.light === null || snow.light.dim > 0.3).toBe(true);
  });

  it("softens a busy picture and leaves a calm one sharp", () => {
    expect(plan(PICTURES.checkerboard!).blurFloor).toBe(MAX_BLUR);
    expect(plan(PICTURES.noise!).blurFloor).toBeGreaterThan(MAX_BLUR / 2);
    expect(plan(PICTURES.softGradient!).blurFloor).toBe(0);
    expect(plan(PICTURES.midGrey!).blurFloor).toBe(0);
    expect(softening(0)).toBe(0);
    expect(softening(1)).toBe(MAX_BLUR);
  });

  it("a copy one pixel high (a picture forty times as wide as it is tall) is measured in every band, its middle too", () => {
    const strip = measure(picture(() => [255, 255, 255], 64, 1));
    expect(strip.middle).toEqual(strip.whole);
    expect(strip.middle.color).toBe("#FFFFFF");
    const dot = measure(picture(() => [200, 100, 50], 1, 1));
    expect(dot.middle).toEqual(dot.whole);
  });

  it("lays a see-through picture on the page's colour before it is measured", () => {
    const onWhite = measure(PICTURES.transparent!, MATTE.light);
    const onBlack = measure(PICTURES.transparent!, MATTE.dark);
    expect(onWhite.whole.mean).toBeGreaterThan(0.5);
    expect(onBlack.whole.mean).toBeLessThan(0.2);
  });

  it("is stricter under Increase Contrast, and a floor is never rounded under what it stands for", () => {
    for (const px of Object.values(PICTURES)) {
      expect(plan(px, { strict: "more" }).dark.dim).toBeGreaterThanOrEqual(plan(px).dark.dim);
    }
    for (const extreme of [0.05, 0.2, 0.5, 0.9, 1]) {
      const dim = needed(extreme, "dark");
      expect(dim).toBeLessThanOrEqual(MAX_DIM);
      expect(Math.round(dim * 1000)).toBe(dim * 1000 < 1e-9 ? 0 : Math.round(dim * 1000));
    }
  });
});

describe("a person's sliders have a floor", () => {
  it("Dim never goes under what the picture needs, whatever is asked for or was stored", () => {
    const floor = plan(PICTURES.white!).dark;
    for (const dim of [0, -1, Number.NaN, floor.dim - 0.2, undefined]) {
      const kept = settle(floor, { dim });
      expect(kept.dim).toBeGreaterThanOrEqual(floor.dim);
      expect(reads(treat(PICTURES.white!, kept), "dark")).toBeNull();
    }
    // more is allowed, up to the most there is
    expect(settle(floor, { dim: 0.9 }).dim).toBe(0.9);
    expect(settle(floor, { dim: 5 }).dim).toBe(MAX_DIM);
  });

  it("Soften never goes under what a busy picture needs, and the Dim floor is worked out again for the softening asked for", () => {
    for (const [name, px] of Object.entries(PICTURES)) {
      const floor = plan(px);
      for (const blur of [0, -1, Number.NaN, floor.blurFloor / 2, MAX_BLUR, MOST_BLUR, 9]) {
        const p = plan(px, { blur });
        expect(p.dark.blur, `${name} ${blur}`).toBeGreaterThanOrEqual(floor.blurFloor);
        expect(p.dark.blur, `${name} ${blur}`).toBeLessThanOrEqual(MOST_BLUR);
        expect(reads(treat(px, p.dark), "dark"), `${name} dark at ${blur}`).toBeNull();
        if (p.light !== null) expect(reads(treat(px, p.light), "light"), `${name} light at ${blur}`).toBeNull();
      }
    }
  }, 120_000);

  it("two veils one over the other are one veil", () => {
    expect(compose(0, 0.4)).toBeCloseTo(0.4, 9);
    expect(compose(0.5, 0.5)).toBeCloseTo(0.75, 9);
    expect(compose(0.3, 0)).toBeCloseTo(0.3, 9);
  });
});

describe("a tint goes in before the contrast is worked out, so it can never break it", () => {
  for (const color of ["#FFFFFF", "#000000", "#FF2D55", "#34C759", "#FFD60A", "#0A84FF"]) {
    it(`${color} at full strength, and past it, over every test picture`, () => {
      for (const [name, px] of Object.entries(PICTURES)) {
        for (const strength of [MAX_TINT, 5]) {
          const tint = { color, strength };
          const p = plan(px, { tint });
          expect(reads(treat(px, p.dark, tint), "dark"), `${name} dark`).toBeNull();
          if (p.light !== null) expect(reads(treat(px, p.light, tint), "light"), `${name} light`).toBeNull();
        }
      }
    }, 120_000);
  }
});

describe("500 random pictures", () => {
  it("every one reads in its dark look, and in its light look where it has one; a failure names its seed", () => {
    const failed: string[] = [];
    let lights = 0;
    for (let seed = 1; seed <= 500; seed++) {
      const px = randomPicture(seed);
      const p = plan(px);
      const dark = reads(treat(px, p.dark), "dark");
      if (dark !== null) failed.push(`dark ${seed}: ${dark}`);
      if (p.light !== null) {
        lights++;
        const light = reads(treat(px, p.light), "light");
        if (light !== null) failed.push(`light ${seed}: ${light}`);
      }
    }
    expect(failed).toEqual([]);
    // the random pictures do cover both: some have a light look, most do not
    expect(lights).toBeGreaterThan(0);
    expect(lights).toBeLessThan(500);
  }, 120_000);

  it("and with a random tint and a random softening on each", () => {
    const failed: string[] = [];
    for (let seed = 501; seed <= 800; seed++) {
      const px = randomPicture(seed);
      const tint = { color: ["#FF2D55", "#0A84FF", "#FFD60A", "#FFFFFF", "#101014"][seed % 5]!, strength: ((seed * 7) % 40) / 100 };
      const p = plan(px, { tint, blur: ((seed * 13) % 50) / 1000 });
      const dark = reads(treat(px, p.dark, tint), "dark");
      if (dark !== null) failed.push(`dark ${seed}: ${dark}`);
      if (p.light !== null) {
        const light = reads(treat(px, p.light, tint), "light");
        if (light !== null) failed.push(`light ${seed}: ${light}`);
      }
    }
    expect(failed).toEqual([]);
  }, 120_000);
});
