/** The shorter side (dp) from which a screen is large: Android's own cut (smallest width 600dp) for tablets and unfolded foldables. */
export const LARGE_SCREEN_DP = 600;

/** Phones stay in portrait; a tablet or an unfolded foldable turns to any side. Read from the short side, so a turn never changes the answer. */
export function isLargeScreen(width: number, height: number): boolean {
  return Math.min(width, height) >= LARGE_SCREEN_DP;
}

/**
 * Which way the screen may turn: a tablet or an unfolded foldable turns to any side, a phone stays upright, except while a screen that wants the long side
 * is open (the browser's viewer), where it turns as its sensor says. Folding or unfolding does not change that: a foldable folded under an open viewer stays
 * free to turn.
 */
export type TurnRule = "free" | "sensor" | "upright";

export function turnRule(large: boolean, landscapeWanted: boolean): TurnRule {
  if (large) {
    return "free";
  }
  return landscapeWanted ? "sensor" : "upright";
}

/**
 * Whether the browser's viewer lays itself out for a phone turned on its side (the page whole at the left, the buttons in a column at its right). A tablet
 * or an unfolded foldable keeps the layout it has in portrait, a centred column (it has the width for it, and the rail is a phone's).
 */
export function usesRail(large: boolean, windowWidth: number, windowHeight: number): boolean {
  return !large && windowWidth > windowHeight;
}
