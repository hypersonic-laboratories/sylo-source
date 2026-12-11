// The takeover's picture in its frame: the box's whole window fitted to the frame, zoomed up to 3x its own pixels and panned, as
// noVNC's clipped viewport does. Pure numbers, in points; the screen is the box's, in its own pixels.

/** The most the picture is enlarged on screen, in points per box pixel. */
export const MAX_SCALE = 3;

export interface Size {
  readonly width: number;
  readonly height: number;
}

/**
 * The frame the picture is in. `fitHeight`, when it is more than `height`, is the height the picture was fitted to before the keyboard took
 * the bottom: the frame is clipped, and the picture is not rescaled: it keeps its unobscured fit.
 */
export interface Frame extends Size {
  readonly fitHeight?: number;
}

/** The picture: how far zoomed past fitting the frame (1 = whole window in view), and where the box's top-left corner is in the frame. */
export interface Viewport {
  readonly zoom: number;
  readonly x: number;
  readonly y: number;
}

/** How far a window's shape may be from the frame's for it to sit at the frame's top rather than centred (the browser's own bar is where the person looks). */
export const NEAR = 1.08;

/** Whether the screen is nearly the frame's shape: the box follows the viewer to the nearest mode it has, which is never far. */
function near(frame: Frame, screen: Size): boolean {
  const height = Math.max(frame.height, frame.fitHeight ?? 0);
  const byWidth = frame.width / screen.width;
  const byHeight = height / screen.height;
  return Math.max(byWidth, byHeight) / Math.min(byWidth, byHeight) <= NEAR;
}

/**
 * The scale that puts the whole screen in the frame: never cropped, so a window a little taller than the frame is fitted by its height (a
 * sliver of bar at its sides) and one a little shorter by its width (a sliver of bare bottom). The box's screen is the nearest of its modes
 * to the frame's shape, so the two differ by a few percent; hiding that much of the window's bottom hid the page's own controls.
 */
export function fitScale(frame: Frame, screen: Size): number {
  const height = Math.max(frame.height, frame.fitHeight ?? 0);
  if (frame.width <= 0 || height <= 0 || screen.width <= 0 || screen.height <= 0) {
    return 1;
  }
  return Math.min(frame.width / screen.width, height / screen.height);
}

/**
 * The picture's own size in `area`: the screen's shape fitted whole, never cropped and never stretched, so a panel draws the picture alone (no bars
 * of its own colour) and the box's shape, not the panel's, decides how wide it stands. Rounded down, so it never passes the area.
 */
export function pictureSize(area: Size, screen: Size): Size {
  if (area.width <= 0 || area.height <= 0 || screen.width <= 0 || screen.height <= 0) {
    return { width: Math.max(0, area.width), height: Math.max(0, area.height) };
  }
  const k = Math.min(area.width / screen.width, area.height / screen.height);
  return { width: Math.floor(screen.width * k), height: Math.floor(screen.height * k) };
}

/** The most the picture zooms: to 3 points per box pixel, never under 1. */
export function maxZoom(frame: Frame, screen: Size): number {
  return Math.max(1, MAX_SCALE / fitScale(frame, screen));
}

/** Points per box pixel at `zoom`. */
export function scaleOf(frame: Frame, screen: Size, zoom: number): number {
  return fitScale(frame, screen) * zoom;
}

const clampTo = (value: number, min: number, max: number): number => Math.min(max, Math.max(min, value));

/** `view` with its zoom held in range and its corner where the picture still covers the frame, or centred on an axis it doesn't fill. */
export function settle(frame: Frame, screen: Size, view: Viewport): Viewport {
  const zoom = clampTo(view.zoom, 1, maxZoom(frame, screen));
  const scale = scaleOf(frame, screen, zoom);
  const w = screen.width * scale;
  const h = screen.height * scale;
  const x = w <= frame.width ? (frame.width - w) / 2 : clampTo(view.x, frame.width - w, 0);
  // a window that nearly fits sits at the top of its frame, so the browser's own bar is where the person looks for it: at any zoom, so a
  // pinch that closes part of the way (zoom 1.05, say) doesn't leave the picture a few points lower than the whole window sits
  const y = h <= frame.height ? (near(frame, screen) ? 0 : (frame.height - h) / 2) : clampTo(view.y, frame.height - h, 0);
  return { zoom, x, y };
}

/** How much of the frame's own room is kept around a point that `reveal` brings into view: a text field's height, so the whole field is in. */
export const REVEAL_MARGIN = 48;

/**
 * `view` moved the least that brings the box's pixel `at` inside the frame with `margin` to spare on each side; the picture is not zoomed or rescaled.
 * The frame is what the keyboard leaves of the stage, so a field the person touched stays in sight while they type into it. A point already inside is
 * left where it is, and a frame too small for the margin brings the point to its middle.
 */
export function reveal(frame: Frame, screen: Size, view: Viewport, at: { x: number; y: number }, margin: number = REVEAL_MARGIN): Viewport {
  const scale = scaleOf(frame, screen, view.zoom);
  const inset = Math.min(margin, frame.width / 2, frame.height / 2);
  const toward = (placed: number, extent: number): number => (placed < inset ? inset - placed : placed > extent - inset ? extent - inset - placed : 0);
  const dx = toward(view.x + at.x * scale, frame.width);
  const dy = toward(view.y + at.y * scale, frame.height);
  return settle(frame, screen, { zoom: view.zoom, x: view.x + dx, y: view.y + dy });
}

/** The whole window in view. */
export function fitted(frame: Frame, screen: Size): Viewport {
  return settle(frame, screen, { zoom: 1, x: 0, y: 0 });
}

/** The box's pixel under a point of the frame, held inside the screen. */
export function toScreen(frame: Frame, screen: Size, view: Viewport, at: { x: number; y: number }): { x: number; y: number } {
  const scale = scaleOf(frame, screen, view.zoom);
  return {
    x: clampTo((at.x - view.x) / scale, 0, screen.width - 1),
    y: clampTo((at.y - view.y) / scale, 0, screen.height - 1),
  };
}

/** The frame point a box pixel is drawn at. */
export function toFrame(frame: Frame, screen: Size, view: Viewport, at: { x: number; y: number }): { x: number; y: number } {
  const scale = scaleOf(frame, screen, view.zoom);
  return { x: view.x + at.x * scale, y: view.y + at.y * scale };
}

/**
 * One finger dragging the picture by (dx, dy): the picture moves with it as far as it can, and what it can't (past an edge) is returned as
 * `over`, which the person's finger pushes against the page: it scrolls the page.
 */
export function pan(frame: Frame, screen: Size, view: Viewport, dx: number, dy: number): { view: Viewport; over: { x: number; y: number } } {
  const next = settle(frame, screen, { zoom: view.zoom, x: view.x + dx, y: view.y + dy });
  return { view: next, over: { x: dx - (next.x - view.x), y: dy - (next.y - view.y) } };
}

/**
 * A pinch: the zoom at its start times how far the fingers have spread, the box pixel that was under the pinch's centre kept under it as
 * it moves, so the picture grows around the fingers.
 */
export function pinch(
  frame: Frame,
  screen: Size,
  start: Viewport,
  anchor: { x: number; y: number },
  centre: { x: number; y: number },
  spread: number,
): Viewport {
  const zoom = clampTo(start.zoom * spread, 1, maxZoom(frame, screen));
  const scale = scaleOf(frame, screen, zoom);
  return settle(frame, screen, { zoom, x: centre.x - anchor.x * scale, y: centre.y - anchor.y * scale });
}
