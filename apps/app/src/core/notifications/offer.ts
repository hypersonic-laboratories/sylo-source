// The one in-app card that offers notifications, at the first moment they matter (./offer-moments.ts), while the phone has not been asked.
// It is shown at most once on this device, whatever the person does with it: the system's prompt comes only from the button on the card, so a
// person who closes it is never asked, and never shown it again. Settings keeps a row for them (features/settings/NotificationsRow.tsx).
import type { NotificationsCore } from "./notifications-core.ts";
import { type Moment, type MomentChat, watchMoments } from "./offer-moments.ts";

/** Where the card's state is kept: what was offered (remembered across launches), and the card on screen. */
export interface OfferState {
  /** Whether the card has been shown on this device, ever. */
  readonly offered: boolean;
  /** The card on screen now, or none. */
  readonly open: Moment | undefined;
}

export interface OfferPlace {
  readonly get: () => OfferState;
  readonly show: (moment: Moment) => void;
}

/**
 * Shows the card at the first moment that matters while the phone's permission reads `undetermined`, and never again once it has been shown. It
 * asks nothing itself. Returns the way to stop.
 */
export function offerWhenItMatters(chat: MomentChat, notifications: () => Pick<NotificationsCore, "getSnapshot"> | undefined, place: OfferPlace): () => void {
  return watchMoments(chat, (moment) => {
    if (place.get().offered || notifications()?.getSnapshot().permission !== "undetermined") {
      return;
    }
    place.show(moment);
  });
}
