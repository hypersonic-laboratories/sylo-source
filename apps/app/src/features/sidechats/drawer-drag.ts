// The phone's sidebar drag (SideDrawer.tsx), in its one number: 0 shut … 1 open. Past open it resists as a rubber band; shut stays shut.
// Apart from the drawer so the arithmetic is tested without a screen.
import { rubberband, unrubberband } from "../../design/rubberband";

/** Where the drawer shows for a drag's raw progress (where the finger alone would put it). */
export function dragShown(raw: number, width: number): number {
  "worklet";
  return raw <= 0 ? 0 : raw <= 1 ? raw : 1 + rubberband((raw - 1) * width, width) / width;
}

/** The raw progress a drag picks up from with the drawer showing `shown`: grabbed past open (mid-spring), it stays where it is. */
export function dragFrom(shown: number, width: number): number {
  "worklet";
  return shown <= 1 ? shown : 1 + unrubberband((shown - 1) * width, width) / width;
}

/** A fling: the release speed (sidebar widths per second) past which the drawer goes the way the finger was thrown. */
export const FLING = 0.6;
/** How far back (pt) the finger must come from its farthest point to have turned round: a tremor or the last bit of a drag is not a turn. */
export const HEADING_DEAD = 6;
/** How far (of the sidebar's width) a drag must have moved the drawer for the way the finger was heading to settle it. */
export const COMMIT = 0.12;

/** Where the finger is heading: -1 shut, +1 open, 0 not yet moved; `far` is its farthest point (pt) since the heading last changed. */
export type Heading = { dir: -1 | 0 | 1; far: number };

/**
 * The heading after the finger is at `x` (pt, the drag's translation). It flips only once the finger has come `HEADING_DEAD` back from its farthest point,
 * by distance and never by time, and starts as the way of the first movement. Returns `h` itself when nothing changed.
 */
export function headingStep(h: Heading, x: number): Heading {
  "worklet";
  if (h.dir === 0) return x === 0 ? h : { dir: x > 0 ? 1 : -1, far: x };
  if (h.dir === 1) {
    if (h.far - x >= HEADING_DEAD) return { dir: -1, far: x };
    return x > h.far ? { dir: 1, far: x } : h;
  }
  if (x - h.far >= HEADING_DEAD) return { dir: 1, far: x };
  return x < h.far ? { dir: -1, far: x } : h;
}

/**
 * Whether a released drag settles open. A fling goes the way it was thrown. Otherwise a drag that moved the drawer by `COMMIT` goes where the finger was
 * heading: the lift often reports no speed at all (the finger slowed before it left the glass), and the half-way mark alone shut a deliberate drag across
 * a third of the screen. Anything shorter goes by the half-way mark. `v` is in sidebar widths per second, `p` and `from` are 0 shut … 1 open.
 */
export function settleOpen(v: number, p: number, from: number, heading: number): boolean {
  "worklet";
  if (Math.abs(v) > FLING) return v > 0;
  if (heading !== 0 && Math.abs(p - from) >= COMMIT) return heading > 0;
  return p > 0.5;
}
