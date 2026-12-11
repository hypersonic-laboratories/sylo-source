/**
 * A tab page's top edge: how far the header fade reaches, and how much of it shows. Pure, so a test reads exactly what is drawn (TabTitle.tsx draws it).
 *
 * The fade is the chat header's, at the chat's length: ui/edgeFadeCurve.ts `fadeHeight` is the one definition of a fade's height, and the chat's default header
 * (features/chat/top-edge.ts `defaultFadeHeight`) is the length every page holds to, so moving between the chat and a tab the dissolve is the same, and a
 * window with no status bar (the web: `safeTop` 0) gets the same long ramp as a phone's. A first line scrolling up under the title leaves through the
 * curve over that length, not sliced under a 20 pt strip. A page whose title row would reach lower than that (a large title, a tall face) takes its own
 * foot plus REST_CLEAR.
 *
 * The title is page content (it scrolls away with the page), so the fade comes in as the page scrolls under it: at rest nothing is drawn and the title
 * stands on the page, exactly as the chat's fade waits for a message to pass under its header (`veil`).
 */
import { layout } from "../design/tokens";
import { headerGeometry } from "../features/chat/avatar-size";
import { defaultFadeHeight, expectedHeaderFoot, TOP_PAD_NATIVE, TOP_PAD_WEB } from "../features/chat/top-edge";
import { fadeHeight } from "../ui/edgeFadeCurve";
import { FRAME } from "./frame-geometry";

/** The air under the title row before the page's first line (TabTitle's row margin). */
export const TITLE_BELOW = 8;

/** The scroll (points) over which the fade comes in: a title row's height, so the title has left as the fade is whole. */
export const SCROLL_RAMP = 56;

/** The tab fade's height from the window's top, for a page on the web (no status bar to clear) or not, with the title row `titleTop` below the status bar. */
export function tabFadeHeight(safeTop: number, titleTop: number, web: boolean): number {
  return headerFadeHeight(safeTop, safeTop + titleTop + FRAME.titleRow + TITLE_BELOW, web);
}

/**
 * The fade under a phone's tab header (Chat's header, `room` points tall under the safe area's top: ./tab-head.ts): to the header's foot and REST_CLEAR
 * past it, never shorter than the chat's default, so at the default avatar it is exactly the chat's fade.
 */
export function tabHeadFadeHeight(safeTop: number, room: number, web: boolean): number {
  return headerFadeHeight(safeTop, safeTop + room, web);
}

/**
 * The room a phone's tab header takes under the safe area's top before it is measured (./tab-head.ts): Chat's header, for an avatar of `size` on a
 * screen `screenHeight` tall, with `topPad` above the bust (TOP_PAD_NATIVE on a phone, TOP_PAD_WEB on the web), to the foot the transcript keeps on Chat.
 */
export function tabHeadRoom(size: string | null | undefined, screenHeight: number, topPad: number): number {
  return expectedHeaderFoot(0, topPad, headerGeometry(size, layout.hit, screenHeight));
}

/**
 * The fade's height from the window's top for any page header whose foot is `foot` points from the window's top (a tab's title row, the Hub's pinned row): its own
 * foot plus REST_CLEAR, never shorter than the chat's default header's, so the dissolve is the same length on every page of the app.
 */
export function headerFadeHeight(safeTop: number, foot: number, web: boolean): number {
  return Math.max(fadeHeight(safeTop, foot), defaultFadeHeight(safeTop, web ? TOP_PAD_WEB : TOP_PAD_NATIVE));
}

/** How much of the fade is drawn for a page scrolled `offset` points: none at rest (and when pulled past the top), whole once it has scrolled a title row. */
export function scrollProgress(offset: number): number {
  "worklet";
  return Math.min(1, Math.max(0, offset / SCROLL_RAMP));
}
