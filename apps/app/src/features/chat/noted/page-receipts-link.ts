/**
 * The app's one holder of page receipts (./page-receipts), and its link to the session's chat: linked beside the notes' receipts
 * (session/SessionBridge.tsx), let go of at a sign-out (auth/endSession.ts), placed by the chat's mirror (../link.ts).
 */
import { newId } from "@/core/platform/random";

import { LivePageReceipts, type PageReceiptsLink } from "./page-receipts";

export const livePageReceipts = new LivePageReceipts({ newId });

/** Hears `chat`'s pages for as long as it is the session's. Returns the unlink. */
export function linkPageReceipts(chat: PageReceiptsLink): () => void {
  livePageReceipts.link(chat);
  return () => livePageReceipts.unlink(chat);
}
