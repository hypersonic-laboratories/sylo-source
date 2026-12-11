/**
 * Dithering: a picture drawn in a few flat colours, its shades made of a regular pattern of dots (an ordered dither, the 8 by 8 Bayer pattern). A
 * person's own choice in the editor, from none to full. Done in place on a picture's bytes, on a copy small enough that a dot is a point or so on
 * the screen (./import.ts `DITHER_SHORT`), which is also what makes the dots a look and not a shimmer.
 *
 *   dither8(bytes, width, height, 0.6);   // `bytes`: RGBA, 8 bits each, changed in place
 *
 * Each channel of each point goes to black or to full, by whether it is over the pattern's threshold there, and `strength` is how far it is moved
 * toward that end. A patch keeps its mean (the pattern's thresholds are spread evenly), so the picture's colours stay where they were; what the
 * floors allow for is that any one point may now be at an end (./derive.ts `liftOf`).
 */

/** The 8 by 8 Bayer pattern: every number from 0 to 63 once, each quarter as evenly filled as the whole. */
const BAYER: readonly number[] = (() => {
  let m = [0];
  let n = 1;
  while (n < 8) {
    const next = new Array<number>(n * n * 4);
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const v = (m[y * n + x] ?? 0) * 4;
        next[y * 2 * n + x] = v;
        next[y * 2 * n + x + n] = v + 2;
        next[(y + n) * 2 * n + x] = v + 3;
        next[(y + n) * 2 * n + x + n] = v + 1;
      }
    }
    m = next;
    n *= 2;
  }
  return m;
})();

/** A point's threshold, 0 to 255 (exclusive of both ends, so black stays black and full stays full). */
export function thresholdAt(x: number, y: number): number {
  return (((BAYER[(y & 7) * 8 + (x & 7)] ?? 0) + 0.5) / 64) * 255;
}

/** Dithers RGBA bytes in place by `strength` (0 none, 1 full). The clear channel is left as it is. Returns whether anything was done. */
export function dither8(data: Uint8Array | Uint8ClampedArray, width: number, height: number, strength: number): boolean {
  const s = Math.min(1, Math.max(0, Number.isFinite(strength) ? strength : 0));
  if (!(s > 0) || width < 1 || height < 1) return false;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const t = thresholdAt(x, y);
      const o = (y * width + x) * 4;
      for (let c = 0; c < 3; c++) {
        const v = data[o + c] ?? 0;
        const end = v > t ? 255 : 0;
        data[o + c] = Math.round(v + (end - v) * s);
      }
    }
  }
  return true;
}
