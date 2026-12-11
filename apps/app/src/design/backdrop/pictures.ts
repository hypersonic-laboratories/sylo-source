/**
 * Test pictures made in code (nothing of anyone's is committed): the hard cases a person's own picture can be, small, as ./measure.ts reads one.
 * For tests, and for a developer's built-in background (dev/backdrop-fixture.ts); nothing a person uses loads this.
 */
import type { Pixels } from "./measure";

export const W = 24;
export const H = 48;

type Paint = (x: number, y: number) => readonly [number, number, number] | readonly [number, number, number, number];

/** A picture `W` by `H` from a rule for each pixel. */
export function picture(paint: Paint, width = W, height = H): Pixels {
  const data = new Float64Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const c = paint(x, y);
      const o = (y * width + x) * 4;
      data[o] = c[0];
      data[o + 1] = c[1];
      data[o + 2] = c[2];
      data[o + 3] = c[3] ?? 255;
    }
  }
  return { width, height, data };
}

/** A seeded random (mulberry32): the same seed, the same picture, so a failure names its seed and is seen again. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const grey = (v: number) => [v, v, v] as const;

/** The named hard cases. */
export const PICTURES: Record<string, Pixels> = {
  black: picture(() => grey(0)),
  white: picture(() => grey(255)),
  midGrey: picture(() => grey(128)),
  checkerboard: picture((x, y) => grey((x + y) % 2 === 0 ? 255 : 0)),
  noise: (() => {
    const rand = seeded(11);
    return picture(() => [rand() * 255, rand() * 255, rand() * 255]);
  })(),
  lightTopDarkBottom: picture((_, y) => grey(y < H / 2 ? 240 : 12)),
  darkTopLightBottom: picture((_, y) => grey(y < H / 2 ? 12 : 240)),
  leftRight: picture((x) => grey(x < W / 2 ? 235 : 20)),
  red: picture(() => [230, 30, 40]),
  blue: picture(() => [30, 60, 220]),
  yellow: picture(() => [250, 225, 40]),
  softGradient: picture((_, y) => {
    const t = y / (H - 1);
    return [80 + 90 * t, 120 + 60 * t, 200 - 80 * t];
  }),
  // a night photograph with a lamp in it: a few patches of white on dark
  darkWithWhiteSpot: picture((x, y) => grey(Math.hypot(x - 6, y - 9) < 4 ? 255 : 14)),
  // a snow scene with one dark figure
  lightWithBlackSpot: picture((x, y) => grey(Math.hypot(x - 15, y - 30) < 4 ? 0 : 242)),
  // a sticker: a shape on nothing
  transparent: picture((x, y) => (Math.hypot(x - 12, y - 24) < 9 ? [240, 120, 60, 255] : [0, 0, 0, 0])),
  pale: picture((x, y) => [236 + ((x * 3 + y) % 8), 232 + ((x + y * 2) % 10), 226 + ((x * 5 + y) % 12)]),
};

/** A random picture: a ground, a gradient over it, a few blobs of any colour, and some grain. Covers flat, split, spotted and busy pictures alike. */
export function randomPicture(seed: number): Pixels {
  const rand = seeded(seed);
  const base = [rand() * 255, rand() * 255, rand() * 255];
  const tilt = [(rand() - 0.5) * 300, (rand() - 0.5) * 300, (rand() - 0.5) * 300];
  const blobs = Array.from({ length: Math.floor(rand() * 5) }, () => ({
    x: rand() * W,
    y: rand() * H,
    r: 1 + rand() * 10,
    c: rand() < 0.3 ? (rand() < 0.5 ? [255, 255, 255] : [0, 0, 0]) : [rand() * 255, rand() * 255, rand() * 255],
  }));
  const grain = rand() < 0.4 ? rand() * 120 : 0;
  const across = rand() < 0.5;
  return picture((x, y) => {
    const t = across ? x / (W - 1) : y / (H - 1);
    let c = [base[0]! + tilt[0]! * t, base[1]! + tilt[1]! * t, base[2]! + tilt[2]! * t];
    for (const blob of blobs) if (Math.hypot(x - blob.x, y - blob.y) < blob.r) c = [...blob.c];
    const n = (rand() - 0.5) * grain;
    return [Math.min(255, Math.max(0, c[0]! + n)), Math.min(255, Math.max(0, c[1]! + n)), Math.min(255, Math.max(0, c[2]! + n))];
  });
}
