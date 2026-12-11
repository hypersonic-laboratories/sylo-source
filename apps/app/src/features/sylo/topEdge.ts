import { MAX_HOLD_SHARE } from "../../ui/edgeFadeCurve";

/**
 * Your Sylo's top edge: what is drawn over the page's top while its content scrolls under the status bar, the Close and Settings buttons.
 * One rule for all of it: at rest there is nothing. The avatar sits uncovered at the top; a scrim comes in only once the page
 * has been scrolled, and it is the header fade (the ground over sharp text, eased out, no blur), never a slab of the ground colour. Pure numbers, so the
 * scroll handler can run them on the UI thread and a test can read them.
 */

/** Scroll the avatar keeps clear of any scrim, then the scroll over which the status-bar scrim comes in. */
export const EDGE_REST = 12;
export const EDGE_RAMP = 36;
/** The band of the floating Close and Settings buttons under the status bar: 8 of space and the 44 of the button. */
export const EDGE_BUTTONS = 8 + 44;
/** The least the scrim eases out below that band; its strength is the header fade's (ui/edgeFadeCurve.ts). */
export const EDGE_UNDER = 32;
/** The room kept under the pill when Customize brings it into view. */
export const PILL_BELOW = 14;

/**
 * What EdgeFade is given: the status bar and the whole band of the floating buttons held opaque (Mepedia's pages do the same, nav/TabTitle ScrollEdge), so nothing
 * scrolled under them shows between or around them, then the curve over EDGE_UNDER.
 */
export function edgeFade(safeTop: number): { strip: number; height: number } {
  const strip = safeTop + EDGE_BUTTONS;
  // a fade holds at most MAX_HOLD_SHARE of its height opaque, so it is made tall enough for the whole band to be held
  return { strip, height: Math.max(strip + EDGE_UNDER, Math.ceil(strip / MAX_HOLD_SHARE)) };
}

function clamp01(x: number): number {
  "worklet";
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

/** The status-bar scrim's opacity at a scroll offset: nothing at rest (and while overscrolled), full only once the page is well on its way up. */
export function edgeOpacity(scrollY: number): number {
  "worklet";
  return clamp01((scrollY - EDGE_REST) / EDGE_RAMP);
}

/** Whether the page has left its rest at all: the scrims are not even in the tree before that. */
export function pastRest(scrollY: number): boolean {
  "worklet";
  return scrollY > 1;
}
