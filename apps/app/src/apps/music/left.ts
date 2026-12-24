import type { MusicTrack as PlayerTrack } from "@/audio/types";
import type { State } from "./data/store";

interface Songs {
  subscribe(listener: (state: State) => void): () => void;
}

/**
 * Tells when songs are gone from the library (moved into Locked, trashed, deleted, removed), as a test of what the player holds: a song of Music's that the library does not have, or
 * a file it had that was played from somewhere else. Asked only of a library read to its end, so a page that has not come yet takes nothing, and a song that went while this
 * device was away is found by the read when it is back.
 */
export function onSongsGone(library: Songs, tell: (isGone: (track: PlayerTrack) => boolean) => void): () => void {
  let held: State["tracks"] | undefined;
  return library.subscribe(({ status, tracks }) => {
    if (status === "idle") {
      held = undefined;
    }
    if (status !== "ready" || tracks === held) {
      return;
    }
    const before = held ?? {};
    held = tracks;
    tell((track) => {
      const isMusic = track.origin === undefined || track.origin.app === "music";
      return track.source?.kind !== "attachment" && tracks[track.id] === undefined && (isMusic || before[track.id] !== undefined);
    });
  });
}
