/**
 * Hit areas: how far a small control's press reaches past what it draws, so a finger or a pointer finds it without anything moving.
 *
 *   slopToReach(16)                 // 9: a 16 pt mark plus 9 on each side is 34
 *   inlineHit(17, 13)               // a "[1]" citation in a line of text: { paddingVertical: 11, paddingHorizontal: 9, marginHorizontal: -9 }
 *
 * - The least a control is to press, anywhere in the app, is 34 pt (MIN_TARGET); where a screen's own rule is the app's 44 (layout.hit),
 *   it asks for that.
 * - A Pressable's `hitSlop` does this on the phones. react-native-web ignores `hitSlop`, so on the web a small control was as small as it
 *   looks; there the reach is drawn by an invisible box (features/feed/WebHit) or, for a link inside a line of text, by padding.
 * - A link inside a line of text (a citation) can't take a box or a slop: its padding is the reach. Padding above and below an inline box
 *   never moves the line, and padding at its sides is taken back by a negative margin as wide, so the words stay exactly where they were.
 */

import { layout } from "../design/tokens";

/** The least a control is to press (pt). */
export const MIN_TARGET = 34;

/**
 * The least a control on a surface whose own rule is the app's 44 (layout.hit, Apple's and Material's floor) is to press, in each direction. Phone calls (the
 * Calls list, the call's dock and screen, a Settings stepper) hold to it: one binding, never a second literal. It is the laid-out box that has to be this
 * big: on the web `hitSlop` is ignored, so a 32 pt button with a slop of 6 is still 32 to a pointer.
 */
export const HIT_TARGET = layout.hit;

/** The least a whole row (a choice in a sheet, a line that opens something) is tall to press: 48, the Android guideline, a little over layout.hit. */
export const ROW_TARGET = 48;

/** How far past each side a control `size` pt across must reach to be `target` pt to press (none when it already is). */
export function slopToReach(size: number, target: number = MIN_TARGET): number {
  return Math.max(0, Math.ceil((target - size) / 2));
}

/** The padding (and the margin taking its sides back) that makes an inline link `width` × `height` pt `target` pt to press each way. */
export function inlineHit(
  width: number,
  height: number,
  target: number = MIN_TARGET,
): { paddingVertical: number; paddingHorizontal: number; marginHorizontal: number } {
  const across = slopToReach(width, target);
  return { paddingVertical: slopToReach(height, target), paddingHorizontal: across, marginHorizontal: -across };
}

/**
 * A citation as Mepedia draws it ("[1]", at 11 to 12 pt) is about 17 × 13 on the web at its smallest (measured); this is its reach, for
 * the web only (the phones can't pad or slop a link inside a line of text).
 */
export const CITE_HIT = inlineHit(17, 13);

/** A chip (features/settings/controls Chips) as drawn: 36 pt tall at the default text size. */
export const CHIP_HEIGHT = 36;

/**
 * How far past its drawn box a chip's own box reaches, above and below, to be ROW_TARGET to press: 6 for a 36 pt chip. It is the chip's own
 * box (padding), not a slop: the web ignores `hitSlop`, and on Android a slop never reaches past the parent's bounds, so the first and last
 * row of chips would stay 36. The group's rows overlap by twice this and the group takes it back at its ends, so nothing is drawn differently.
 */
export const CHIP_REACH = slopToReach(CHIP_HEIGHT, ROW_TARGET);
