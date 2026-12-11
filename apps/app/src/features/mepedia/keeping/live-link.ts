/**
 * The app's one live holder of "What Sylo keeps", and its link to the session's chat.
 *
 *   const unlink = linkKeeping(chat);   // session/SessionBridge.tsx, beside the notes' link and the receipts'
 *   liveKeeping                         // ../noted/live-link.ts hands it to the screens wherever the build isn't the sample-data one
 *
 * It outlives the screens, as the chat's connection does: Mepedia's lede and Chat's receipts read the same setting whether or not its
 * own page is open, and a change sent just before the page is left is still answered. Unlinking (a sign-out, another account) lets go
 * of everything it holds, the topics among it, and so does linking.
 */
import { newId } from "@/core/platform/random";

import { type KeepingLink, LiveKeeping } from "./live";

export const liveKeeping = new LiveKeeping({ newId });

/** Reads `chat`'s setting for as long as it is the session's. Returns the unlink. */
export function linkKeeping(chat: KeepingLink): () => void {
  liveKeeping.link(chat);
  return () => liveKeeping.unlink(chat);
}
