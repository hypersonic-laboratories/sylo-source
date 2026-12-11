// The size of the page a view shows, and of the picture of it. Pure numbers: how a picture's pixels and the CSS size it is labelled with are kept the same thing,
// so a tap at a point of the picture lands on that point of the page. The page itself is one size for the life of the task (display.ts `PAGE_METRICS`): a view
// never lays it out.

/** A page's viewport in CSS pixels. */
export interface Size {
  readonly width: number;
  readonly height: number;
}

/** Whether two sizes are the same one (none is only the same as none). */
export function sameSize(a: Size | undefined, b: Size | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && a.width === b.width && a.height === b.height);
}

/** What `Page.getLayoutMetrics` says of the viewport the page is shown in, as far as a picture needs it. */
export interface LayoutMetrics {
  readonly cssVisualViewport?: {
    readonly pageX?: number;
    readonly pageY?: number;
    readonly clientWidth?: number;
    readonly clientHeight?: number;
  };
}

/** How a picture of the page is taken: its CSS size, the region of the page it covers and the scale that holds its longest side to `maxEdge` pixels. */
export interface Geometry {
  readonly width: number;
  readonly height: number;
  readonly clip: { readonly x: number; readonly y: number; readonly width: number; readonly height: number; readonly scale: number };
}

const MAX_SIDE = 0xffff;

/**
 * The picture's geometry from the page's own metrics, taken in the same breath as the picture: its size is the viewport the page has at that moment, and
 * the clip covers exactly that, so the picture's pixels are the labelled size times `scale` whatever the window, the display or the emulation did meanwhile.
 * Undefined when the page says nothing usable.
 *
 * A clip is in the page's own CSS pixels, so a picture taken with it holds the whole page and nothing beside it.
 */
export function pictureGeometry(metrics: LayoutMetrics | undefined, maxEdge: number): Geometry | undefined {
  const view = metrics?.cssVisualViewport;
  const w = view?.clientWidth;
  const h = view?.clientHeight;
  if (view === undefined || typeof w !== "number" || typeof h !== "number" || !Number.isFinite(w) || !Number.isFinite(h) || w < 1 || h < 1) {
    return undefined;
  }
  const finite = (value: number | undefined): number => (typeof value === "number" && Number.isFinite(value) ? value : 0);
  const scale = Math.min(1, Math.max(1, maxEdge) / Math.max(w, h));
  return {
    width: Math.min(Math.round(w), MAX_SIDE),
    height: Math.min(Math.round(h), MAX_SIDE),
    clip: { x: finite(view.pageX), y: finite(view.pageY), width: w, height: h, scale },
  };
}

/** How far a picture's pixel shape may be from the shape of the size it is labelled with before it is a different picture (a crop, not a smaller copy). */
const SHAPE_TOLERANCE = 0.03;

/** Whether a JPEG of `pixels` can be a picture of the whole of a page `labelled` wide and tall: the same shape, to a few percent for the rounding of a scaled copy. */
export function showsWhole(pixels: Size, labelled: Size): boolean {
  if (!(pixels.width > 0) || !(pixels.height > 0) || !(labelled.width > 0) || !(labelled.height > 0)) {
    return true;
  }
  const a = pixels.width / pixels.height;
  const b = labelled.width / labelled.height;
  return Math.abs(a - b) / b <= SHAPE_TOLERANCE;
}
