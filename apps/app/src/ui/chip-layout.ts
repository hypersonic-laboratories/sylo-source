/**
 * How a strip of chips and pills lays out, as plain style objects (no React Native, so the render guard draws these very objects in a browser:
 * ./chip.render.test.ts). Three rules, each from a measured failure at the system's largest text size:
 *
 * - A word inside a chip never breaks inside itself and never gives up room: one line, as wide as it is (`word`). Android hands a Text the room its
 *   siblings left, and a word that does not fit that room is cut at the letter ("Feature / d", the Mepedia strip at 2.0), never at the word.
 * - A strip of chips wraps (`row`): the chip that does not fit with the others goes to the next line whole. A strip that runs on past the screen's edge
 *   draws its last chip half out of the window; a strip that shrinks its chips cuts their words. Only a name, the one open-ended part of a chip, gives way (`name`).
 * - A chip is never wider than its strip (`chip`), so its name has a room to give way in, whatever the width or the text size.
 */
export const chipLayout = {
  /** The strip: chips side by side, the next line when one does not fit. */
  row: { flexDirection: "row", flexWrap: "wrap", alignItems: "center", columnGap: 12, rowGap: 6 },
  /** One chip: its parts in a line, never wider than the strip. */
  chip: { flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "100%" },
  /** A word of the chip that is always shown whole. */
  word: { flexShrink: 0 },
  /** The open-ended part of the chip (a page's name): it is the part that gives way, at a word, when the strip is short. */
  name: { flexShrink: 1, minWidth: 0 },
} as const;
