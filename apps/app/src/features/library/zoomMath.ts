// The arithmetic of a pinch on the lightbox's picture, apart from Reanimated so Node tests it (ported from Sylo RS's lightbox, where it fixed the picture jumping when the
// fingers let go). The picture sits in a frame; the frame's centre is the origin, `s` scales the picture about it and (x, y) moves it. The worklets in Zoomable.tsx call
// the functions marked "worklet".

export type View = { s: number; x: number; y: number };

/**
 * A pinch as the picture follows it. `from` is the view the pinch (or its latest re-grip) started from, with the focal point then, and `base` the gesture's own scale at
 * that moment: the picture's scale is `from.s * scale / base`, so a re-grip never rescales it.
 *
 * Why it exists: on Android the pinch gesture ignores the platform's end-of-scale and stays active until the LAST finger lifts, so after the first finger comes off it keeps
 * sending updates whose focal point is the one finger left, not the middle of the two: the picture jumped by half the span between the fingers, then followed the lone
 * finger. While fewer than two fingers are down the picture holds still; when two are down again it carries on from where it is.
 */
export type PinchState = { live: boolean; base: number; from: { s: number; x: number; y: number; fx: number; fy: number } };
export type PinchEvent = { scale: number; focalX: number; focalY: number; pointers: number };

/** The state a pinch starts in (its first activation, two fingers down): the view now, the focal point from the frame's centre. */
export function pinchStart(cur: View, focalX: number, focalY: number, hw: number, hh: number): PinchState {
  "worklet";
  return { live: true, base: 1, from: { s: cur.s, x: cur.x, y: cur.y, fx: focalX - hw, fy: focalY - hh } };
}

/**
 * The next state and, with two or more fingers down, the view the fingers ask for (unclamped: scale `s` may be outside the range, the caller rubber-bands it). With fewer
 * than two fingers `view` is null: leave the picture where it is.
 */
export function pinchStep(st: PinchState, cur: View, e: PinchEvent, hw: number, hh: number): { st: PinchState; view: View | null } {
  "worklet";
  if (e.pointers < 2) return { st: st.live ? { ...st, live: false } : st, view: null };
  const state = st.live ? st : { ...pinchStart(cur, e.focalX, e.focalY, hw, hh), base: e.scale };
  const f = state.from;
  const k = (f.s * e.scale) / state.base;
  const px = e.focalX - hw;
  const py = e.focalY - hh;
  // the point first under the fingers stays under them, wherever they go
  return { st: state, view: { s: k, x: px - ((f.fx - f.x) * k) / f.s, y: py - ((f.fy - f.y) * k) / f.s } };
}

/** The one-finger pull (down to close) sits a gesture out when it starts while a pinch has fingers down: the finger a pinch leaves behind is the pinch's, not a pull. */
export function pullIgnored(pinchLive: boolean): boolean {
  "worklet";
  return pinchLive;
}

/** After a trackpad pinch (ctrl + wheel) the plain wheel events that follow are the fingers lifting and the system's momentum, not a wheel turned on purpose. */
export const PINCH_TAIL_MS = 700;
/** While such a stream keeps coming it stays swallowed, until it has been quiet this long. */
export const PINCH_TAIL_GAP_MS = 250;

/** What one wheel event at `t` does to the "quiet after a pinch" window that ends at `until` (0 before any pinch), and whether to drop it. */
export function wheelTail(until: number, t: number, ctrl: boolean): { until: number; swallow: boolean } {
  if (ctrl) return { until: t + PINCH_TAIL_MS, swallow: false };
  if (t < until) return { until: Math.max(until, t + PINCH_TAIL_GAP_MS), swallow: true };
  return { until, swallow: false };
}
