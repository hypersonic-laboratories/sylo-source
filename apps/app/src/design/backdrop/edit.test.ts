// The editor's rules, with no screen: whatever a person asks of their picture (a tint, more or less softening, their own Dim, grain, dithering), what
// they get reads as well as the app's own suggestion. A custom background passes through a filter that keeps contrast and
// visibility intact on every component, and the editor has a slider for blur/soften and custom tints, then noise and dither.
import { describe, expect, it } from "vitest";

import { scenePixels } from "@/dev/backdrop-scenes";

import { LIGHT_CAP, liftOf, MAX_DIM, MAX_GRAIN, MAX_TINT, passes, type Tint, veilOf } from "./derive";
import { dither8, thresholdAt } from "./dither";
import { edited, needsBake, recordAfter, suggested, type Wants, wantsOf } from "./edit";
import { GRAIN_TILE, grainPixels, grainPixelsAt } from "./grain";
import { readKept } from "./kept";
import { measure, type Pixels } from "./measure";
import { MATTE, MOST_BLUR, plan } from "./plan";
import { recordOf } from "./record";
import { lifted, softened, tinted, veil } from "./treat";

/** A repeatable picture of chance: blocks of colour with a few bright and dark spots, the kind the floors were found on. */
function random(seed: number, width = 32, height = 64): Pixels {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const base = [next() * 255, next() * 255, next() * 255];
  const spread = next() * 160;
  const data = new Float64Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    for (let c = 0; c < 3; c++) data[i * 4 + c] = Math.min(255, Math.max(0, (base[c] ?? 0) + (next() - 0.5) * spread));
    data[i * 4 + 3] = 255;
  }
  for (let k = 0; k < 6; k++) {
    const at = Math.floor(next() * width * height);
    const v = next() > 0.5 ? 255 : 0;
    for (let c = 0; c < 3; c++) data[at * 4 + c] = v;
  }
  return { width, height, data };
}

const scene = (name: string): Pixels => {
  const made = scenePixels(name, 32);
  if (made === null) throw new Error(`no scene ${name}`);
  return made;
};

/** The picture as the app draws it for what was got: tinted, softened, every point moved as far as grain and dithering can move it, under the veil. */
function drawn(px: Pixels, wants: Wants, look: "dark" | "light", dim: number, blur: number): Pixels {
  return veil(lifted(softened(tinted(px, wants.tint), blur), liftOf(wants.grain, wants.dither), look), dim, look);
}

describe("what the editor gives for what is asked", () => {
  it("is the app's own suggestion when nothing is asked", () => {
    const px = scene("sunset");
    const got = edited(px, suggested());
    const own = plan(px);
    expect(got.dark).toEqual(own.dark);
    expect(got.light).toEqual(own.light);
    expect(got.held).toEqual({ blur: false, dark: false, light: false });
  });

  it("holds every ask to the floor, and says which it held", () => {
    const px = scene("stripes");
    const own = plan(px);
    expect(own.dark.dim).toBeGreaterThan(0.2);
    const got = edited(px, { ...suggested(), blur: 0, dim: { dark: 0, light: 0 } });
    expect(got.dark.dim).toBe(got.plan.dark.dim);
    expect(got.dark.blur).toBe(got.plan.blurFloor);
    expect(got.held.dark).toBe(true);
    expect(got.held.blur).toBe(got.plan.blurFloor > 0);
    // more is allowed, up to the most there is
    const more = edited(px, { ...suggested(), blur: 9, dim: { dark: 9, light: 9 } });
    expect(more.dark.dim).toBe(MAX_DIM);
    expect(more.dark.blur).toBe(MOST_BLUR);
    if (more.light !== null) expect(more.light.dim).toBe(LIGHT_CAP);
  });

  it("reads, for five hundred pictures of chance and whatever is asked of them", () => {
    for (let seed = 1; seed <= 500; seed++) {
      const px = random(seed);
      const r = (n: number) => ((seed * 2654435761 + n * 40503) >>> 0) / 4294967296;
      const tint: Tint | null =
        r(1) < 0.3
          ? null
          : {
              color: `#${Math.floor(r(2) * 0xffffff)
                .toString(16)
                .padStart(6, "0")}`,
              strength: r(3) * MAX_TINT * 1.4,
            };
      const wants: Wants = {
        focal: { x: r(4), y: r(5) },
        tint,
        blur: r(6) < 0.4 ? null : r(7) * MOST_BLUR * 1.3 - 0.005,
        dim: { dark: r(8) < 0.4 ? null : r(9) * 1.2 - 0.1, light: r(10) < 0.4 ? null : r(11) * 1.2 - 0.1 },
        grain: r(12) < 0.5 ? 0 : r(13) * MAX_GRAIN,
        dither: r(14) < 0.6 ? 0 : r(15),
      };
      const got = edited(px, wants);
      const clean = { ...wants, tint: tint !== null ? { color: tint.color, strength: Math.min(MAX_TINT, tint.strength) } : null };
      expect(passes(measure(drawn(px, clean, "dark", got.dark.dim, got.dark.blur), MATTE.dark), "dark"), `seed ${seed} dark`).toBe(true);
      if (got.light !== null) {
        expect(got.light.dim, `seed ${seed}`).toBeLessThanOrEqual(LIGHT_CAP);
        expect(passes(measure(drawn(px, clean, "light", got.light.dim, got.light.blur), MATTE.light), "light"), `seed ${seed} light`).toBe(true);
      }
    }
  }, 240_000);

  it("asks for more veil under grain and dithering, never less", () => {
    const px = scene("sunset");
    const plain = edited(px, suggested());
    const grainy = edited(px, { ...suggested(), grain: MAX_GRAIN });
    const dotted = edited(px, { ...suggested(), dither: 1 });
    expect(grainy.dark.dim).toBeGreaterThanOrEqual(plain.dark.dim);
    expect(dotted.dark.dim).toBeGreaterThanOrEqual(grainy.dark.dim);
    // fully dithered, a point may be pure white: the veil is what white itself needs
    expect(dotted.dark.dim).toBeGreaterThan(0.6);
  });
});

describe("the record after an edit", () => {
  const before = recordOf({
    uri: "file:///shown.jpg",
    original: "file:///kept.jpg",
    surround: "data:image/png;base64,AAAA",
    stored: { width: 1290, height: 2580 },
    plan: plan(scene("sunset")),
  });

  it("starts the editor from what the picture has: a value on its floor is the app's own", () => {
    expect(wantsOf(before)).toEqual(suggested());
    const px = scene("sunset");
    const wants: Wants = {
      focal: { x: 0.2, y: 0.8 },
      tint: { color: "#3366CC", strength: 0.2 },
      blur: 0.03,
      dim: { dark: 0.8, light: null },
      grain: 0.05,
      dither: 0,
    };
    const got = edited(px, wants);
    const after = recordAfter(before, got, wants, { uri: "file:///new.jpg" });
    expect(wantsOf(after)).toEqual(wants);
    expect(after.focal).toEqual({ x: 0.2, y: 0.8 });
    expect(after.tint).toEqual({ color: "#3366CC", strength: 0.2 });
    expect(after.ground).toBe(before.ground);
    expect(after.original).toBe(before.original);
    expect(after.floor).toMatchObject({ blur: got.plan.blurFloor, dark: got.plan.dark.dim, light: got.plan.light?.dim ?? null });
  });

  it("is made again only when what is baked into the file changed", () => {
    const px = scene("sunset");
    const dimmer = { ...suggested(), dim: { dark: 0.9, light: null }, tint: { color: "#AA3300", strength: 0.1 }, grain: 0.1 };
    expect(needsBake(before, edited(px, dimmer), dimmer)).toBe(false);
    const softer = { ...suggested(), blur: MOST_BLUR };
    expect(needsBake(before, edited(px, softer), softer)).toBe(true);
    const dotted = { ...suggested(), dither: 0.5 };
    expect(needsBake(before, edited(px, dotted), dotted)).toBe(true);
  });

  it("comes back from a disk inside the rules: a tint, grain or dithering past the most is brought back, a veil under its floor is raised", () => {
    const px = scene("sunset");
    const wants: Wants = { ...suggested(), tint: { color: "#3366CC", strength: 0.2 }, grain: 0.05, dither: 0.4 };
    const after = recordAfter(before, edited(px, wants), wants, { uri: "file:///new.jpg" });
    const { uri: _uri, original: _original, ...rest } = after;
    const kept = { ...rest, id: "aaaaaa01", at: 1, soft: true, rev: 2 };
    expect(readKept(JSON.parse(JSON.stringify({ current: "aaaaaa01", items: [kept] }))).items[0]).toEqual(kept);
    const bad = { ...kept, tint: { color: "#3366CC", strength: 4 }, grain: 3, dither: -2, dark: { ...kept.dark, dim: 0 }, rev: -1 };
    const read = readKept(JSON.parse(JSON.stringify({ current: "aaaaaa01", items: [bad] }))).items[0];
    expect(read?.tint?.strength).toBe(MAX_TINT);
    expect(read?.grain).toBe(MAX_GRAIN);
    expect(read?.dither).toBeUndefined();
    expect(read?.dark.dim).toBe(kept.floor?.dark);
    expect(read?.rev).toBeUndefined();
    expect(readKept({ current: null, items: [{ ...kept, tint: { color: "url(x)", strength: 0.2 } }] }).items[0]?.tint).toBeUndefined();
    // its small picture for the page that lists them: a PNG made here, or none
    const png = "data:image/png;base64,AAAA";
    expect(readKept({ current: null, items: [{ ...kept, thumb: png }] }).items[0]?.thumb).toBe(png);
    expect(readKept({ current: null, items: [{ ...kept, thumb: "https://example.com/x.png" }] }).items[0]?.thumb).toBeUndefined();
    // and an edit keeps it
    expect(recordAfter({ ...before, thumb: png }, edited(px, wants), wants, { uri: "file:///new.jpg" }).thumb).toBe(png);
  });
});

describe("a tint as part of the veil", () => {
  it("is the same picture as a wash of the colour under the look's veil, for both looks", () => {
    for (const look of ["dark", "light"] as const) {
      for (const [p, s, d] of [
        [200, 0.2, 0.5],
        [30, 0.35, 0.1],
        [128, 0.1, 0.9],
        [255, 0, 0.4],
        [90, 0.3, 0],
      ] as const) {
        const tint = { color: "#3366CC", strength: s };
        const one = veilOf(d, look, tint);
        const rgb = [0x33, 0x66, 0xcc];
        const veilRgb = [1, 3, 5].map((at) => Number.parseInt(one.color.slice(at, at + 2), 16));
        rgb.forEach((c, k) => {
          const washed = p * (1 - s) + c * s;
          const twice = look === "dark" ? washed * (1 - d) : washed + (255 - washed) * d;
          const once = p * (1 - one.alpha) + (veilRgb[k] ?? 0) * one.alpha;
          // within a grey level: the veil's colour is rounded to whole channels
          expect(Math.abs(once - twice)).toBeLessThan(1.01);
        });
      }
    }
    expect(veilOf(0, "dark", null).alpha).toBe(0);
    expect(veilOf(0.5, "dark", null)).toEqual({ color: "#000000", alpha: 0.5 });
    expect(veilOf(0.5, "light", null)).toEqual({ color: "#FFFFFF", alpha: 0.5 });
  });
});

describe("grain and dithering", () => {
  it("grain is half white and half black at the same strengths: the picture's mean does not move", () => {
    const { width, height, data } = grainPixels();
    expect(width).toBe(GRAIN_TILE);
    expect(height).toBe(GRAIN_TILE);
    let white = 0;
    let black = 0;
    for (let i = 0; i < width * height; i++) {
      const a = data[i * 4 + 3] ?? 0;
      if (data[i * 4] === 255) white += a;
      else black += a;
    }
    expect(white).toBe(black);
    // the same grain every time
    expect(Array.from(grainPixels().data.slice(0, 64))).toEqual(Array.from(data.slice(0, 64)));
  });

  it("a phone's square is the same specks, each a block of the screen's pixels: 96 points across at any pixel ratio", () => {
    const base = grainPixels();
    expect(grainPixelsAt(1)).toEqual(base);
    const big = grainPixelsAt(3);
    expect(big.width).toBe(GRAIN_TILE * 3);
    expect(big.height).toBe(GRAIN_TILE * 3);
    // speck (x, y) fills the 3 × 3 block at (3x, 3y)
    for (const [x, y] of [
      [0, 0],
      [5, 7],
      [95, 95],
    ] as const) {
      const from = (y * GRAIN_TILE + x) * 4;
      for (let dy = 0; dy < 3; dy++)
        for (let dx = 0; dx < 3; dx++) {
          const at = ((y * 3 + dy) * big.width + x * 3 + dx) * 4;
          expect(Array.from(big.data.slice(at, at + 4))).toEqual(Array.from(base.data.slice(from, from + 4)));
        }
    }
    // an uneven ratio (Android's 2.625) rounds the side and still covers it whole
    expect(grainPixelsAt(2.625).width).toBe(252);
  });

  it("a dithered patch keeps its mean, and a point goes no further toward an end than the strength says", () => {
    const seen = new Set<number>();
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) seen.add(Math.round((thresholdAt(x, y) / 255) * 64 - 0.5));
    expect(seen.size).toBe(64);
    for (const grey of [10, 64, 128, 200, 250]) {
      const flat = new Uint8Array(64 * 64 * 4).fill(grey);
      const full = flat.slice();
      expect(dither8(full, 64, 64, 1)).toBe(true);
      let sum = 0;
      for (let i = 0; i < 64 * 64; i++) {
        const v = full[i * 4] ?? 0;
        expect(v === 0 || v === 255).toBe(true);
        sum += v;
      }
      expect(Math.abs(sum / (64 * 64) - grey)).toBeLessThan(2.5);
      const half = flat.slice();
      dither8(half, 64, 64, 0.5);
      for (let i = 0; i < 64 * 64; i++) expect(Math.abs((half[i * 4] ?? 0) - grey)).toBeLessThanOrEqual(Math.ceil(Math.max(grey, 255 - grey) * 0.5));
      // the clear channel is left alone
      expect(half[3]).toBe(grey);
    }
    const none = new Uint8Array(16).fill(77);
    expect(dither8(none, 2, 2, 0)).toBe(false);
    expect(Array.from(none)).toEqual(new Array(16).fill(77));
  });
});

describe("when the device asks for more contrast", () => {
  it("the veil drawn is at least what the stricter targets take, whatever was chosen, and a light look that would not read then is not drawn", async () => {
    const { veilFor, hasLight } = await import("../backdrop-store");
    const { TARGETS } = await import("./derive");
    for (const name of ["sunset", "snow", "forest", "stripes", "night"]) {
      const px = scene(name);
      const p = plan(px);
      const photo = recordOf({ uri: "file:///x.jpg", surround: "data:image/png;base64,AAAA", stored: { width: 1290, height: 2580 }, plan: p });
      expect(photo.floor?.darkMore).toBeGreaterThanOrEqual(p.dark.dim);
      // drawn plainly: the person's own veil; drawn strictly: never under the stricter floor, and it reads at the stricter targets
      expect(veilFor(photo, "dark").alpha).toBeCloseTo(photo.dark.dim, 6);
      const strict = veilFor(photo, "dark", true);
      expect(strict.alpha).toBeGreaterThanOrEqual(photo.dark.dim);
      expect(passes(measure(veil(softened(px, photo.dark.blur), strict.alpha, "dark"), MATTE.dark), "dark", "more")).toBe(true);
      if (hasLight(photo, true)) {
        const wash = veilFor(photo, "light", true);
        expect(wash.color).toBe("#FFFFFF");
        expect(passes(measure(veil(softened(px, photo.dark.blur), wash.alpha, "light"), MATTE.light), "light", "more")).toBe(true);
      } else {
        // no light look at that strength: the dark veil is what is drawn for "light"
        expect(veilFor(photo, "light", true).color).toBe("#000000");
      }
      expect(TARGETS.more[0]).toBeGreaterThan(TARGETS.normal[0]);
    }
    // a record from before the stricter floors were kept is drawn as it always was
    const old = recordOf({ uri: "file:///x.jpg", surround: "data:image/png;base64,AAAA", stored: { width: 100, height: 200 }, plan: plan(scene("sunset")) });
    const { floor: _floor, ...bare } = old;
    expect(veilFor(bare, "dark", true).alpha).toBeCloseTo(old.dark.dim, 6);
  });
});
