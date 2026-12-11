/**
 * A latch on a screen's focus: false until the first render it is focused, then true for as long as the screen is mounted. Its own
 * module (React alone) so it can be run without a route tree; `useFirstFocus` (./useReducedMotion) feeds it the screen's focus.
 */
import { useState } from "react";

export function useSeen(focused: boolean): boolean {
  const [seen, setSeen] = useState(focused);
  // why set while rendering: the latch must hold from the very render that is focused, not one effect later
  if (focused && !seen) setSeen(true);
  return seen || focused;
}
