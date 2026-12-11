/**
 * What a picture is like, for a backdrop: how light and how dark it gets, how busy it is, and its colours. Read from a SMALL copy of it (about
 * 32 by 64: each of its pixels is the mean of a patch the size of a word), so a figure here is about an area words could sit on, not about a speck.
 * Pure; ./derive.ts turns the figures into a treatment.
 *
 *   const stats = measure({ width: 32, height: 64, data });   // data: RGBA, 0 to 255
 */
import { parseColor, rgbToHex } from "../color";

import { luminanceOf } from "./luma";

/** A picture's pixels, row by row, four channels each (RGBA, 0 to 255). */
export type Pixels = { width: number; height: number; data: ArrayLike<number> };

/**
 * A part of a picture: its mean luminance, the luminance its darkest and lightest parts reach (`lo` and `hi`: the 2nd and 98th percentile of its
 * patches, so one stray pixel is not the measure and a patch a word could sit on is), and its mean colour.
 */
export type Band = { mean: number; lo: number; hi: number; color: string };

/**
 * The picture measured: as a whole, and in the three bands words sit in (the header's, the page's, the bar's); how busy it is (0 flat, 1 every
 * neighbour different); and up to four of its own colours, the strongest first.
 */
export type Stats = { whole: Band; top: Band; middle: Band; bottom: Band; busy: number; swatches: string[] };

/** The share of a picture's height the header's band and the bar's band each take. */
export const BAND = 0.25;
/** The percentiles a band's darkest and lightest are read at. */
export const EXTREME = 0.02;

/** A pixel's channels, a see-through one laid over `matte` (a transparent PNG has no colour of its own where it is clear). */
function pixelAt(px: Pixels, i: number, matte: readonly [number, number, number]): [number, number, number] {
  const o = i * 4;
  const a = (px.data[o + 3] ?? 255) / 255;
  const r = px.data[o] ?? 0;
  const g = px.data[o + 1] ?? 0;
  const b = px.data[o + 2] ?? 0;
  return a >= 1 ? [r, g, b] : [r * a + matte[0] * (1 - a), g * a + matte[1] * (1 - a), b * a + matte[2] * (1 - a)];
}

function band(px: Pixels, from: number, to: number, matte: readonly [number, number, number]): Band {
  const lums: number[] = [];
  let r = 0;
  let g = 0;
  let b = 0;
  for (let y = from; y < to; y++) {
    for (let x = 0; x < px.width; x++) {
      const c = pixelAt(px, y * px.width + x, matte);
      lums.push(luminanceOf(c[0], c[1], c[2]));
      r += c[0];
      g += c[1];
      b += c[2];
    }
  }
  const n = Math.max(1, lums.length);
  lums.sort((a, z) => a - z);
  const at = (share: number) => lums[Math.min(lums.length - 1, Math.max(0, Math.round(share * (lums.length - 1))))] ?? 0;
  return { mean: lums.reduce((a, z) => a + z, 0) / n, lo: at(EXTREME), hi: at(1 - EXTREME), color: rgbToHex([r / n, g / n, b / n]) };
}

/** How different neighbours are, 0 to 1: the mean step in lightness (the cube root of luminance, as the eye has it) to the right and down. */
function busyness(px: Pixels, matte: readonly [number, number, number]): number {
  const light = new Float64Array(px.width * px.height);
  for (let i = 0; i < light.length; i++) {
    const c = pixelAt(px, i, matte);
    light[i] = Math.cbrt(luminanceOf(c[0], c[1], c[2]));
  }
  let sum = 0;
  let n = 0;
  for (let y = 0; y < px.height; y++) {
    for (let x = 0; x < px.width; x++) {
      const here = light[y * px.width + x] ?? 0;
      if (x + 1 < px.width) {
        sum += Math.abs(here - (light[y * px.width + x + 1] ?? 0));
        n++;
      }
      if (y + 1 < px.height) {
        sum += Math.abs(here - (light[(y + 1) * px.width + x] ?? 0));
        n++;
      }
    }
  }
  return n === 0 ? 0 : sum / n;
}

/** Up to `count` of the picture's own colours: its pixels sorted into coarse bins, a bin weighed by how many it holds and how much colour they have. */
function swatches(px: Pixels, matte: readonly [number, number, number], count: number): string[] {
  const bins = new Map<number, { r: number; g: number; b: number; n: number; chroma: number }>();
  for (let i = 0; i < px.width * px.height; i++) {
    const c = pixelAt(px, i, matte);
    const key = (Math.floor(c[0] / 64) << 4) | (Math.floor(c[1] / 64) << 2) | Math.floor(c[2] / 64);
    const bin = bins.get(key) ?? { r: 0, g: 0, b: 0, n: 0, chroma: 0 };
    bin.r += c[0];
    bin.g += c[1];
    bin.b += c[2];
    bin.n++;
    bin.chroma += Math.max(c[0], c[1], c[2]) - Math.min(c[0], c[1], c[2]);
    bins.set(key, bin);
  }
  return [...bins.values()]
    .filter((bin) => bin.chroma / bin.n >= 24)
    .sort((a, z) => z.chroma * Math.sqrt(z.n) - a.chroma * Math.sqrt(a.n) || z.n - a.n)
    .slice(0, count)
    .map((bin) => rgbToHex([bin.r / bin.n, bin.g / bin.n, bin.b / bin.n]));
}

/**
 * Only the whole picture's darkest and lightest (`Band`'s `lo` and `hi`), for a search that asks it many times (./plan.ts): the same figures `measure`
 * gives, without the rest.
 */
export function extremes(px: Pixels, matte = "#000000"): { lo: number; hi: number } {
  const under = parseColor(matte).rgb;
  const lums = new Float64Array(px.width * px.height);
  for (let i = 0; i < lums.length; i++) {
    const c = pixelAt(px, i, under);
    lums[i] = luminanceOf(c[0], c[1], c[2]);
  }
  lums.sort();
  const at = (share: number) => lums[Math.min(lums.length - 1, Math.max(0, Math.round(share * (lums.length - 1))))] ?? 0;
  return { lo: at(EXTREME), hi: at(1 - EXTREME) };
}

/** The picture measured. `matte`: the colour under its see-through parts (the page's). */
export function measure(px: Pixels, matte = "#000000"): Stats {
  const under = parseColor(matte).rgb;
  const head = Math.max(1, Math.round(px.height * BAND));
  const foot = Math.max(head, px.height - head);
  return {
    whole: band(px, 0, px.height, under),
    top: band(px, 0, head, under),
    // (a copy one pixel high, a picture forty times as wide as it is tall, has no rows between its head and its foot: its middle is all of it)
    middle: foot > head ? band(px, head, foot, under) : head < px.height ? band(px, head, px.height, under) : band(px, 0, px.height, under),
    bottom: band(px, foot < px.height ? foot : Math.max(0, px.height - 1), px.height, under),
    busy: busyness(px, under),
    swatches: swatches(px, under, 4),
  };
}
