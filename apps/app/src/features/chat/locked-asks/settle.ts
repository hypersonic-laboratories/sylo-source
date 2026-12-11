/**
 * This device's answer to one Locked card: the world does the check and sends the frames (a Locked world's `answerOpen`, `declineOpen`, `answerPut`); the shelf is told
 * what came of it. The one place a card is answered, so a test reads it without a screen. A move's No sends nothing: no frame exists for it and nothing waits on it.
 */
import type { LockedWorld } from "../../library/locked/locked-world";
import type { LockedAsk, LockedAskShelf } from "./shelf";

/** What a world that answers no card says on it. */
const NOT_OPENED = "That didn’t go through. Try again.";

/** This device's answer to one card: the world does the check and sends the frames; the shelf is told what came of it. */
export async function settle(shelf: LockedAskShelf, card: LockedAsk, yes: boolean, world: LockedWorld): Promise<void> {
  if (!yes) {
    if (card.kind === "open") world.declineOpen?.(card.request);
    shelf.settled(card.request, "declined", Date.now());
    return;
  }
  const answered = card.kind === "open" ? await world.answerOpen?.(card.request) : await world.answerPut?.(card.items.map((item) => item.id));
  if (answered === undefined) return shelf.settled(card.request, "retry", Date.now(), NOT_OPENED);
  if (answered.ok) return shelf.settled(card.request, "done", Date.now());
  // a check that stayed closed leaves the card open to try again; the server's own words end it
  if (answered.retry === true) return shelf.settled(card.request, "retry", Date.now(), answered.words);
  shelf.settled(card.request, "refused", Date.now(), answered.words);
}
