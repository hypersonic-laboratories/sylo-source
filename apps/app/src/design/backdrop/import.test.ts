import { describe, expect, it } from "vitest";

import { scenePixels } from "@/dev/backdrop-scenes";

import { passes, readsOver } from "./derive";
import {
  DITHER_SHORT,
  ditherSize,
  importPicture,
  MID_LONG,
  MOST_PIXELS,
  type Opened,
  SMALL_LONG,
  SOFT_RADIUS,
  SOFT_SHORT,
  STORED_LONG,
  shownCopy,
  softSize,
  within,
} from "./import";
import { extremes, measure, type Pixels } from "./measure";
import { MATTE } from "./plan";
import { averaged } from "./shrink";
import { passRadius, radiusFor, sigmaFor, soften8 } from "./soften8";
import { softened, treat, veil } from "./treat";

type Bytes = { width: number; height: number; data: Uint8Array | Uint8ClampedArray };

/** A scene standing in for a file a person chose: it gives itself at any size, and notes what was asked of it. */
function opened(scene: string, size: { width: number; height: number }, opts: { keptAs?: { width: number; height: number }; fail?: "keep" | "pixels" } = {}) {
  const asked = { keep: [] as { width: number; height: number }[], pixels: [] as { width: number; height: number }[], encoded: [] as Bytes[], closed: 0 };
  const shape = size.width > size.height ? "wide" : "phone";
  const it: Opened = {
    ...size,
    async keep(to) {
      asked.keep.push(to);
      if (opts.fail === "keep") throw new Error("no space");
      return { uri: "file:kept.jpg", ...(opts.keptAs ?? to) };
    },
    async pixels(to) {
      asked.pixels.push(to);
      if (opts.fail === "pixels") throw new Error("not a picture");
      const px = scenePixels(scene, to.width, shape);
      if (px === null) throw new Error("no scene");
      const data = new Uint8Array(to.width * to.height * 4);
      const drawn = averaged(px, to);
      for (let i = 0; i < data.length; i++) data[i] = Math.round(drawn.data[i] ?? 255);
      return { ...to, data };
    },
    async encode(px, exact = false) {
      asked.encoded.push(px);
      return `file:soft-${asked.encoded.length}.${exact ? "png" : "jpg"}`;
    },
    close() {
      asked.closed += 1;
    },
  };
  return { it, asked };
}

describe("a person's picture made into a background", () => {
  it("a 12 megapixel photo: kept at 2560 on its longer side, planned, and its record is one the app can draw", async () => {
    const { it: file, asked } = opened("sunset", { width: 4032, height: 3024 });
    const made = await importPicture(file);
    expect(made.ok).toBe(true);
    if (!made.ok) return;
    expect(asked.keep).toEqual([{ width: 2560, height: 1920 }]);
    expect([made.photo.width, made.photo.height]).toEqual([2560, 1920]);
    expect(made.original).toBe("file:kept.jpg");
    expect(made.photo.original).toBe("file:kept.jpg");
    expect(made.photo.surround.startsWith("data:image/png;base64,")).toBe(true);
    expect(made.photo.focal).toEqual({ x: 0.5, y: 0.5 });
    // a small copy of it for the page that lists backgrounds: kept in the record, so listing opens no file
    expect(made.photo.thumb?.startsWith("data:image/png;base64,")).toBe(true);
    expect(made.photo.thumb?.length).toBeLessThan(60_000);
    // the copy that is measured comes from a middling one, never from the whole picture
    expect(Math.max(asked.pixels[0]?.width ?? 0, asked.pixels[0]?.height ?? 0)).toBe(MID_LONG);
    for (const look of ["dark", "light"] as const)
      for (const band of ["top", "middle", "bottom"] as const) expect(made.photo.colors[look][band]).toMatch(/^#[0-9A-F]{6}$/);
    expect(asked.closed).toBe(1);
  });

  it("the words read over what was made, on the scene's own pixels, for every test scene in both shapes", async () => {
    for (const scene of ["sunset", "night", "snow", "forest", "split", "stripes"])
      for (const size of [
        { width: 3024, height: 4032 },
        { width: 5120, height: 2880 },
      ]) {
        const made = await importPicture(opened(scene, size).it);
        expect(made.ok, scene).toBe(true);
        if (!made.ok) continue;
        // measured as it was planned: on patches a word can sit on (the small copy's own pixels)
        const stored = within(size, STORED_LONG);
        const mid = within(stored, MID_LONG);
        const px = averaged(scenePixels(scene, mid.width, size.width > size.height ? "wide" : "phone") as Pixels, within(stored, SMALL_LONG));
        expect(passes(measure(treat(px, made.photo.dark), MATTE.dark), "dark"), `${scene} dark`).toBe(true);
        if (made.photo.light !== null) expect(passes(measure(treat(px, made.photo.light), MATTE.light), "light"), `${scene} light`).toBe(true);
      }
  }, 120_000);

  it("the words read over the copy that is SHOWN: a striped and a dotted picture, softened as a person sees them", async () => {
    // The floors were worked out on the measured copy softened by a whole patch or nothing, which smoothed stripes and dots far more than the
    // copy on show is: white words measured 5.4:1 over the striped scene and 4.2:1 over the dots, where 7:1 is the promise.
    const dots = (to: { width: number; height: number }): Bytes => {
      // white dots a thirty-sixth of the width across, three dots' width apart, on a dark grey
      const pitch = to.width / 12;
      const data = new Uint8Array(to.width * to.height * 4);
      for (let y = 0; y < to.height; y++)
        for (let x = 0; x < to.width; x++) {
          const near = Math.hypot((x % pitch) - pitch / 2, (y % pitch) - pitch / 2) < pitch / 6;
          data.set(near ? [255, 255, 255, 255] : [64, 64, 64, 255], (y * to.width + x) * 4);
        }
      return { ...to, data };
    };
    const cases: { name: string; size: { width: number; height: number }; file: Opened; encoded: Bytes[] }[] = [];
    for (const size of [
      { width: 1440, height: 2560 },
      { width: 2560, height: 1440 },
    ]) {
      const { it: file, asked } = opened("stripes", size);
      cases.push({ name: `stripes ${size.width}`, size, file, encoded: asked.encoded });
    }
    const dotted: Bytes[] = [];
    cases.push({
      name: "dots",
      size: { width: 720, height: 1280 },
      encoded: dotted,
      file: {
        width: 720,
        height: 1280,
        keep: async (to) => ({ uri: "file:kept.jpg", ...to }),
        pixels: async (to) => dots(to),
        encode: async (px) => {
          dotted.push(px);
          return "file:soft.jpg";
        },
        close() {},
      },
    });
    for (const one of cases) {
      const made = await importPicture(one.file);
      expect(made.ok, one.name).toBe(true);
      if (!made.ok) continue;
      // the softened copy that was written, seen by the patches a word sits on, under the veil the picture was given
      const shown = one.encoded[0];
      expect(shown, `${one.name}: a softened copy was made`).toBeDefined();
      if (shown === undefined) continue;
      const patches = averaged(shown, within(one.size, SMALL_LONG));
      expect(readsOver(extremes(veil(patches, made.photo.dark.dim, "dark"), MATTE.dark), "dark"), `${one.name} dark`).toBe(true);
      if (made.photo.light !== null)
        expect(readsOver(extremes(veil(patches, made.photo.light.dim, "light"), MATTE.light), "light"), `${one.name} light`).toBe(true);
    }
  }, 120_000);

  it("a calm picture is shown as it was kept; a busy one is shown from a softened copy, made once", async () => {
    const calm = opened("night", { width: 3000, height: 6000 });
    const still = await importPicture(calm.it);
    // too little softening to be a pixel of the largest copy there is: none is made
    expect(still.ok && still.photo.dark.blur).toBeLessThan(0.0005);
    expect(still.ok && still.photo.uri).toBe("file:kept.jpg");
    expect(calm.asked.encoded).toHaveLength(0);

    const busy = opened("stripes", { width: 3000, height: 6000 });
    const soft = await importPicture(busy.it);
    expect(soft.ok).toBe(true);
    if (!soft.ok) return;
    expect(soft.photo.dark.blur).toBeGreaterThan(0);
    expect(soft.photo.uri).toBe("file:soft-1.jpg");
    expect(soft.photo.original).toBe("file:kept.jpg");
    expect(busy.asked.encoded).toHaveLength(1);
    // the softened copy is smaller than the kept one, by how soft it is
    const copy = busy.asked.encoded[0] as Bytes;
    expect([copy.width, copy.height]).toEqual(Object.values(softSize({ width: 1280, height: 2560 }, soft.photo.dark.blur)));
    expect(copy.width).toBeLessThan(1280);
    // its hard edges are gone: no step between two neighbours is a quarter of what the stripes' was
    const step = (p: { width: number; height: number; data: ArrayLike<number> }) => {
      let most = 0;
      for (let y = 0; y < p.height; y++)
        for (let x = 1; x < p.width; x++) most = Math.max(most, Math.abs((p.data[(y * p.width + x) * 4] ?? 0) - (p.data[(y * p.width + x - 1) * 4] ?? 0)));
      return most;
    };
    expect(step(copy)).toBeLessThan(step(scenePixels("stripes", copy.width, "phone") as Pixels) / 4);
  }, 120_000);

  it("a phone softens with its own graphics code: asked once, for the softened copy's size and a spread as wide as our own passes", async () => {
    const busy = opened("stripes", { width: 3000, height: 6000 });
    const asked: { size: { width: number; height: number }; sigma: number }[] = [];
    const made = await importPicture({
      ...busy.it,
      async soft(size, sigma) {
        asked.push({ size, sigma });
        return "file:soft-native.jpg";
      },
    });
    expect(made.ok && made.photo.uri).toBe("file:soft-native.jpg");
    expect(made.ok && made.photo.original).toBe("file:kept.jpg");
    expect(busy.asked.encoded).toHaveLength(0);
    expect(asked).toHaveLength(1);
    if (!made.ok) return;
    const size = softSize({ width: 1280, height: 2560 }, made.photo.dark.blur);
    expect(asked[0]?.size).toEqual(size);
    expect(asked[0]?.sigma).toBe(sigmaFor(size.width, size.height, made.photo.dark.blur));
    // only the middling copy's pixels were read: the softened copy's never came into JavaScript
    expect(busy.asked.pixels).toHaveLength(1);
  });

  it("the size is the one the kept picture came out, when a phone gave a turned picture's sides the other way round", async () => {
    const turned = opened("sunset", { width: 4032, height: 3024 }, { keptAs: { width: 1920, height: 2560 } });
    const made = await importPicture(turned.it);
    expect(made.ok && [made.photo.width, made.photo.height]).toEqual([1920, 2560]);
    expect(turned.asked.pixels[0]).toEqual({ width: 288, height: 384 });
  });

  it("a small picture is never enlarged to be kept", async () => {
    const { it: file, asked } = opened("snow", { width: 300, height: 200 });
    const made = await importPicture(file);
    expect(asked.keep).toEqual([{ width: 300, height: 200 }]);
    expect(made.ok && [made.photo.width, made.photo.height]).toEqual([300, 200]);
  });

  it("refuses what it cannot handle, changes nothing, and always lets the file go", async () => {
    expect(await importPicture(null)).toEqual({ ok: false, why: "unreadable" });
    const huge = opened("sunset", { width: 16000, height: 12000 });
    expect(16000 * 12000).toBeGreaterThan(MOST_PIXELS);
    expect(await importPicture(huge.it)).toEqual({ ok: false, why: "too-large" });
    expect(huge.asked.keep).toHaveLength(0);
    expect(huge.asked.closed).toBe(1);
    const empty = opened("sunset", { width: 0, height: 0 });
    expect(await importPicture(empty.it)).toEqual({ ok: false, why: "unreadable" });
    for (const fail of ["keep", "pixels"] as const) {
      const broken = opened("sunset", { width: 4032, height: 3024 }, { fail });
      // a picture that failed after its tidy copy was written hands that file back, so the caller can let it go: it is the picture in the clear
      expect(await importPicture(broken.it)).toEqual(
        fail === "keep" ? { ok: false, why: "unreadable" } : { ok: false, why: "unreadable", leftover: ["file:kept.jpg"] },
      );
      expect(broken.asked.closed).toBe(1);
    }
  });
});

describe("the sizes", () => {
  it("within: the longer side held, the shape kept, never enlarged, never under a pixel", () => {
    expect(within({ width: 4032, height: 3024 }, STORED_LONG)).toEqual({ width: 2560, height: 1920 });
    expect(within({ width: 3024, height: 4032 }, STORED_LONG)).toEqual({ width: 1920, height: 2560 });
    expect(within({ width: 800, height: 600 }, STORED_LONG)).toEqual({ width: 800, height: 600 });
    expect(within({ width: 20000, height: 10 }, 48)).toEqual({ width: 48, height: 1 });
  });

  it("the softened copy: its softening is at least nine of its own pixels where the picture allows, and it is never larger than the limits", () => {
    const stored = { width: 1440, height: 2560 };
    for (const blur of [0.001, 0.004, 0.01, 0.022, 0.044]) {
      const size = softSize(stored, blur);
      const short = Math.min(size.width, size.height);
      expect(short).toBeLessThanOrEqual(SOFT_SHORT);
      expect(size.width / size.height).toBeCloseTo(stored.width / stored.height, 2);
      if (SOFT_RADIUS / blur <= SOFT_SHORT) expect(radiusFor(size.width, size.height, blur)).toBeGreaterThanOrEqual(SOFT_RADIUS - 1);
    }
    // a softer picture needs a smaller copy
    expect(softSize(stored, 0.044).width).toBeLessThan(softSize(stored, 0.01).width);
    // a small kept picture is the most its copy can be
    expect(softSize({ width: 300, height: 200 }, 0.001)).toEqual({ width: 300, height: 200 });
  });
});

describe("the softening a person sees", () => {
  it("spreads at least as far as the reference's one box, in three passes", () => {
    for (let r = 1; r <= 60; r++) {
      const each = passRadius(r);
      const one = ((2 * r + 1) ** 2 - 1) / 12;
      const three = (3 * ((2 * each + 1) ** 2 - 1)) / 12;
      expect(three, `radius ${r}`).toBeGreaterThanOrEqual(one);
      // and not much further: within one pixel of radius a pass
      const less = (3 * ((2 * Math.max(0, each - 1) + 1) ** 2 - 1)) / 12;
      expect(less, `radius ${r}`).toBeLessThan(one);
    }
    expect(passRadius(0)).toBe(0);
  });

  it("the spread asked of a platform's own softening is the three passes' own, and none where they do nothing", () => {
    for (const blur of [0.002, 0.0075, 0.022, 0.044]) {
      const each = passRadius(radiusFor(1080, 1440, blur));
      expect(sigmaFor(1080, 1440, blur) ** 2).toBeCloseTo((3 * ((2 * each + 1) ** 2 - 1)) / 12, 6);
      // never less than the reference's one box
      const r = radiusFor(1080, 1440, blur);
      expect(sigmaFor(1080, 1440, blur) ** 2).toBeGreaterThanOrEqual(((2 * r + 1) ** 2 - 1) / 12);
    }
    expect(sigmaFor(16, 16, 0.01)).toBe(0);
  });

  it("leaves a flat picture as it is, keeps a picture's mean, and never makes a bright patch brighter than the reference leaves it", () => {
    const flat = new Uint8Array(40 * 60 * 4).fill(137);
    expect(soften8(flat, 40, 60, 0.1)).toBe(true);
    expect(new Set(flat).size).toBe(1);

    // a bright square on black
    const w = 96;
    const h = 96;
    const data = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const on = x >= 40 && x < 56 && y >= 40 && y < 56 ? 255 : 0;
        data.set([on, on, on, 255], (y * w + x) * 4);
      }
    const reference = softened({ width: w, height: h, data: Float64Array.from(data) }, 0.08);
    const before = data.reduce((a, b) => a + b, 0);
    soften8(data, w, h, 0.08);
    const after = data.reduce((a, b) => a + b, 0);
    expect(Math.abs(after - before) / before).toBeLessThan(0.01);
    let peak = 0;
    let referencePeak = 0;
    for (let i = 0; i < w * h; i++) {
      peak = Math.max(peak, data[i * 4] ?? 0);
      referencePeak = Math.max(referencePeak, reference.data[i * 4] ?? 0);
    }
    expect(peak).toBeLessThanOrEqual(Math.ceil(referencePeak) + 1);
    // a softening under a pixel does nothing and says so
    expect(soften8(new Uint8Array(16 * 16 * 4), 16, 16, 0.01)).toBe(false);
  });

  it("softens a canvas's bytes and plain bytes to the same picture: neither is lightened", () => {
    // a canvas hands over a clamped byte array, which rounds what a plain one cuts off: every pass rounded up, and a browser's copy came out lighter
    const width = 205;
    const height = 364;
    const plain = new Uint8Array(width * height * 4);
    let seed = 7;
    for (let i = 0; i < plain.length; i += 4) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      const v = 70 + (seed % 41);
      plain.set([v, v, v, 255], i);
    }
    const canvas = new Uint8ClampedArray(plain);
    const mean = (data: ArrayLike<number>) => {
      let sum = 0;
      for (let i = 0; i < data.length; i += 4) sum += data[i] ?? 0;
      return sum / (data.length / 4);
    };
    const before = mean(plain);
    soften8(plain, width, height, 0.022);
    soften8(canvas, width, height, 0.022);
    expect([...canvas]).toEqual([...plain]);
    expect(Math.abs(mean(canvas) - before)).toBeLessThan(0.6);
  });

  it("the reference's two passes are the plain square mean", () => {
    const px = scenePixels("stripes", 24, "phone") as Pixels;
    const r = Math.round(0.1 * 24);
    const soft = softened(px, 0.1);
    for (const [x, y] of [
      [0, 0],
      [5, 9],
      [23, 47],
      [12, 1],
    ] as const) {
      for (let c = 0; c < 3; c++) {
        let sum = 0;
        let n = 0;
        for (let yy = Math.max(0, y - r); yy <= Math.min(px.height - 1, y + r); yy++)
          for (let xx = Math.max(0, x - r); xx <= Math.min(px.width - 1, x + r); xx++) {
            sum += px.data[(yy * px.width + xx) * 4 + c] ?? 0;
            n++;
          }
        expect(soft.data[(y * px.width + x) * 4 + c]).toBeCloseTo(sum / n, 6);
      }
    }
  });
});

describe("averaging a picture smaller", () => {
  it("keeps the mean, never enlarges, and takes the speckle out of fine stripes", () => {
    const px = scenePixels("stripes", 96, "phone") as Pixels;
    const small = averaged(px, { width: 24, height: 48 });
    expect([small.width, small.height]).toEqual([24, 48]);
    const mean = (p: Pixels) => {
      let sum = 0;
      for (let i = 0; i < p.width * p.height; i++) sum += p.data[i * 4] ?? 0;
      return sum / (p.width * p.height);
    };
    expect(mean(small)).toBeCloseTo(mean(px), 3);
    expect(averaged(px, { width: 500, height: 1000 })).toBe(px);
  });
});

describe("the copy that is shown, made again in the editor", () => {
  it("is the picture as it was kept where nothing softens or dots it", async () => {
    const { it: file, asked } = opened("night", { width: 2560, height: 1440 });
    expect(await shownCopy(file, { width: 2560, height: 1440 }, 0, 0)).toBeNull();
    expect(asked.encoded).toHaveLength(0);
  });

  it("a dithered copy is small enough that a dot is about a point, every point of it at an end or between by the strength, and written exactly", async () => {
    const stored = { width: 2560, height: 1440 };
    const size = ditherSize(stored);
    expect(Math.min(size.width, size.height)).toBe(DITHER_SHORT);
    expect(size.width / size.height).toBeCloseTo(2560 / 1440, 2);
    // a picture smaller than that is never enlarged for it
    expect(ditherSize({ width: 300, height: 200 })).toEqual({ width: 300, height: 200 });

    const full = opened("sunset", stored);
    expect(await shownCopy(full.it, stored, 0, 1)).toBe("file:soft-1.png");
    const px = full.asked.encoded[0];
    expect([px?.width, px?.height]).toEqual([size.width, size.height]);
    let ends = 0;
    for (let i = 0; i < size.width * size.height; i++) {
      const v = px?.data[i * 4] ?? 0;
      if (v === 0 || v === 255) ends++;
    }
    expect(ends).toBe(size.width * size.height);

    // softened first where softening is asked, by the platform's own softening where it has one
    const soft = opened("stripes", stored);
    const softer = { ...soft.it, softPixels: async (to: { width: number; height: number }, sigma: number) => ({ ...(await soft.it.pixels(to)), sigma }) };
    let asked = 0;
    const counted = {
      ...softer,
      softPixels: async (to: { width: number; height: number }, sigma: number) => {
        asked = sigma;
        return softer.softPixels(to, sigma);
      },
    };
    expect(await shownCopy(counted, stored, 0.02, 0.5)).toBe("file:soft-1.png");
    expect(asked).toBeCloseTo(sigmaFor(size.width, size.height, 0.02), 6);
  });
});
