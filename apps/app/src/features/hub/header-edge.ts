/**
 * The Hub's pinned header: where it sits and how far its fade reaches. Pure, so a test reads exactly what is drawn (frame.tsx draws it).
 *
 * Every screen of the Hub keeps its top row (Back, Chats, Search; on a wide window the title row with its search field) pinned while the page scrolls under it,
 * as the chat's header is: the row floats on the page's own colour and the content dissolves into it through the app's one header fade (ui/EdgeFade, nav/tab-edge.ts
 * `headerFadeHeight`), coming in as the page scrolls under it and absent at rest.
 */
import { headerFadeHeight } from "../../nav/tab-edge";

/** A round control's size (parts.tsx RoundButton). */
export const ROUND = 40;
/** The room above the row, from the page's safe area: a phone keeps it close to the status bar, a wide window drops it to the mockups' desktop frame. */
export const HEADER_TOP = { phone: 4, wide: 30 } as const;

/** The pinned row's height before it has been measured: the room above it and its tallest control. */
export function headerRest(wide: boolean): number {
  return (wide ? HEADER_TOP.wide : HEADER_TOP.phone) + ROUND;
}

/** The fade's height from the window's top for a row `rowHeight` tall (measured, else headerRest) under a safe area `safeTop` tall. */
export function hubFadeHeight(safeTop: number, rowHeight: number, web: boolean): number {
  return headerFadeHeight(safeTop, safeTop + rowHeight, web);
}
