import { useEffect, useRef, useState } from "react";

import { RECONNECT_LONG_MS } from "./waiting";

/** How long a view may connect before its words say it is taking a while: a first frame is usually there in a few seconds. */
export const SLOW_CONNECT_MS = 15_000;

/** How long is left, at `now`, of a connect that began at `since` before it counts as slow: none once it has gone on that long. */
export function slowIn(since: number, now: number, limit: number = SLOW_CONNECT_MS): number {
  return Math.max(0, limit - (now - since));
}

/** How long a view may connect before the stage gives up on it and says so, with a button to ask again: the person is never left on "Connecting" with nothing to do. */
export const STUCK_CONNECT_MS = 8_000;

/** When the wait being measured began: kept from the first wait (`prev`) until real frames are on screen, then none, and `now` for a wait after them. */
export function waitSince(prev: number | undefined, live: boolean, now: number): number | undefined {
  return live ? undefined : (prev ?? now);
}

/**
 * Whether the connect has gone on past `SLOW_CONNECT_MS` while `connecting` holds. It is measured from when the stage first waited (the person's
 * tap that opened it), not from the view's last change of state: a peer asked for again, or a moment between two states, does not start it over.
 * Only real frames on screen (`live`) end the wait, so a stream that drops after playing is a new connect, measured from then.
 */
export function useSlowConnect(connecting: boolean, live: boolean, limit: number = SLOW_CONNECT_MS, attempt = 0): boolean {
  const since = useRef<number | undefined>(undefined);
  const [slow, setSlow] = useState(false);
  const tried = useRef(attempt);
  useEffect(() => {
    const now = Date.now();
    if (tried.current !== attempt) {
      // (asked for again: the new wait is timed from the press)
      tried.current = attempt;
      since.current = undefined;
      setSlow(false);
    }
    since.current = waitSince(since.current, live, now);
    if (since.current === undefined) {
      setSlow(false);
      return undefined;
    }
    if (!connecting) {
      return undefined;
    }
    const timer = setTimeout(() => setSlow(true), slowIn(since.current, now, limit));
    return () => clearTimeout(timer);
  }, [connecting, live, limit, attempt]);
  return connecting && slow;
}

/**
 * Whether the view's picture has been off for `RECONNECT_LONG_MS`: measured from the first sign the link was lost (the page's pictures stopped, the edge said
 * the browser's link is away, or the phone's own connection closed, whichever came first, and not from the later step that names it "Reconnecting"), and
 * over once the view is on again. `off` is `viewOff(state)`: it holds across the steps of one loss, so the clock is not started over by them.
 */
export function useLongReconnect(off: boolean): boolean {
  const [long, setLong] = useState(false);
  useEffect(() => {
    if (!off) {
      setLong(false);
      return undefined;
    }
    const timer = setTimeout(() => setLong(true), RECONNECT_LONG_MS);
    return () => clearTimeout(timer);
  }, [off]);
  return off && long;
}
