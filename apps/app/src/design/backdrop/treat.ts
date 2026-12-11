/**
 * A treatment applied to pixels, as plainly as it can be written: an optional tint, the softening, then the veil. This is the REFERENCE for what the
 * app bakes into a picture (a phone's image tools and a browser's canvas do the same three steps their own way), and what the tests and the random
 * pictures run, so the figures in ./derive.ts are proven on real pixels. Pure, and written for a small copy (./soften8.ts softens the large one a person sees).
 */
import { parseColor } from "../color";

import { type Look, MAX_TINT, type Tint, type Treatment, veiled } from "./derive";
import type { Pixels } from "./measure";

export { MAX_TINT, type Tint };

/** The radius, in a copy's own pixels, of a softening given as a share of its shorter side. */
function radiusOf(px: Pixels, blur: number): number {
  return Math.round(blur * Math.min(px.width, px.height));
}

/**
 * A mean of each pixel's square neighbourhood (a box blur: what softening is taken for here). Edges take what is there. Done across, then down: a
 * square's mean is the mean down of the means across, as every row of the square is as wide as the next, so this is the same picture as the plain
 * two-deep loop gave, in a pass over the pixels for each direction.
 */
export function softened(px: Pixels, blur: number): Pixels {
  const r = radiusOf(px, blur);
  if (r < 1) return px;
  const { width, height } = px;
  const across = new Float64Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let c = 0; c < 4; c++) {
      let sum = 0;
      let n = 0;
      // the window over x - r .. x + r, slid along the row
      for (let x = 0; x <= Math.min(r, width - 1); x++) {
        sum += px.data[(y * width + x) * 4 + c] ?? 0;
        n++;
      }
      for (let x = 0; x < width; x++) {
        across[(y * width + x) * 4 + c] = sum / n;
        const enters = x + r + 1;
        if (enters < width) {
          sum += px.data[(y * width + enters) * 4 + c] ?? 0;
          n++;
        }
        const leaves = x - r;
        if (leaves >= 0) {
          sum -= px.data[(y * width + leaves) * 4 + c] ?? 0;
          n--;
        }
      }
    }
  }
  const out = new Float64Array(width * height * 4);
  for (let x = 0; x < width; x++) {
    for (let c = 0; c < 4; c++) {
      let sum = 0;
      let n = 0;
      for (let y = 0; y <= Math.min(r, height - 1); y++) {
        sum += across[(y * width + x) * 4 + c] ?? 0;
        n++;
      }
      for (let y = 0; y < height; y++) {
        out[(y * width + x) * 4 + c] = sum / n;
        const enters = y + r + 1;
        if (enters < height) {
          sum += across[(enters * width + x) * 4 + c] ?? 0;
          n++;
        }
        const leaves = y - r;
        if (leaves >= 0) {
          sum -= across[(leaves * width + x) * 4 + c] ?? 0;
          n--;
        }
      }
    }
  }
  return { width, height, data: out };
}

/** The picture washed with `tint` (unchanged for none). */
export function tinted(px: Pixels, tint: Tint | null): Pixels {
  if (tint === null || !(tint.strength > 0)) return px;
  const { rgb } = parseColor(tint.color);
  const s = Math.min(MAX_TINT, tint.strength);
  const data = new Float64Array(px.width * px.height * 4);
  for (let i = 0; i < px.width * px.height; i++) {
    const o = i * 4;
    for (let c = 0; c < 3; c++) data[o + c] = (px.data[o + c] ?? 0) * (1 - s) + (rgb[c] ?? 0) * s;
    data[o + 3] = px.data[o + 3] ?? 255;
  }
  return { width: px.width, height: px.height, data };
}

/** The picture under a veil of strength `dim`: black for the dark look, white for the light one. */
export function veil(px: Pixels, dim: number, look: Look): Pixels {
  const out = new Float64Array(px.width * px.height * 4);
  for (let i = 0; i < px.width * px.height; i++) {
    const o = i * 4;
    for (let c = 0; c < 3; c++) out[o + c] = veiled(px.data[o + c] ?? 0, dim, look);
    out[o + 3] = px.data[o + 3] ?? 255;
  }
  return { width: px.width, height: px.height, data: out };
}

/**
 * The picture with every point moved `lift` of the way toward the end that is hardest for `look`'s words: white for the dark look (white words),
 * black for the light one. What grain and dithering can do to a point at their worst (./derive.ts `liftOf`).
 */
export function lifted(px: Pixels, lift: number, look: Look): Pixels {
  if (!(lift > 0)) return px;
  const t = Math.min(1, lift);
  const end = look === "dark" ? 255 : 0;
  const out = new Float64Array(px.width * px.height * 4);
  for (let i = 0; i < px.width * px.height; i++) {
    const o = i * 4;
    for (let c = 0; c < 3; c++) {
      const v = px.data[o + c] ?? 0;
      out[o + c] = v + (end - v) * t;
    }
    out[o + 3] = px.data[o + 3] ?? 255;
  }
  return { width: px.width, height: px.height, data: out };
}

/**
 * The picture with `treatment` in it, in the order the app bakes it: the tint, the softening, the veil. The veil's strength must have been worked out
 * for the tinted and softened picture (./plan.ts does), because softening spreads a small bright or dark spot into a larger one.
 */
export function treat(px: Pixels, treatment: Treatment, tint: Tint | null = null): Pixels {
  return veil(softened(tinted(px, tint), treatment.blur), treatment.dim, treatment.look);
}
