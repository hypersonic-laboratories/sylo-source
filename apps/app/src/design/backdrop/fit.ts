/**
 * Where a picture sits in a window of any shape, as a good 16:9 background must look right in a desktop window dragged by its corners.
 * Pure, so the rules are numbers a test walks through every window size.
 *
 *   const place = fit({ width: 2560, height: 1440 }, { width: 900, height: 1200 }, { x: 0.5, y: 0.4 }, 2560 / 2560);
 *   // place.scale, place.x, place.y: the picture's size and top-left in the window; place.surround: its blurred copy shows around it
 *
 * - A person may zoom in on the point (`focal.zoom`, the editor's): the picture is then that many times larger than the window's shape alone gives.
 *
 * - It always covers when it can do so pleasantly: scaled to cover the window, never stretched, the crop sliding around the point the person cares about
 *   (`focal`), which is kept as near the window's middle as covering allows.
 * - Covering has limits. A wide picture in a tall narrow window would be enlarged until little of it is left. So it is never drawn larger than
 *   `MAX_ZOOM` times its stored size, and never cropped to less than `MIN_SEEN` of its area. Past either, it stops growing: it is centred along the
 *   side it no longer covers, whole there, and the window's remainder is the picture's own heavily blurred copy (`surround`), which always covers.
 */

export type Size = { width: number; height: number };
/**
 * A point in the picture, each 0 to 1 from its top-left, and how far the person zoomed in on it (`zoom`: 1 or none, the picture as the window's
 * shape places it; up to `MOST_ZOOM` times that).
 */
export type Focal = { x: number; y: number; zoom?: number };

/** The most a person may zoom in. Past this a kept picture's pixels show, and little of the picture is left. */
export const MOST_ZOOM = 3;

/** A focal point's zoom, held to what there is: 1 where none is kept or it is not a number. */
export function zoomOf(focal: { zoom?: number } | undefined): number {
  const zoom = focal?.zoom;
  return typeof zoom === "number" && Number.isFinite(zoom) ? Math.min(MOST_ZOOM, Math.max(1, zoom)) : 1;
}

/**
 * The most of the picture a window that covers shows at this zoom, as shares of the picture: a part 1/zoom of each side around the point, held
 * inside the picture. A window shows this or a part of it (./plan.ts works a zoomed picture's floors out on it, beside the whole picture's).
 */
export function regionOf(focal: Focal): { x: number; y: number; width: number; height: number } {
  const side = 1 / zoomOf(focal);
  const at = (v: number) => Math.min(1 - side, Math.max(0, (Number.isFinite(v) ? v : 0.5) - side / 2));
  return { x: at(focal.x), y: at(focal.y), width: side, height: side };
}

/** The most a stored picture is enlarged (window points per stored pixel, times the screen's pixels per point: see `fit`'s `density`). */
export const MAX_ZOOM = 2;
/** The least of the picture's area a window may show before it stops growing. */
export const MIN_SEEN = 0.6;

export type Placement = {
  /** Window points per picture pixel. */
  scale: number;
  /** The picture's top-left in the window, in points (zero or less along a side it covers; more than zero along one it does not). */
  x: number;
  y: number;
  /** The picture does not cover the window: its blurred copy, which does, shows around it. */
  surround: boolean;
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/** The share of the picture's area a window shows at `scale`. */
export function seen(picture: Size, window: Size, scale: number): number {
  const w = Math.min(window.width, picture.width * scale);
  const h = Math.min(window.height, picture.height * scale);
  return (w * h) / (picture.width * scale * picture.height * scale);
}

/** The scale at which the picture just covers the window. */
export function coverScale(picture: Size, window: Size): number {
  return Math.max(window.width / picture.width, window.height / picture.height);
}

/**
 * The picture's place in the window. `density`: the screen's pixels per point (2 on most computers, 3 on a phone), so that `MAX_ZOOM` is about what
 * the eye gets: a stored pixel is never spread over more than `MAX_ZOOM` screen pixels each way.
 */
export function fit(picture: Size, window: Size, focal: Focal = { x: 0.5, y: 0.5 }, density = 1): Placement {
  if (picture.width <= 0 || picture.height <= 0 || window.width <= 0 || window.height <= 0) return { scale: 1, x: 0, y: 0, surround: true };
  const cover = coverScale(picture, window);
  const most = MAX_ZOOM / Math.max(1, density);
  // the largest scale, up to covering, that keeps enough of the picture in the window and does not enlarge it too far
  let scale = Math.min(cover, most);
  if (seen(picture, window, scale) < MIN_SEEN) {
    let lo = 0;
    let hi = scale;
    for (let i = 0; i < 40; i++) {
      const mid = (lo + hi) / 2;
      if (seen(picture, window, mid) >= MIN_SEEN) lo = mid;
      else hi = mid;
    }
    scale = lo;
  }
  // a person's own zoom is over what the window's shape gave: theirs to choose, so the limits above (which are about a window's shape) do not hold it
  scale *= zoomOf(focal);
  const w = picture.width * scale;
  const h = picture.height * scale;
  // along a side it covers: the focal point as near the middle as covering allows; along one it does not: centred, whole
  const x = w >= window.width ? clamp(window.width / 2 - clamp(focal.x, 0, 1) * w, window.width - w, 0) : (window.width - w) / 2;
  const y = h >= window.height ? clamp(window.height / 2 - clamp(focal.y, 0, 1) * h, window.height - h, 0) : (window.height - h) / 2;
  return { scale, x, y, surround: w < window.width - 0.5 || h < window.height - 0.5 };
}
