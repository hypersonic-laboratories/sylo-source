/**
 * The fold: on a phone or a tablet column the graph sits under the title, and once the lists have scrolled past it, it folds to a slim strip
 * pinned at the top ("‹ This week › · 143 facts · Open graph"), so the period stays in reach and the picture is one press away.
 *
 * A pure function of the scroll offset and where the graph ends, with a little hysteresis so a finger resting at the edge doesn't flicker
 * the strip in and out.
 */

/** How far before the graph's bottom edge (pt) the strip starts to show: the last of the picture is still in view as it comes. */
export const FOLD_LEAD = 24;
/** The band (pt) around the edge in which the strip keeps what it was. */
export const FOLD_BAND = 16;

export function foldedAt(offset: number, graphBottom: number, was: boolean): boolean {
  if (graphBottom <= 0) return false;
  const edge = graphBottom - FOLD_LEAD;
  if (offset > edge + FOLD_BAND) return true;
  if (offset < edge - FOLD_BAND) return false;
  return was;
}

/**
 * What the graph's frame loop is told. A tab stays mounted behind the others and behind the pages pushed over it, so the loop runs only
 * while this screen is the one in front (`screenFocused`), and the phone's fold pauses it while the strip stands in for the picture.
 */
export function graphGate(input: { screenFocused: boolean; folded: boolean }): { focused: boolean; paused: boolean } {
  return { focused: input.screenFocused, paused: input.folded };
}
