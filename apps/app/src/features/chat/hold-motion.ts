// How a held thing's menu opens and closes, the same for a message and a side chat: the screen dims, and the menu grows from its corner
// quickly, eased out with no bounce, as the system's menus open; it shrinks back into it to close. Glass is never faded, so it grows and shrinks.
import { ZoomIn, ZoomOut } from "react-native-reanimated";

import { ease, ms } from "@/design";

/** How long a menu takes to open. */
export const OPEN_MS = 180;
/** How long a menu takes to close: about 60% of its opening, as exits are. */
export const CLOSE_MS = 110;
/** How long the dim takes to come over the screen. */
export const DIM_MS = 110;
/** The dim over the screen while something is held: what's held and its menu are what's lit. */
export const DIM = { light: "rgba(0,0,0,0.2)", dark: "rgba(0,0,0,0.45)" } as const;

/** A menu growing from its corner (set its `transformOrigin`). */
export function grow() {
  return ZoomIn.duration(ms(OPEN_MS)).easing(ease.out);
}

/** A menu shrinking back into the corner it grew from. */
export function shrink() {
  return ZoomOut.duration(ms(CLOSE_MS)).easing(ease.out);
}
