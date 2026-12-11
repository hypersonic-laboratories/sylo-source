/**
 * Grain: a fine speckle over a person's picture, their own choice in the editor (a noise slider). It also hides the steps a
 * smooth, heavily dimmed picture shows on some screens. One small square of specks, made once in code and laid edge to edge over the picture, under
 * its veil (ui/PhotoScene.tsx, ui/SkyBackdrop.tsx), at the strength chosen: nothing is baked into the picture, so changing it is free.
 *
 * Each speck is white or black, as clear as chance has it, and half of each: the picture's mean stays where it was. At the layer's strength `g` a
 * speck moves its point at most `g` of the way to white or black, which is what ./derive.ts `liftOf` tells the floors.
 */
import { pngDataUri } from "./png";

/** The square's side, in points: large enough that the eye finds no repeat in it. */
export const GRAIN_TILE = 96;

/**
 * The grain layer's own size: the whole of what it covers. React Native (and react-native-web) make an Image source's width and height the
 * Image's own size, ahead of the style, and `absoluteFill`'s edges alone don't beat that: without this the layer was one square in the top-left
 * corner. How often the square repeats comes from the picture's own pixels (`grainTile`'s scale), not from the source's size.
 */
export const GRAIN_FILL = { width: "100%", height: "100%" } as const;

/** A small generator of repeatable chance (mulberry32): the same grain on every device and at every launch. */
function chance(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** The square's pixels: RGBA, white or black, the clear channel by chance. */
export function grainPixels(side = GRAIN_TILE, seed = 0x5a1e): { width: number; height: number; data: Uint8Array } {
  const next = chance(seed);
  const count = side * side;
  // in pairs, one white and one black of the same strength, so the mean is exact and not only likely; then every speck to a place by chance
  const specks = new Array<{ white: boolean; a: number }>(count);
  for (let i = 0; i < count; i += 2) {
    const a = Math.floor(next() * 256);
    specks[i] = { white: true, a };
    if (i + 1 < count) specks[i + 1] = { white: false, a };
  }
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    const held = specks[i];
    specks[i] = specks[j] as { white: boolean; a: number };
    specks[j] = held as { white: boolean; a: number };
  }
  const data = new Uint8Array(count * 4);
  specks.forEach((speck, i) => {
    const v = speck.white ? 255 : 0;
    data[i * 4] = v;
    data[i * 4 + 1] = v;
    data[i * 4 + 2] = v;
    data[i * 4 + 3] = speck.a;
  });
  return { width: side, height: side, data };
}

/**
 * The square at `scale` pixels to a speck: the same 96 × 96 specks, each a block of about `scale` pixels on a side (`GRAIN_TILE * scale` rounded).
 * A phone draws a picture's pixels as its own device pixels (an iPhone decodes it at the screen's scale, Android tiles the bitmap as it is), so a
 * square meant to repeat every 96 points must be 96 points' worth of device pixels there: scale = the screen's pixel ratio. The web lays the
 * square at its own pixels as CSS pixels: scale 1.
 */
export function grainPixelsAt(scale = 1): { width: number; height: number; data: Uint8Array } {
  const base = grainPixels();
  const side = Math.max(1, Math.round(GRAIN_TILE * scale));
  if (side === GRAIN_TILE) return base;
  const data = new Uint8Array(side * side * 4);
  for (let y = 0; y < side; y++) {
    const from = Math.min(GRAIN_TILE - 1, Math.floor((y * GRAIN_TILE) / side));
    for (let x = 0; x < side; x++) {
      const i = (from * GRAIN_TILE + Math.min(GRAIN_TILE - 1, Math.floor((x * GRAIN_TILE) / side))) * 4;
      const o = (y * side + x) * 4;
      data[o] = base.data[i] as number;
      data[o + 1] = base.data[i + 1] as number;
      data[o + 2] = base.data[i + 2] as number;
      data[o + 3] = base.data[i + 3] as number;
    }
  }
  return { width: side, height: side, data };
}

const tiles = new Map<number, string>();
/** The square as a picture's address at `scale` pixels to a speck (`grainPixelsAt`), made the first time each size is asked for. */
export function grainTile(scale = 1): string {
  const side = Math.max(1, Math.round(GRAIN_TILE * scale));
  let uri = tiles.get(side);
  if (uri === undefined) {
    uri = pngDataUri(grainPixelsAt(side / GRAIN_TILE));
    tiles.set(side, uri);
  }
  return uri;
}
