/**
 * Whether Chat holds its first-run page back because your Sylo's first message is coming: its greeting (features/onboarding/greeting.ts asks for
 * it as Chat opens after onboarding), or Chat opening straight after the walk in this session (features/onboarding/StepFade.tsx `cameFromWalk`).
 * Without the hold, a person who has just hatched their Sylo saw "What can I take off your plate?" and its starters for a moment, then the page
 * gave way to the greeting. Held at most `GREETING_HOLD_MS` from Chat's first draw: a greeting that is slow, refused or never asked for (an older
 * Sylo, no model) leaves the first-run page there as before, never a blank chat for long.
 *
 *   const greeting = useGreetingHold();                  // app/(app)/chat/index.tsx
 *   emptyBody({ ..., greeting })                         // "blank" while it holds
 */
import { useEffect, useState } from "react";

import { cameFromWalk } from "@/features/onboarding/StepFade";
import { greetingDue } from "@/state/onboarding";

/** The longest the first-run page is held for the greeting (ms). */
export const GREETING_HOLD_MS = 8000;

/** Whether the hold is on at `elapsed` ms after Chat first drew, for a device where the greeting is (or isn't) due. */
export function holdsForGreeting(due: boolean, elapsed: number): boolean {
  return due && elapsed < GREETING_HOLD_MS;
}

export function useGreetingHold(): boolean {
  // read once, as Chat first draws: the greeting is due on this device, or the walk just ended here (it stays due for a day; the hold is the
  // first moments only)
  const [start] = useState(() => ({ due: greetingDue() || cameFromWalk(), at: Date.now() }));
  const [held, setHeld] = useState(() => holdsForGreeting(start.due, 0));
  useEffect(() => {
    if (!held) return;
    const t = setTimeout(() => setHeld(false), Math.max(0, GREETING_HOLD_MS - (Date.now() - start.at)));
    return () => clearTimeout(t);
  }, [held, start]);
  return held;
}
