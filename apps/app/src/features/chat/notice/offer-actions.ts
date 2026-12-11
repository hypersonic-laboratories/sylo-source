// What the card's two buttons do. Turn on is the only press that asks the system for notifications (the system's own prompt, from this press and no
// other moment); Not now asks nothing. Either way the card is closed, and it was already marked shown when it appeared (./offer-store.ts), so it
// does not come back.
import type { NotificationsCore } from "../../../core/notifications/notifications-core.ts";

/** Turn on: the card goes, then the person is asked. A phone with nothing to ask has no core. */
export function turnOn(close: () => void, core: Pick<NotificationsCore, "ask"> | undefined): void {
  close();
  void core?.ask().catch(() => undefined);
}

/** Not now: the card goes, and nothing is asked. */
export function notNow(close: () => void): void {
  close();
}
