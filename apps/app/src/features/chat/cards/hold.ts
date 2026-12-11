/**
 * A card that waits on you holds the sticker celebration (state/celebration-holds): an approval, a sign-in, a code, a pairing or any other
 * ask must never be covered or dimmed by a reward, so the celebration waits until the card is answered (or its screen goes), then plays.
 *
 *   useWaitingHold(beam);   // in the card's shell: `beam.active` is the needs-you comet, on only while the card waits
 *
 * The hold belongs to the card on screen: it lets go as the card is answered, or unmounts. A celebration already on show steps aside while it
 * stands (../../stickers/celebrate/gate `coversAsk`) and comes back when it is let go.
 */
// relative, so the tests run it under Node as it is (they resolve no "@/")
import { ASK_HOLD, useHoldCelebrations } from "../../../state/celebration-holds";

/** Whether a card holds the celebration: it waits on the person (its needs-you comet is on). */
export function holdsCelebrations(beam: { readonly active: boolean } | undefined): boolean {
  return beam?.active === true;
}

/** Holds the celebration while the card waits on you, and as long as it is mounted. */
export function useWaitingHold(beam: { readonly active: boolean } | undefined): void {
  useHoldCelebrations(ASK_HOLD, holdsCelebrations(beam));
}
