/**
 * How long the call on screen has been up (ms), ticking once a second while it is; frozen at its length once it ends. Every view of the call
 * reads the same clock from the call's own times (features/call/model.ts `upFor`), so they never disagree.
 */
import { useEffect, useState } from "react";

import { upFor } from "./model";
import { useCurrentCall } from "./store";

export function useCallClock(): number {
  const held = useCurrentCall();
  const ticking = held !== undefined && held.call.answered !== undefined && held.call.state !== "ended";
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  return held === undefined ? 0 : upFor(held.call, Math.max(now, held.call.answered ?? 0));
}
