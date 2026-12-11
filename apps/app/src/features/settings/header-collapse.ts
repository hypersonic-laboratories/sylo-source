/**
 * How Settings' phone header changes as its page scrolls (./SettingsHeader `SettingsBar`): pure numbers, so a test reads what a phone draws.
 *
 * It is one switch. While the page's large title is in view the header is the page's own: the title, with its button beside it. Once the title has
 * scrolled most of the way off (`COLLAPSE_AT` points), the header becomes the bar: the same words small on the button's line, on the page's colour.
 * The switch is a soft fade on a clock, the same both ways, so a page left half scrolled is never left half faded, and scrolling back down undoes it.
 * `shown` below is that fade, 0 (the page's own) to 1 (the bar).
 */
import { SCROLL_RAMP } from "../../nav/tab-edge";

/** On Settings' first page, the air between the header's row and the large title under it (./SettingsHeader `contentTop`). */
export const TITLE_AIR = 16;

/**
 * Scrolled points at which the header switches: the large title (under the row, `TITLE_AIR` below it) has gone up under the row by most of its own
 * line, and the first card is reaching the row.
 */
export const COLLAPSE_AT = TITLE_AIR + 22;

/** The same as the scroll edge's progress (nav/tab-edge `scrollProgress`), which is what the page's scroller writes. */
export const COLLAPSE_PROGRESS = COLLAPSE_AT / SCROLL_RAMP;

/** How long the switch takes, each way (design/motion `duration.fast`). */
export const SWITCH_MS = 250;

/** The large title has gone by this much of the switch, and the small one starts here: the two are never read at once. */
export const LARGE_GONE = 0.45;
export const SMALL_FROM = 0.35;

/** The large title's opacity `shown` of the way through the switch. */
export function largeOpacity(shown: number): number {
  "worklet";
  return Math.min(1, Math.max(0, 1 - shown / LARGE_GONE));
}

/** The small title's. */
export function smallOpacity(shown: number): number {
  "worklet";
  return Math.min(1, Math.max(0, (shown - SMALL_FROM) / (1 - SMALL_FROM)));
}

/** The air under the button's row that is still the page's colour whole. */
const UNDER_ROW = 8;
/** The least the ground eases away over, under its solid part. */
const MIN_TAIL = 28;

/**
 * The bar's box: `top` where the button's row starts (the page's own top inset, so the button stands where the title's row keeps its place), `solid` how far
 * down the page's colour is whole (the row and a breath under it), `fade` the whole ground's height. The fade holds its colour for at most `holdShare` of its
 * height (ui/edgeFadeCurve `MAX_HOLD_SHARE`), so it is made tall enough for the whole row to be inside that share.
 */
export function barGeometry(top: number, row: number, holdShare: number): { top: number; solid: number; fade: number } {
  const solid = top + row + UNDER_ROW;
  return { top, solid, fade: Math.ceil(Math.max(solid / holdShare, solid + MIN_TAIL)) };
}
