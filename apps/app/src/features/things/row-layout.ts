/**
 * The columns every task row shares (./TaskRow.tsx), and the lists and pages that line up with them: a mark, an emoji, the words. One place, so a
 * to-do, a run and a section heading start at the same x.
 */

/**
 * The mark's column (a box or a ring), and the gap to what follows it, down the left edge of every list. Together they are the 44 pt touch
 * column of the mark (the box left in it, in the page margin's line), so the touch is inside the row and not clipped on Android.
 */
export const MARK_COL = 20;
export const MARK_GAP = 24;
/** The emoji's column, and the gap to the words beside it. */
export const EMOJI_COL = 28;
export const EMOJI_GAP = 10;
/** The room above and below a row's words inside its press area, so the mark (outside it) is pushed down by the same. */
export const BODY_PAD = 6;

/** A mark's touch column: 44 pt wide and tall (the 20 pt mark, then the gap), above the row's body, so the body never takes the touch. */
export const markTouch = (top: number) => ({ width: MARK_COL + MARK_GAP, minHeight: 44, zIndex: 1, paddingTop: top, alignItems: "flex-start" as const });
/**
 * Above this text scale (xxxLarge and up) a time or a disc moves under its title, so a long title wraps between words instead of
 * breaking inside one beside a neighbour that grew as well ("Dent / ist, a / mor / ning" at AX5).
 */
export const STACK_AT = 1.35;
