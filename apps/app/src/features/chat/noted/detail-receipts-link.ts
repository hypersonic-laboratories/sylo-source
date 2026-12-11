/**
 * The app's one holder of the details' receipts (./detail-receipts), and its link to the session's chat: linked beside the notes' receipts
 * (session/SessionBridge.tsx), let go of at a sign-out (auth/endSession.ts), placed by the chat's mirror (../link.ts).
 */
import { type DetailReceiptsLink, LiveDetailReceipts } from "./detail-receipts";

export const liveDetailReceipts = new LiveDetailReceipts();

/** Hears `chat`'s details for as long as it is the session's. Returns the unlink. */
export function linkDetailReceipts(chat: DetailReceiptsLink): () => void {
  liveDetailReceipts.link(chat);
  return () => liveDetailReceipts.unlink(chat);
}
