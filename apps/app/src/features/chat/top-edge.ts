/**
 * Chat's top edge: how the transcript meets the header. Pure, no React; ChatHeader.tsx draws it (ui/EdgeFade), Transcript.tsx and
 * Transcript.web.tsx take the list's top room from it.
 *
 * The header floats over the thread and is a fade, not a band (ui/edgeFadeCurve.ts has the measured curve): messages stay sharp,
 * with no blur and no tint, and fade to the page's own colour through one smooth gradient that is strongest at the window's top and gone at the line
 * the first message rests on. The bust, the pill and the buttons float on the page itself, and a message scrolled up under them has all but left.
 * The same on every platform: no blur on any of them, none for Reduce Transparency to switch off.
 *
 *   window top ──┬─ page colour, whole (alpha 1) over the status bar (ui/edgeFadeCurve.ts `fadeStopsBelowStrip`): nothing reads under the clock
 *   bust, pill   ──┤  easing out over the whole header, a straight smooth line, no plateau
 *   resting line ──┴─ clear from here down: messages are sharp
 *
 * That is a window with no status bar (the web, the desktop apps). On a phone the fade is the status bar's (ui/edgeFadeCurve.ts `fadeHeight`, `BELOW_STRIP`,
 * `heldStrip`): whole over the clock, gone a short way under the strip, so a message under the bust, the pill and the buttons is read as it is until it
 * reaches the status bar. A fade over the whole header once began too early on a phone.
 *
 * The first message rests below the working pill (the status line open), always: the list's top room is sized for the open pill, idle or
 * not, so a turn starting or ending never moves it and a message never rests against the pill's glass (`restGap`). A window with no status bar (the
 * web, a phone on its side) keeps a thin EDGE_MIN at its edge until the header has been measured.
 */

import { EDGE_MIN, fadeHeight, REST_CLEAR, stripHeight } from "../../ui/edgeFadeCurve";
import { DEFAULT_AVATAR_SIZE, headerGeometry, PILL_REST_H } from "./avatar-size";

// the fade's height is one definition for every header (ui/edgeFadeCurve.ts): the chat's and the tabs' are both `fadeHeight`
export { EDGE_MIN, fadeHeight, REST_CLEAR, stripHeight };

/** Points between the header's lower edge and the first resting line, at least. */
export const TOP_GAP = 16;

/**
 * The bar's own foot: the room under the name pill's resting box (ChatHeader's `center` bottom padding). The open pill's status line hangs
 * below the bar's measured bottom by its height less this (`pillHang`), so the header's real bottom edge is the bar's plus that hang.
 */
export const BAR_FOOT = 6;

/** The hang of the status line at the default text size (a 16 pt caption line), until the real one is measured: the first frame already has the room it keeps. */
export const DEFAULT_HANG = 10;

/** The status line's height at the default text size (caption's 16 pt line): what ChatHeader measures on a default screen. */
export const DEFAULT_LINE = 16;

/** ChatHeader's room above the bust: a phone's safe area already clears the status bar (2 below it); a browser window has none, so the web keeps 14 of its own. */
export const TOP_PAD_NATIVE = 2;
export const TOP_PAD_WEB = 14;

/**
 * The fade a default Chat header (the default avatar, at the base screen height, the status line at its default size) draws, from the window's top:
 * the number every tab page's fade is held to (nav/tab-edge.ts), so the dissolve is the same length on every page of the app. `topPad` is the bar's room
 * above the bust (TOP_PAD_NATIVE on a phone, TOP_PAD_WEB on the web).
 */
export function defaultFadeHeight(safeTop: number, topPad: number): number {
  const geo = headerGeometry(DEFAULT_AVATAR_SIZE, 44);
  const bar = safeTop + topPad + (geo.bust ?? 0) - geo.tuck + PILL_REST_H + BAR_FOOT;
  return fadeHeight(safeTop, bar + pillHang(DEFAULT_LINE));
}

/** How far the open name pill's status line hangs below the bar's measured bottom, for a status line `lineHeight` points tall (0 until measured). */
export function pillHang(lineHeight: number): number {
  return lineHeight > 0 ? Math.max(0, Math.ceil(lineHeight) - BAR_FOOT) : 0;
}

/** Points between the bar's measured bottom and the first resting line: REST_CLEAR below the open pill's foot (never less than TOP_GAP). */
export function restGap(hang: number): number {
  return Math.max(TOP_GAP, Math.ceil(hang) + REST_CLEAR);
}

/**
 * The header's height as the transcript should read it: the bar's measured height, plus what the open pill's status line needs beyond TOP_GAP
 * so the first message rests clear of the pill's foot whether the pill is open or not (the room never changes as a turn starts or ends).
 */
export function headerFoot(barHeight: number, hang: number): number {
  return barHeight + (restGap(hang) - TOP_GAP);
}

/**
 * The header's foot before the header has been measured: what ChatHeader will report for an idle bar, worked out from the same
 * pieces (the bust over the pill, the pill's resting box, the bar's foot, the hanging status line), so the transcript's first layout already rests
 * where it will stay and a measured bar moves nothing. `topPad` is ChatHeader's room above the bust;  The glass buttons float over the bar (absolutely placed), so they add nothing to its height, hidden bust or not.
 */
export function expectedHeaderFoot(safeTop: number, topPad: number, geo: { bust: number | null; tuck: number; pillTop: number; pillMinH: number }): number {
  const row = geo.bust === null ? geo.pillTop + Math.max(PILL_REST_H, geo.pillMinH) : geo.bust - geo.tuck + PILL_REST_H;
  return headerFoot(safeTop + topPad + row + BAR_FOOT, pillHang(DEFAULT_LINE));
}

/** The list's top room (its content's top padding) for a header `headerHeight` tall: the first message rests below the header. */
export function restingTop(headerHeight: number): number {
  return headerHeight + TOP_GAP;
}
