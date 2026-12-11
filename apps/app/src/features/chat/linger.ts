import { useEffect, useState } from "react";

/**
 * `on`, once it has held for `ms`. The jump-to-latest circle for a list that is pinned but not at its end: a row that has just landed leaves it
 * a bubble's height short for the frames the list takes to follow, and the circle must not flash over the very bubble it is following.
 */
export function useLinger(on: boolean, ms: number): boolean {
  const [held, setHeld] = useState(false);
  useEffect(() => {
    if (!on) {
      setHeld(false);
      return;
    }
    const timer = setTimeout(() => setHeld(true), ms);
    return () => clearTimeout(timer);
  }, [on, ms]);
  return on && held;
}

/** How long a pinned list may stand short of its end before the circle offers the way down. */
export const JUMP_LINGER_MS = 500;
