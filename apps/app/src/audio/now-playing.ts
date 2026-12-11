/** What the screens read of the app's one audio session: its state and its queue, kept by one subscription made with the session. */
import { create } from "zustand";

import type { PlayerState, MusicTrack as PlayerTrack } from "./types";

export const useAudioNow = create<{ state: PlayerState | undefined; queue: readonly PlayerTrack[] }>(() => ({ state: undefined, queue: [] }));

/** Where an item came from, as the global player's line names it. Music's own items carry no origin. */
export const originApp = (track: PlayerTrack): "music" | "chat" | "drive" | "pod" => track.origin?.app ?? "music";

/** Where the global player goes when tapped: the item's origin, else Music's Now Playing. */
export const originHref = (track: PlayerTrack): string => track.origin?.href ?? "/music/now";

// the sample build's renders set what plays without a player (the captures in a headless browser); never reached in a release
if (__DEV__ && typeof window !== "undefined") {
  Reflect.set(window, "__audioNow", useAudioNow);
}
