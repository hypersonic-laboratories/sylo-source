/** Whether the moment `at` (ms) has come, re-read when it does: for the small still that may stand in once the full one has been waited for (./closedPicture.ts). */
import { useEffect, useState } from "react";

export function useStandIn(on: boolean, at: number): boolean {
  const [, tick] = useState(0);
  const due = !on || Date.now() >= at;
  useEffect(() => {
    if (due) return undefined;
    const timer = setTimeout(() => tick((n) => n + 1), Math.max(0, at - Date.now()) + 20);
    return () => clearTimeout(timer);
  }, [due, at]);
  return due;
}
