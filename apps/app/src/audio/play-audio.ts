/** Playing an item from any source (a chat card, a Drive preview, the lightbox): the one door to the app's session. */
import { loadSession } from "./load-session";
import type { AudioItem } from "./types";

/** The key an item is held under: its source and its id, so a Drive file and an attachment never answer to each other. */
export const itemKey = (item: AudioItem): string => `${item.source?.kind ?? "file"}:${item.id}`;

/** Play and pause from one place: a play of what is current resumes or pauses it, a play of anything else replaces it and keeps the queue behind it. */
// the session (and the player under it) is loaded by the first play, so a chat that only shows cards does not carry it
export async function toggleAudio(item: AudioItem): Promise<void> {
  const { audioSession } = await loadSession();
  const session = audioSession();
  const state = session.getState();
  if (state.current !== undefined && itemKey(state.current) === itemKey(item) && state.status !== "ended" && state.status !== "idle") {
    session.toggle();
    return;
  }
  session.playItem(item);
}
