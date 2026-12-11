/**
 * A picture's pixels made smaller by averaging: every pixel of the small copy is the mean of the block of the large one it stands for. A phone's and
 * a browser's own shrinking skip pixels when a picture is made many times smaller, which leaves a speckle that reads as busyness; the copy the
 * floors are measured on (./import.ts) is made this way from a middling one, so it is the same on every platform.
 */
import type { Size } from "./fit";
import type { Pixels } from "./measure";

/** `px` at `size`: never enlarged (a picture already that small is returned as it is). */
export function averaged(px: Pixels, size: Size): Pixels {
  const width = Math.max(1, Math.min(px.width, Math.round(size.width)));
  const height = Math.max(1, Math.min(px.height, Math.round(size.height)));
  if (width === px.width && height === px.height) return px;
  const out = new Float64Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const y0 = Math.floor((y * px.height) / height);
    const y1 = Math.max(y0 + 1, Math.floor(((y + 1) * px.height) / height));
    for (let x = 0; x < width; x++) {
      const x0 = Math.floor((x * px.width) / width);
      const x1 = Math.max(x0 + 1, Math.floor(((x + 1) * px.width) / width));
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let yy = y0; yy < y1; yy++) {
        for (let xx = x0; xx < x1; xx++) {
          const o = (yy * px.width + xx) * 4;
          r += px.data[o] ?? 0;
          g += px.data[o + 1] ?? 0;
          b += px.data[o + 2] ?? 0;
          a += px.data[o + 3] ?? 0;
        }
      }
      const n = (y1 - y0) * (x1 - x0);
      const o = (y * width + x) * 4;
      out[o] = r / n;
      out[o + 1] = g / n;
      out[o + 2] = b / n;
      out[o + 3] = a / n;
    }
  }
  return { width, height, data: out };
}
