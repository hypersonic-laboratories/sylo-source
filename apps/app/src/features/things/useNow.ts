/**
 * The clock the Things screens read: re-renders on each new minute (no per-frame work, no animation),
 * so "next 6 PM" and the watch dials stay true while the screen is open.
 *
 * Only while its screen is in front: a tab stays mounted behind the one in front, and every mounted tab drew itself again on the same minute,
 * the hidden ones too. A screen that comes back catches up at once (a minute may have turned while it was away) and ticks on from there.
 */
import { useEffect, useState } from "react";

import { useScreenFocused } from "@/design";

import { clockNow, MINUTE } from "./time";

export function useNow(): number {
  const seen = useScreenFocused();
  const [now, setNow] = useState(() => clockNow());
  useEffect(() => {
    if (!seen) return;
    const at = clockNow();
    // back in front in another minute than the one it shows: that minute first
    if (Math.floor(at / MINUTE) !== Math.floor(now / MINUTE)) {
      setNow(at);
      return;
    }
    // why to the minute boundary: every time on screen is shown to the minute
    const t = setTimeout(() => setNow(clockNow()), MINUTE - (at % MINUTE) + 50);
    return () => clearTimeout(t);
  }, [now, seen]);
  return now;
}
