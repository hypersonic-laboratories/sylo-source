/**
 * The app's one live journal (./live.ts) and the one live source of its items and periods (./items/live.ts), and their link to the session's chat.
 *
 *   const unlink = linkJournal(chat);   // session/SessionBridge.tsx, beside the to-dos' link
 *   liveJournal                         // ./store.ts reads it wherever the build isn't the sample-data one
 *
 * It outlives the screens, as the chat's connection does.
 */
import { newId } from "@/core/platform/random";
import type { ItemsLink } from "./items/live";
import { liveItems } from "./items/store";
import { type JournalLink, LiveJournal } from "./live";

export const liveJournal = new LiveJournal({ newId });

/** Reads `chat`'s journal for as long as it is the session's. Returns the unlink. */
export function linkJournal(chat: JournalLink & ItemsLink): () => void {
  liveJournal.link(chat);
  liveItems.link(chat);
  return () => {
    liveJournal.unlink(chat);
    liveItems.unlink(chat);
  };
}
