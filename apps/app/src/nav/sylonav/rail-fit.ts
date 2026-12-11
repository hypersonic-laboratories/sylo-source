/**
 * What the rail's height holds, as arithmetic (pure, so it is tested as it is; Rail.web.tsx draws its CSS from the same numbers, so the room and the picture
 * cannot drift apart). The rail is a column: the sidebar's button at its top, the docked apps, a divider, the apps that are not docked, and at its foot the
 * desktop app's update, this week's Sparks and the menu (in the slot your Sylo's face had).
 * How many apps it docks is not a number anyone picked: it is what fits above the divider once the divider and the apps below it still have their place.
 */

/** An app's place in the rail: a square a pointer or a finger finds. */
export const CELL = 44;
/**
 * The air between two places. Sylo RS's rail, measured on the same screen: its places are a 44 square (the glyph 24) on a 58 pitch, so 14 of air, a third of a
 * place; at 4 the column read as a stack of buttons rather than a list of apps.
 */
export const GAP = 14;
/** The rail's own padding, top and bottom, and the list's inside it. */
export const PAD_TOP = 10;
export const PAD_BOTTOM = 14;
export const LIST_PAD = 8;
/** The sidebar's button at the top: a place like an app's. Its room is kept while an app's page holds its own (Code's header), so the dock never moves. */
export const TOP = CELL;
/** The foot's last slot: the menu (./RailMenu.web.tsx), in the room your Sylo's face had. */
export const FACE = 56;
/** The air between the foot's three: the update, the Sparks ring and the face read as one group, closer than the apps. */
export const FOOT_GAP = 6;
/**
 * The foot: the update's place, the Sparks ring's and the face. The update's room is kept while there is none, so a version arriving never sends a docked app
 * below the divider.
 */
export const FOOT = CELL + FOOT_GAP + CELL + FOOT_GAP + FACE;
/** The divider: a hairline, narrower than a place, and no air beyond the gap between two places (the gap is already each side of it). */
export const RULE = 1;
export const RULE_AIR = 0;
export const RULE_WIDTH = 28;

/** The height the apps' list gets in a window `windowH` high: what is left once the top, the foot and the rail's padding have theirs. */
export function listHeight(windowH: number): number {
  return windowH - (PAD_TOP + TOP + FOOT + PAD_BOTTOM) - 2 * LIST_PAD;
}

/** The height of `n` places in a column (the air between them, none after the last). */
function column(n: number): number {
  return n <= 0 ? 0 : n * CELL + (n - 1) * GAP;
}

/** Everything the divider takes: its hairline and its air, and the gap on each side of it in the list. */
const DIVIDER = RULE + 2 * RULE_AIR + 2 * GAP;

/**
 * How many apps the rail docks in a window `windowH` high, Main chat included: the most that fit above the divider while one place below it still shows (the
 * Hub, the app opened last, the apps the person keeps in the sidebar). A window too short for that docks Main chat and one more, and the list scrolls.
 */
export function railRoom(windowH: number): number {
  const spare = listHeight(windowH) - DIVIDER - column(1);
  let n = 0;
  while (column(n + 1) <= spare) n += 1;
  return Math.max(2, n);
}
