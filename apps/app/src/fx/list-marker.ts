/**
 * A list item's marker column: how wide it is, and why it can never wrap.
 *
 * The marker ("1.", "36.", "•") sits in a row beside the item's words. It used to be a Text with a fixed `width` (24): a marker wider than that wrapped its
 * full stop onto a second line ("36" over "."), in every face at every size where two digits and the full stop are wider than 24 points (measured: 31 of
 * a 40-item list's markers, in Chrome). A fixed width is the wrong tool for text: the width of "36." depends on the face, the size and the person's
 * text-size setting, and no number written down here can follow all three.
 *
 * So the marker has no width at all. It is as wide as its text needs (`flexShrink: 0`: nothing in the row can squeeze it, and a Text with no fixed width
 * lays its one line out whole), and its text is padded on the left with figure spaces (U+2007, which every face sets as wide as a digit) up to two
 * digits: "1." is " 1." and "36." is "36." in a column of the same width in any face at any size, with the full stops lined up and the words starting at
 * one edge. A third digit simply makes its marker's column one digit wider. The padding is its own span, not selectable (`markerParts`), so a list copied from
 * the web or the desktop carries "1." and never an invisible figure space before it (CommonMark reads " 1." as no list item). The gap after the marker is a
 * `marginEnd`, so in a right-to-left paragraph it falls on the words' side on the web as it does on native. Pure, so a test reads exactly what is drawn.
 */

/** The figure space: as wide as a digit in a face with tabular figures (the markers set `tabular-nums`). */
export const FIGURE_SPACE = "\u2007";
/** The least digits a numbered column holds: the parser's two ("1." to "99."). */
export const MIN_DIGITS = 2;
/** A bullet's column, in ems (one glyph and the air after it). */
export const BULLET_EM = 1.06;
/** The air between a numbered marker and the words, in points. */
export const ORDERED_GAP = 4;

export type MarkerStyle = {
  readonly minWidth?: number;
  /** The air after the marker, on the side the words are: the end edge, so it follows the writing direction on the web as it does on native. */
  readonly marginEnd: number;
  readonly flexShrink: 0;
};

/** How many digits lead a marker ("36." is 2). */
export function digitsOf(marker: string): number {
  return (marker.match(/^\d+/)?.[0] ?? "").length;
}

/**
 * The marker in two parts: the figure spaces that pad a numbered one to `MIN_DIGITS` digits (their only job is the column's width, so they are never
 * selectable: a drag across a list on the web or the desktop must not copy them into a pasted note), and the marker itself, a bullet as it is.
 */
export function markerParts(marker: string, ordered: boolean): { readonly pad: string; readonly marker: string } {
  return { pad: ordered ? FIGURE_SPACE.repeat(Math.max(0, MIN_DIGITS - digitsOf(marker))) : "", marker };
}

/** The marker as read in one piece: the padding and the marker. */
export function markerText(marker: string, ordered: boolean): string {
  const parts = markerParts(marker, ordered);
  return parts.pad + parts.marker;
}

/**
 * The marker's style at a type size of `fontPx` points (the type token's size times the person's text scale, capped where the token caps it). A
 * numbered marker has no width of its own (its padded text is the column); a bullet holds one glyph's room.
 */
export function markerStyle(ordered: boolean, fontPx: number): MarkerStyle {
  return ordered ? { marginEnd: ORDERED_GAP, flexShrink: 0 } : { minWidth: Math.ceil(fontPx * BULLET_EM), marginEnd: 0, flexShrink: 0 };
}
