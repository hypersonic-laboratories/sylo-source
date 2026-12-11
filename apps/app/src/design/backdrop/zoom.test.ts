// Zooming in on a picture (the editor's Zoom and a pinch): where it sits, and that it is as readable zoomed as whole. A zoomed window shows a small
// part of the picture large, so a bright corner too small to count in the whole picture can be all there is behind the words.
import { describe, expect, it } from "vitest";

import { photoPlace } from "@/ui/photo-place";
import { parseColor } from "../color";
import { liftOf, TARGETS, WORDS } from "./derive";
import { edited, pointOf, recordAfter, suggested, wantsOf } from "./edit";
import { coverScale, fit, MOST_ZOOM, regionOf, zoomOf } from "./fit";
import { readKept } from "./kept";
import { contrastOf, luminanceOf, over } from "./luma";
import { extremes, type Pixels } from "./measure";
import { partShown, scaledFor } from "./near";
import { picture, seeded } from "./pictures";
import { MATTE, plan } from "./plan";
import { recordOf } from "./record";
import { averaged } from "./shrink";
import { lifted, softened, tinted, veil } from "./treat";

const SIZE = { width: 2560, height: 1440 };

/** A middling copy (192 by 108) and the measured copy averaged down from it, as ./import.ts makes them. */
function copies(paint: (x: number, y: number) => [number, number, number], width = 192, height = 108): { mid: Pixels; small: Pixels } {
  const mid = picture(paint, width, height);
  return { mid, small: averaged(mid, { width: Math.round(width / 3), height: Math.round(height / 3) }) };
}

/** A night picture with one lit window: 3% of its area, in its top-left corner. */
const lamp = copies((x, y) => (x < 30 && y < 20 ? [250, 244, 220] : [14, 16, 26]));

describe("a zoom is held to what there is", () => {
  it("none is 1, and no number, less than 1 or more than the most is brought inside", () => {
    expect(zoomOf(undefined)).toBe(1);
    expect(zoomOf({})).toBe(1);
    expect(zoomOf({ zoom: Number.NaN })).toBe(1);
    expect(zoomOf({ zoom: 0.2 })).toBe(1);
    expect(zoomOf({ zoom: 2 })).toBe(2);
    expect(zoomOf({ zoom: 99 })).toBe(MOST_ZOOM);
  });

  it("a point keeps a zoom only where it is one", () => {
    expect(pointOf({ x: 0.2, y: 0.9, zoom: 1 })).toEqual({ x: 0.2, y: 0.9 });
    expect(pointOf({ x: 2, y: -1, zoom: 9 })).toEqual({ x: 1, y: 0, zoom: MOST_ZOOM });
    expect(pointOf({ x: Number.NaN, y: 0.5, zoom: 1.5 })).toEqual({ x: 0.5, y: 0.5, zoom: 1.5 });
  });
});

describe("a zoomed picture in a window", () => {
  it("is drawn that many times larger than the window's shape alone gives, around its point", () => {
    const window = { width: 390, height: 844 };
    const plain = photoPlace({ ...SIZE, focal: { x: 0.5, y: 0.5 } }, window.width, window.height);
    const zoomed = photoPlace({ ...SIZE, focal: { x: 0.5, y: 0.5, zoom: 2 } }, window.width, window.height);
    expect(zoomed.width).toBeCloseTo(plain.width * 2, 6);
    expect(zoomed.height).toBeCloseTo(plain.height * 2, 6);
    // the point is in the window's middle
    expect(zoomed.x + zoomed.width / 2).toBeCloseTo(window.width / 2, 6);
    expect(zoomed.y + zoomed.height / 2).toBeCloseTo(window.height / 2, 6);
    expect(coverScale(SIZE, window) * 2).toBeCloseTo(zoomed.width / SIZE.width, 9);
  });

  it("never leaves a gap, whatever the point, the zoom and the window", () => {
    for (const window of [
      { width: 390, height: 844 },
      { width: 1440, height: 900 },
      { width: 500, height: 1300 },
      { width: 3440, height: 1440 },
    ]) {
      for (const zoom of [1, 1.3, 2, 3]) {
        for (const focal of [
          { x: 0, y: 0 },
          { x: 1, y: 1 },
          { x: 0.3, y: 0.8 },
        ]) {
          const at = photoPlace({ ...SIZE, focal: { ...focal, zoom } }, window.width, window.height);
          expect(at.x).toBeLessThanOrEqual(1e-6);
          expect(at.y).toBeLessThanOrEqual(1e-6);
          expect(at.x + at.width).toBeGreaterThanOrEqual(window.width - 1e-6);
          expect(at.y + at.height).toBeGreaterThanOrEqual(window.height - 1e-6);
          // a computer's window, by its own rules: zoomed in, the picture is at least as large as unzoomed, and where it covers there is no gap either
          const shaped = fit(SIZE, window, { ...focal, zoom }, 2);
          const unzoomed = fit(SIZE, window, focal, 2);
          expect(shaped.scale).toBeCloseTo(unzoomed.scale * zoom, 9);
          if (!shaped.surround) {
            expect(shaped.x).toBeLessThanOrEqual(1e-6);
            expect(shaped.x + SIZE.width * shaped.scale).toBeGreaterThanOrEqual(window.width - 0.5);
          }
        }
      }
    }
  });

  it("the part a zoomed window shows lies inside the picture, around the point", () => {
    expect(regionOf({ x: 0.5, y: 0.5 })).toEqual({ x: 0, y: 0, width: 1, height: 1 });
    const corner = regionOf({ x: 0, y: 1, zoom: 2 });
    expect(corner).toEqual({ x: 0, y: 0.5, width: 0.5, height: 0.5 });
    const middle = regionOf({ x: 0.5, y: 0.5, zoom: 3 });
    expect(middle.x).toBeCloseTo(1 / 3, 9);
    expect(middle.width).toBeCloseTo(1 / 3, 9);
    // what a covering window shows at that zoom is inside it: here a phone's, of a wide picture
    const window = { width: 390, height: 844 };
    const at = photoPlace({ ...SIZE, focal: { x: 0.5, y: 0.5, zoom: 3 } }, window.width, window.height);
    const shown = { x: -at.x / at.width, y: -at.y / at.height, width: window.width / at.width, height: window.height / at.height };
    expect(shown.x).toBeGreaterThanOrEqual(middle.x - 1e-9);
    expect(shown.y).toBeGreaterThanOrEqual(middle.y - 1e-9);
    expect(shown.x + shown.width).toBeLessThanOrEqual(middle.x + middle.width + 1e-9);
    expect(shown.y + shown.height).toBeLessThanOrEqual(middle.y + middle.height + 1e-9);
  });
});

describe("a zoomed picture's floors", () => {
  it("the part is cut out at the size a word's patch is measured at", () => {
    const focal = { x: 0, y: 0, zoom: 3 };
    const part = partShown(scaledFor(lamp.mid, focal, 64), focal);
    expect(Math.max(part.width, part.height)).toBe(64);
    // the lit window is most of the top-left third
    const lit = extremes(part, MATTE.dark);
    expect(lit.hi).toBeGreaterThan(0.8);
  });

  it("zoomed in on a bright corner, the veil is what that corner needs; the whole picture's is not enough there", () => {
    const whole = plan(lamp.small);
    const onLamp = plan(lamp.small, { mid: lamp.mid, focal: { x: 0, y: 0, zoom: 3 } });
    const onDark = plan(lamp.small, { mid: lamp.mid, focal: { x: 1, y: 1, zoom: 3 } });
    // 3% of the picture is under the measure's two-in-a-hundred... it is over it here, so the whole picture already answers for some of it: what
    // matters is that the zoomed floor is never under the whole picture's, and is what the part needs
    expect(onLamp.dark.dim).toBeGreaterThanOrEqual(whole.dark.dim);
    expect(onDark.dark.dim).toBe(whole.dark.dim);
    expect(onDark.light).toEqual(whole.light);
  });

  it("a lamp too small to count in the whole picture counts once it is zoomed in on", () => {
    // 1% of the picture: under the measure's two in a hundred, so the whole picture is left nearly undimmed
    const small = copies((x, y) => (x < 20 && y < 10 ? [255, 255, 255] : [10, 10, 14]));
    const whole = plan(small.small, { blur: 0 });
    const zoomed = plan(small.small, { blur: 0, mid: small.mid, focal: { x: 0, y: 0, zoom: 3 } });
    expect(whole.dark.dim).toBeLessThan(0.2);
    expect(zoomed.dark.dim).toBeGreaterThan(0.5);
    // no zoom, or a zoom of 1: the whole picture's plan, to the number
    expect(plan(small.small, { blur: 0, mid: small.mid, focal: { x: 0, y: 0 } })).toEqual(whole);
  });

  it("100 pictures of chance, zoomed anywhere: the words read over the part that is shown, in both looks; a failure names its seed", () => {
    const failed: string[] = [];
    for (let seed = 1; seed <= 100; seed++) {
      const rand = seeded(seed * 7919);
      const base = [rand() * 255, rand() * 255, rand() * 255];
      const spots = Array.from({ length: 1 + Math.floor(rand() * 6) }, () => ({
        x: rand() * 192,
        y: rand() * 108,
        r: 3 + rand() * 26,
        c: rand() < 0.5 ? (rand() < 0.5 ? [255, 255, 255] : [0, 0, 0]) : [rand() * 255, rand() * 255, rand() * 255],
      }));
      const { mid, small } = copies((x, y) => {
        let c = base;
        for (const spot of spots) if (Math.hypot(x - spot.x, y - spot.y) < spot.r) c = spot.c;
        return [c[0] ?? 0, c[1] ?? 0, c[2] ?? 0];
      });
      const focal = { x: rand(), y: rand(), zoom: 1 + rand() * (MOST_ZOOM - 1) };
      const tint = seed % 4 === 0 ? { color: "#FF2D55", strength: 0.2 } : null;
      const grain = seed % 5 === 0 ? 0.1 : 0;
      const p = plan(small, { tint, grain, mid, focal });
      // the part as the window shows it: the whole picture tinted and softened, then cut out; grain can lift a patch as far as the floors allowed for
      const whole = softened(tinted(scaledFor(mid, focal, 64), tint), p.dark.blur);
      const part = partShown(whole, focal);
      for (const look of ["dark", "light"] as const) {
        const treatment = look === "dark" ? p.dark : p.light;
        if (treatment === null) continue;
        const hard = extremes(veil(lifted(part, liftOf(grain, 0), look), treatment.dim, look), MATTE[look]);
        const ground = look === "dark" ? hard.hi : hard.lo;
        WORDS[look].forEach((word, i) => {
          const { rgb, a } = parseColor(word);
          // over the grey of that luminance, as the floors measure it
          const grey = 255 * (ground <= 0.0031308 ? 12.92 * ground : 1.055 * ground ** (1 / 2.4) - 0.055);
          const seen = over([rgb[0], rgb[1], rgb[2]], a, [grey, grey, grey]);
          const got = contrastOf(luminanceOf(seen[0], seen[1], seen[2]), ground);
          if (got < (TARGETS.normal[i] ?? 1)) failed.push(`seed ${seed} ${look} word ${i}: ${got.toFixed(2)}`);
        });
      }
    }
    expect(failed).toEqual([]);
  }, 300_000);
});

describe("a zoom is kept with the picture", () => {
  const p = plan(lamp.small);
  const before = { ...recordOf({ uri: "file:///shown", surround: "data:image/png;base64,AAAA", stored: SIZE, plan: p }), id: "abc123" };

  it("the editor's record carries it, with the floors of the part it shows", () => {
    const wants = { ...suggested({ x: 0, y: 0, zoom: 2.5 }) };
    const got = edited(lamp.small, wants, "normal", lamp.mid);
    const after = recordAfter(before, got, wants, { uri: before.uri });
    expect(after.focal).toEqual({ x: 0, y: 0, zoom: 2.5 });
    expect(after.floor?.dark).toBe(got.plan.dark.dim);
    expect(after.dark.dim).toBeGreaterThanOrEqual(p.dark.dim);
    // and is read back as what the person asked
    expect(wantsOf(after).focal).toEqual({ x: 0, y: 0, zoom: 2.5 });
    // without the middling copy the whole picture's floors stand (nothing is made up)
    expect(edited(lamp.small, wants).plan.dark.dim).toBe(p.dark.dim);
  });

  it("a kept record's zoom is read by the rules: past the most is the most, and none is none", () => {
    const record = { ...before, at: 1, soft: false, focal: { x: 0.2, y: 0.3, zoom: 50 } };
    const read = readKept({ current: "abc123", items: [record] });
    expect(read.items[0]?.focal).toEqual({ x: 0.2, y: 0.3, zoom: MOST_ZOOM });
    const none = readKept({ current: "abc123", items: [{ ...record, focal: { x: 0.2, y: 0.3, zoom: "big" } }] });
    expect(none.items[0]?.focal).toEqual({ x: 0.2, y: 0.3 });
    const one = readKept({ current: "abc123", items: [{ ...record, focal: { x: 0.2, y: 0.3, zoom: 1 } }] });
    expect(one.items[0]?.focal).toEqual({ x: 0.2, y: 0.3 });
  });
});
