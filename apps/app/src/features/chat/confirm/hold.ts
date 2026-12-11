/**
 * The confirm dock's hold on the sticker celebration (state/celebration-holds): a confirm card must never be covered while it waits for
 * Allow or Not now, while that answer is on its way, or while it shows how it ended (rule 229: the person sees what became of it). It
 * waits 3 minutes at most, so the celebration waits with it, then plays.
 *
 *   useConfirmHold(entries);   // in the dock, with what it draws (./shelf's list)
 *
 * The hold belongs to the dock on screen: it lets go as the dock unmounts (Chat left, signed out), card or not. The approval card's
 * slide holds the same way (src/ui/SlideToApprove).
 */
// relative, so the tests run it under Node as it is (they resolve no "@/")
import { useHoldCelebrations } from "../../../state/celebration-holds";

import type { ShelfCard } from "./shelf";

/** Whether the dock's cards hold the celebration: any card on the dock, open, answered on its way, or showing how it ended. */
export function holdsCelebrations(entries: readonly ShelfCard[]): boolean {
  return entries.length > 0;
}

/** Holds the celebration while the dock shows a card, and as long as the dock is mounted. */
export function useConfirmHold(entries: readonly ShelfCard[]): void {
  useHoldCelebrations("confirm", holdsCelebrations(entries));
}
