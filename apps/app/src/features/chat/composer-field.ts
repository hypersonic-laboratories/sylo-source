/**
 * The composer field's box. The capsule's row is `row` tall (the 44 pt hit height) and the field's single line is `lineHeight`; the field is exactly
 * the row when it holds one line, its text centred in it. A field that sets no line height of its own takes the font's (21 pt at 17 on Android, not
 * the type scale's 24), so its box came out 2 pt short of the row, sat at the capsule's foot, and its words sat low. The hint ("Message Max") is drawn
 * by the composer on one line (`HINT_LINES`): the platform's own wraps a long one ("Message in <a long name>") onto a second line.
 */
export const HINT_LINES = 1;

/**
 * Where the field's words start in the capsule (the hint and what you type share it). After the "+" (the chat's composer) they start 4 pt past the button's
 * own 44 pt hit area. With nothing before the field (a composer that has chips over it and no "+": Remote's) they start where the chips' own words and glyphs
 * do, so the placeholder, what you type and the chips over them share one left edge: the chips' row inset plus a chip's own padding. The chips (the Remote
 * app's `Tools`, `Chip`) read these two, so the edge cannot drift from them.
 */
export const TOOLS_INSET = 10;
export const CHIP_INSET = 10;
export const FIELD_START_AFTER_BUTTON = 4;
export const FIELD_START_ALONE = TOOLS_INSET + CHIP_INSET;
export const fieldStart = (afterButton: boolean): number => (afterButton ? FIELD_START_AFTER_BUTTON : FIELD_START_ALONE);

export function fieldBox(row: number, lineHeight: number): { minHeight: number; lineHeight: number; paddingVertical: number } {
  return { minHeight: row, lineHeight, paddingVertical: (row - lineHeight) / 2 };
}

/**
 * How far the "+", the mic and the send circle sit above the capsule's foot so they centre on the field's one-line box. The row is the 44 pt hit
 * height at the default text size, and grows with the text size (the field is taller at 200%: its words fill it), while the buttons stay `hit`
 * tall at the foot of a multi-line field; lifted by half the difference they sit on the line the words sit on at every size.
 */
export function buttonLift(row: number, hit: number): number {
  return Math.max(0, (row - hit) / 2);
}

/**
 * The capsule's one-line row, from a hidden one-line probe set in the field's type style (`probe`: its measured height, the line the text size gives).
 * The row is that line and the field's own padding (`fieldBox`: half of what `row` is taller than `lineHeight`, each side), at least `row` (the 44 pt hit
 * height). It never comes from the field's own layout: a multi-line field that is cleared reports its tall box for a layout pass, and the buttons would
 * be lifted to the middle of every field after it.
 */
export function oneLineRow(probe: number, row: number, lineHeight: number): number {
  return Math.max(row, probe + (row - lineHeight));
}

/**
 * The field's tallest box, and a nudge of it. A phone's `clear` sends React Native no state update, so the layout does not measure the field again and a multi-line
 * field keeps the box of the lines it held (an empty composer about 3 lines tall until a key); on the Code thread's composer this came up in about half of the sends
 * with a four-line message. A change of a layout style makes it measure again, so each clear (`relayouts`, ./use-field-text.ts) moves the maximum by a quarter of a
 * point every other time: nothing is that tall in a field of at most `maxLines`, and the shrink is measured from the text the field now holds.
 */
export function fieldMaxHeight(maxLines: number, lineHeight: number, row: number, relayouts: number): number {
  return lineHeight * maxLines + (row - lineHeight) + (relayouts % 2) * RELAYOUT_NUDGE;
}
export const RELAYOUT_NUDGE = 0.25;
