/**
 * The softening a person sees: the large copy of their picture, softened in place on its own bytes. ./treat.ts `softened` is the reference the
 * floors are proven on (one box, on a small copy, in floating point); this is the same softening made for a picture of a million pixels on a phone:
 * whole numbers, no second picture in memory, and three narrower passes in place of one wide one, which spread as far and leave a bright point
 * round where one box leaves it square.
 *
 *   soften8(bytes, width, height, 0.012);   // `bytes`: RGBA, 8 bits each, changed in place
 */

/** How many passes: three boxes are near enough a bell curve that no square shows. */
export const PASSES = 3;

/** The box radius ./treat.ts gives a softening on a copy this size: a share of its shorter side. */
export function radiusFor(width: number, height: number, blur: number): number {
  return Math.round(blur * Math.min(width, height));
}

/**
 * The radius of each of `PASSES` boxes that together spread at least as far as one box of radius `r`: a box 2r+1 wide spreads by ((2r+1)² − 1) / 12,
 * and spreads add, so each pass needs a third of that, rounded up (never less soft than the floors were worked out for).
 */
export function passRadius(r: number): number {
  if (r < 1) return 0;
  const wide = 2 * r + 1;
  const each = Math.sqrt((wide * wide - 1) / PASSES + 1);
  return Math.max(1, Math.ceil((each - 1) / 2));
}

/**
 * The same softening as a bell curve's spread (its sigma), in a copy's own pixels: what a platform that can soften natively is asked for (a phone's
 * Skia, far faster than the passes below in a phone's JavaScript). As wide as `soften8`'s three passes, so never less soft than the floors assume.
 */
export function sigmaFor(width: number, height: number, blur: number): number {
  const r = passRadius(radiusFor(width, height, blur));
  if (r < 1) return 0;
  const wide = 2 * r + 1;
  return Math.sqrt((PASSES * (wide * wide - 1)) / 12);
}

/** One box along one direction, for every line: `step` between a line's pixels, `count` of them, `lines` lines `stride` apart. */
function pass(data: Uint8Array | Uint8ClampedArray, line: Uint8Array, r: number, count: number, step: number, lines: number, stride: number): void {
  for (let l = 0; l < lines; l++) {
    const base = l * stride;
    for (let c = 0; c < 3; c++) {
      for (let i = 0; i < count; i++) line[i] = data[base + i * step + c] ?? 0;
      let sum = 0;
      let n = 0;
      for (let i = 0; i <= Math.min(r, count - 1); i++) {
        sum += line[i] ?? 0;
        n++;
      }
      for (let i = 0; i < count; i++) {
        // cut to a whole number here: a canvas's bytes (a clamped array) round what they are given where a plain byte array cuts it off, and with
        // the half already added that rounded every pass up, lightening a browser's softened copy by two or three levels of 255
        data[base + i * step + c] = Math.floor((sum + (n >> 1)) / n);
        const enters = i + r + 1;
        if (enters < count) {
          sum += line[enters] ?? 0;
          n++;
        }
        const leaves = i - r;
        if (leaves >= 0) {
          sum -= line[leaves] ?? 0;
          n--;
        }
      }
    }
  }
}

/**
 * Softens RGBA bytes in place by `blur` (a share of the shorter side, as everywhere in ./derive.ts). The clear channel is left as it is: a picture
 * is flattened before it comes here. Returns whether anything was done (a softening under one pixel here is none).
 */
export function soften8(data: Uint8Array | Uint8ClampedArray, width: number, height: number, blur: number): boolean {
  const r = passRadius(radiusFor(width, height, blur));
  if (r < 1 || width < 2 || height < 2) return false;
  const line = new Uint8Array(Math.max(width, height));
  for (let k = 0; k < PASSES; k++) {
    pass(data, line, r, width, 4, height, width * 4);
    pass(data, line, r, height, width * 4, width, 4);
  }
  return true;
}
