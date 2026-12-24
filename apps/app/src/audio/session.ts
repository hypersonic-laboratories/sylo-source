/**
 * The app's one audio session (Music's engine, promoted): the one player under every source (Music, chat audio, Drive previews), made the first time
 * something is played and kept for the app's life. A Drive file's bytes come from the Files desk, one fetch at a time; a chat attachment's from what this
 * device holds of it. Its plays (Music's only) go to your Sylo in the batched frame; both read the connection when they run, so a reconnect needs nothing here.
 */
import { t } from "@lingui/core/macro";

import { fileBytes } from "@/core/files/files";
import { useDesk } from "@/features/chat/attachments/desk";
import { readBytes } from "@/features/chat/attachments/preview/read-source";
import { liveChat } from "@/features/chat/live-chat";
import { useSession } from "@/session/session";
import { createMusicEngine, type MusicEngine } from "./engine";
import { heldPreviews } from "./items";
import { useAudioNow } from "./now-playing";
import type { MusicTrack, SongCovers, TrackSource } from "./types";

const source: TrackSource = {
  async fetch(track: MusicTrack): Promise<Uint8Array> {
    if (track.source?.kind === "attachment") {
      const held = useDesk.getState().held[track.source.id]?.source ?? heldPreviews.get(track.source.id);
      if (held === undefined) {
        throw new Error("not_held");
      }
      return readBytes(held);
    }
    const chat = liveChat()?.chat;
    if (!chat) {
      throw new Error("offline");
    }
    const answer = await fileBytes(chat, track.id, { expect: { size: track.sizeBytes } });
    if (answer.kind !== "bytes") {
      throw new Error(answer.code);
    }
    return answer.bytes;
  },
};

/** Where the batched plays of Music's songs go; Music sets it when it loads (an item of another source is never counted). */
let playsSink: (ids: readonly string[]) => Promise<void> = () => Promise.resolve();
export const setPlaysSink = (sink: (ids: readonly string[]) => Promise<void>): void => {
  playsSink = sink;
};

let engine: MusicEngine | undefined;

/** The songs' own covers; Music sets it when it loads, before or after the player is made. */
let covers: SongCovers | undefined;
export const setSongCovers = (from: SongCovers): void => {
  covers = from;
  engine?.showCovers(from);
};

export function audioSession(): MusicEngine {
  if (engine) {
    return engine;
  }
  const made = createMusicEngine({
    source,
    sendPlays: (ids) => playsSink(ids),
    openToKeepListening: t`Open Sylo to keep listening`,
  });
  // every screen, the global player included, reads the session through one store
  const show = () => useAudioNow.setState({ state: made.getState(), queue: made.queued() });
  const unsubscribe = made.subscribe(show);
  show();
  // signing out ends the queue and drops the held copies
  const stop = useSession.subscribe((state) => {
    if (state.chat !== undefined) {
      return;
    }
    stop();
    unsubscribe();
    useAudioNow.setState({ state: undefined, queue: [] });
    made.dispose();
    if (engine === made) {
      engine = undefined;
    }
  });
  engine = made;
  if (covers !== undefined) {
    made.showCovers(covers);
  }
  return made;
}

/** Whether a player has been made: a screen that only shows the global player does not make one. */
export const engineMade = (): boolean => engine !== undefined;
