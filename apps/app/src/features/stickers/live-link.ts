/**
 * The app's one live sticker book (./live.ts), and its link to the session's chat.
 *
 *   const unlink = linkStickers(chat);   // session/SessionBridge.tsx, beside the keeping's link and the greeting's
 *   liveStickers                         // ./source.ts hands it to the screens wherever the build isn't the sample-data one
 *
 * It outlives the screens, as the chat's connection does: the book and the celebration read the same book whether or not
 * Your Sylo is open. The celebration follows it through ./celebrate/follow (mounted by the root host), which queues what no device has
 * celebrated and calls `markSeen` as a card is kept; unlinked, the book is not ready, and the follower lets go of its queue.
 */

import { newId } from "@/core/platform/random";
import { claimSettled, pendingClaims, watchClaims } from "@/core/stickers/claims";
import { SPECIES } from "@/presence/rig/species";
import { useOnboarding } from "@/state/onboarding";

import { LiveStickers, type StickersLink } from "./live";

export const liveStickers = new LiveStickers({
  newId,
  currentSpecies: () => useOnboarding.getState().species,
  species: SPECIES.map((each) => each.id),
  claims: { pending: pendingClaims, settled: claimSettled, watch: watchClaims },
});

/** Reads `chat`'s sticker book for as long as it is the session's. Returns the unlink. */
export function linkStickers(chat: StickersLink): () => void {
  liveStickers.link(chat);
  return () => liveStickers.unlink(chat);
}
