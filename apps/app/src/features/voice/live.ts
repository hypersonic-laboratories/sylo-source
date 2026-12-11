/**
 * The voice messages over the live chat, for as long as it is linked: what your Sylo says of the takes this device sent and the clips it
 * asked for, and the one playback every bubble shares. The custom words (./words) are read from the same chat.
 *
 *   const unlink = linkVoice(chat);     // session/SessionBridge.tsx
 *   usePlayback(rowId)                  // a bubble's view of the playback
 */
import { useSyncExternalStore } from "react";

import type { ChatStore as CoreChat } from "@/core/chat/store";

import { makePlayer } from "./clip-player";
import { transcripts, voiceClips, voiceDesk } from "./link";
import { Playback, type PlaybackView } from "./playback";
import { liveWords } from "./words/live";

/** The app's one playback: a clip at a time, kept going when its bubble scrolls away. */
export const playback = new Playback({ clip: (clipId) => voiceClips.get(clipId), make: makePlayer });

/** How the bubble `rowId` stands in the playback. */
export function usePlayback(rowId: string): PlaybackView {
  return useSyncExternalStore(playback.subscribe, () => playback.viewOf(rowId));
}

export function linkVoice(chat: CoreChat): () => void {
  voiceDesk.reset();
  voiceClips.reset();
  transcripts.reset();
  // the custom words ride the same link: the person's list is read from this chat for as long as it is the session's
  liveWords.link(chat);
  const unhear = chat.onVoice((event) => {
    voiceDesk.hear(event);
    voiceClips.hear(event);
    transcripts.hear(event);
  });
  return () => {
    unhear();
    liveWords.unlink(chat);
    // a signed-out app plays nothing: the clip in the speaker stops, and nothing of the chat stays in memory
    playback.reset();
    voiceDesk.reset();
    voiceClips.reset();
    transcripts.reset();
  };
}
