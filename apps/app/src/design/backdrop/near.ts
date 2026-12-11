/**
 * The part of a picture a person zoomed in on, as pixels the floors can be worked out on (./plan.ts). A zoomed window shows a small part of the
 * picture large, so a bright corner too small to matter in the whole picture can be most of what is behind the words: the floors of a zoomed
 * picture are the whole picture's and this part's, whichever asks for more.
 *
 *   const part = partShown(scaledFor(mid, focal), focal);   // about `long` on its longer side: a patch of it is a patch a word sits on
 *
 * Two steps, so the caller can soften between them (the softening is the whole picture's, so it is laid before the part is cut out).
 */
import { type Focal, regionOf, zoomOf } from "./fit";
import type { Pixels } from "./measure";
import { averaged } from "./shrink";

/** `mid` (a middling copy of the whole picture) averaged down so that the part a zoomed window shows comes out about `long` on its longer side. */
export function scaledFor(mid: Pixels, focal: Focal, long: number): Pixels {
  const want = long * zoomOf(focal);
  const scale = Math.min(1, want / Math.max(mid.width, mid.height));
  return averaged(mid, { width: Math.max(1, Math.round(mid.width * scale)), height: Math.max(1, Math.round(mid.height * scale)) });
}

/** The part of `px` a window zoomed in on `focal` shows at most (./fit.ts `regionOf`), cut out as it is: at least a pixel each way. */
export function partShown(px: Pixels, focal: Focal): Pixels {
  const part = regionOf(focal);
  const width = Math.max(1, Math.min(px.width, Math.round(part.width * px.width)));
  const height = Math.max(1, Math.min(px.height, Math.round(part.height * px.height)));
  const left = Math.max(0, Math.min(px.width - width, Math.round(part.x * px.width)));
  const top = Math.max(0, Math.min(px.height - height, Math.round(part.y * px.height)));
  const data = new Float64Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const from = ((top + y) * px.width + left + x) * 4;
      const to = (y * width + x) * 4;
      data[to] = px.data[from] ?? 0;
      data[to + 1] = px.data[from + 1] ?? 0;
      data[to + 2] = px.data[from + 2] ?? 0;
      data[to + 3] = px.data[from + 3] ?? 255;
    }
  }
  return { width, height, data };
}
