/**
 * The app's one live holder of the nightly tidy's cards, and its link to the session's chat.
 *
 *   const unlink = linkDreams(chat);   // session/SessionBridge.tsx, beside linkRebuild
 *   liveDreams                         // ../noted/live-link.ts hands it to the screens wherever the build isn't the sample-data one
 *
 * It outlives the screen, as the chat's connection does: a card told while the page was closed is there on the next visit.
 */
import { newId } from "@/core/platform/random";

import { type DreamsLink, LiveDreams } from "./live";

export const liveDreams = new LiveDreams({ newId });

/** Hears `chat`'s cards for as long as it is the session's. Returns the unlink. */
export function linkDreams(chat: DreamsLink): () => void {
  liveDreams.link(chat);
  return () => liveDreams.unlink(chat);
}
