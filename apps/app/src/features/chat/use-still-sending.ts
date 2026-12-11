import { useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

import { type StuckClock, stuckIn, unconfirmedIn, watchStuck } from "./still-sending";

/**
 * Whether a message on its way (`active`) has gone unanswered for as long as ./send-foot.ts `STILL_SENDING_MS`, counted from `at`, the time it was
 * written (not from when this row mounted), and from the app's return to the front if that is later: the connection is asked again then, and what
 * a timer that slept in the background would say before it answered would be wrong. While a connection attempt is under way (`connecting`) it is
 * not yet stuck; it is asked again when the attempt ends.
 */
export function useStillSending(at: number, active: boolean, connecting: boolean): boolean {
  const resumedAt = useRef(0);
  const [round, setRound] = useState(0);
  const read = (): StuckClock => ({ at, resumedAt: resumedAt.current, connecting, now: Date.now() });
  // already due as the row mounts (a long thread scrolled to, a switch of chats): it says so at once, not a beat after
  const [stuck, setStuck] = useState(() => active && stuckIn(read()) === 0);
  useEffect(() => {
    if (!active) {
      setStuck(false);
      return;
    }
    const front = AppState.addEventListener("change", (state) => {
      if (state !== "active") return;
      resumedAt.current = Date.now();
      setStuck(false);
      setRound((n) => n + 1);
    });
    const cancel = watchStuck(read, () => setStuck(true));
    return () => {
      front.remove();
      cancel();
    };
  }, [active, at, connecting, round]);
  return active && stuck;
}

/**
 * Whether words in doubt (a Remote send being checked with the computer) have gone unconfirmed for ./send-foot.ts `NOT_SENT_AFTER_MS`, from the later of
 * `at` and `pressedAt` (a Retry starts it again). Plain wall-clock, so it needs no connection state: a row is never left "Checking".
 */
export function useUnconfirmed(at: number, active: boolean, pressedAt: number): boolean {
  const [late, setLate] = useState(() => active && unconfirmedIn(at, pressedAt, Date.now()) === 0);
  useEffect(() => {
    if (!active) {
      setLate(false);
      return;
    }
    const wait = unconfirmedIn(at, pressedAt, Date.now());
    if (wait === 0) {
      setLate(true);
      return;
    }
    setLate(false);
    const timer = setTimeout(() => setLate(true), wait);
    return () => clearTimeout(timer);
  }, [active, at, pressedAt]);
  return active && late;
}
