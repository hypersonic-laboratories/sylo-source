// When the system's notification permission is asked: only at a moment the person chose. They sign a routine (here); press Turn on on the one card
// the first task or question brings (./offer.ts, features/chat/notice/NotifyDock.tsx); or press Notifications in Settings (./settings-row.ts).
// Never on a timer after onboarding, never when a screen mounts or the app starts. ask-on-routine.test.ts fails on any other `.ask(` in the app. On a phone that needs no prompt (Android before 13) the permission already
// reads granted, so nothing is shown and the token registers as it does for any allowed phone; the web and the desktop have no module here at all.
import type { RoutinesCore } from "../routines/routines-core.ts";
import type { NotificationsCore } from "./notifications-core.ts";

/** What this link reads of the routines core: the cards this device has signed. */
export type SignedRoutines = Pick<RoutinesCore, "subscribe" | "getSnapshot">;

/**
 * Asks the system's permission once a routine card is signed on this device, while it still reads `undetermined`. Cards signed before the link
 * starts never ask, nor do the ones this device signed by itself with no tap (`silent`): the person chose neither. Returns the way to stop.
 */
export function askWhenRoutineSigned(routines: SignedRoutines, notifications: () => Pick<NotificationsCore, "getSnapshot" | "ask"> | undefined): () => void {
  const known = new Set(routines.getSnapshot().signed.keys());
  return routines.subscribe(() => {
    let fresh = false;
    for (const [cardId, here] of routines.getSnapshot().signed) {
      if (!known.has(cardId)) {
        known.add(cardId);
        fresh ||= here.silent !== true;
      }
    }
    const core = notifications();
    if (fresh && core?.getSnapshot().permission === "undetermined") {
      void core.ask().catch(() => undefined);
    }
  });
}
