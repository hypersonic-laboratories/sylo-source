import { useEffect, useState } from "react";

/** How long a tile's bones may shimmer for a still that is on its way before the tile settles on its place: a still is usually there in a few seconds. */
export const STILL_WAIT_MS = 6_000;

/** Whether `active` has held for `ms`; false again the moment it stops. */
export function useElapsed(active: boolean, ms: number): boolean {
  const [elapsed, setElapsed] = useState(false);
  useEffect(() => {
    if (!active) {
      setElapsed(false);
      return undefined;
    }
    const timer = setTimeout(() => setElapsed(true), ms);
    return () => clearTimeout(timer);
  }, [active, ms]);
  return elapsed;
}
