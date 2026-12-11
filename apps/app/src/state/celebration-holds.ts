/**
 * Holds on the sticker celebration: a screen that is in the middle of something a celebration must never cover says so here, and the
 * celebration waits until every hold is let go (features/stickers/celebrate/gate). Used where the moment isn't knowable from outside: the
 * routes, the keyboard and a call the gate reads for itself.
 *
 *   useHoldCelebrations("slide", phase === "dragging" || phase === "checking");   // while a finger is on the slide to approve
 *   const release = holdCelebrations("globe-birth");  …  release();               // outside React
 *
 * - Holds are counted per reason, so two screens holding for the same reason (two cards) both have to let go.
 * - Here, not in features/stickers, so the primitives in src/ui (SlideToApprove) can hold it without depending on a feature.
 * - Not persisted: a hold belongs to a screen that is on screen now.
 */
import { useEffect } from "react";
import { create } from "zustand";

/** The hold of a card waiting on the person (an approval, a sign-in, a code): it is never covered, so a card already on show steps aside for it. */
export const ASK_HOLD = "card";

type Holds = { holds: Readonly<Record<string, number>> };

export const useCelebrationHolds = create<Holds>()(() => ({ holds: {} }));

/** Hold the celebration for `reason`; the function returned lets go (once, however often it's called). */
export function holdCelebrations(reason: string): () => void {
  useCelebrationHolds.setState((s) => ({ holds: { ...s.holds, [reason]: (s.holds[reason] ?? 0) + 1 } }));
  let held = true;
  return () => {
    if (!held) return;
    held = false;
    useCelebrationHolds.setState((s) => {
      const left = (s.holds[reason] ?? 1) - 1;
      const { [reason]: _gone, ...rest } = s.holds;
      return { holds: left > 0 ? { ...rest, [reason]: left } : rest };
    });
  };
}

/** Hold the celebration for `reason` while `active` (and while this component is mounted). */
export function useHoldCelebrations(reason: string, active: boolean): void {
  useEffect(() => (active ? holdCelebrations(reason) : undefined), [reason, active]);
}

/** The reasons held right now. */
export function heldReasons(holds: Readonly<Record<string, number>>): string[] {
  return Object.keys(holds).filter((reason) => (holds[reason] ?? 0) > 0);
}
