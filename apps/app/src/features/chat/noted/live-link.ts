/**
 * The app's one holder of live receipts, and its link to the session's chat.
 *
 *   const unlink = linkReceipts(chat);   // session/SessionBridge.tsx, beside the chat's own link and the notes'
 *   liveReceipts                         // the chat's mirror places them (../link.ts); the capsule's presses come here (./use-receipts.ts)
 *
 * It is made on the notes' own put-backs (features/mepedia/noted/live-link.ts), so a note your Sylo forgot in a reply, or one removed
 * from a receipt, is offered back by the same shelf Mepedia's bar reads. It outlives the screens, as the chat's connection does: what
 * a receipt holds is let go on time whether or not the chat is on screen. Unlinking (a sign-out, another account) lets go of all of it.
 *
 * Whether a "Remembered" shows at all is the person's own setting, the one their Sylo keeps for every device: the holder reads it from
 * the app's one live holder of it (features/mepedia/keeping/live-link.ts), and from nowhere on this device.
 */
import { newId } from "@/core/platform/random";
import { liveKeeping } from "@/features/mepedia/keeping/live-link";
import { liveNoted } from "@/features/mepedia/noted/live-link";
import { LiveReceipts, type ReceiptsLink } from "./live";
import { personNameNow } from "./person-name";

export const liveReceipts = new LiveReceipts({
  newId,
  putBacks: liveNoted.putBacks,
  keeping: liveKeeping,
  person: personNameNow,
});

/** Hears `chat`'s notes for as long as it is the session's. Returns the unlink. */
export function linkReceipts(chat: ReceiptsLink): () => void {
  liveReceipts.link(chat);
  return () => liveReceipts.unlink(chat);
}
