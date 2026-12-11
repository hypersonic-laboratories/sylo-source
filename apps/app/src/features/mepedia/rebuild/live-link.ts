/**
 * The app's one live holder of "Rebuild Mepedia", and its link to the session's chat.
 *
 *   const unlink = linkRebuild(chat);   // session/SessionBridge.tsx, beside the setting's link
 *   liveRebuild                         // ../noted/live-link.ts hands it to the screens wherever the build isn't the sample-data one
 *
 * It outlives the screen, as the chat's connection does: an answer that comes after the page is left is not lost to the next visit.
 */
import { newId } from "@/core/platform/random";

import { LiveRebuild, type RebuildLink } from "./live";

export const liveRebuild = new LiveRebuild({ newId });

/** Hears `chat`'s answers for as long as it is the session's. Returns the unlink. */
export function linkRebuild(chat: RebuildLink): () => void {
  liveRebuild.link(chat);
  return () => liveRebuild.unlink(chat);
}
