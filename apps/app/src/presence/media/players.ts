/**
 * Shared players for the filmed creatures, as presence/clips.ts has them for the site's hedgehog: one expo-video player per species, clip
 * and theme for the whole app, ref-counted, so every creature on screen in one state plays one decoder in step (one presence, many
 * renderers). A player is released 2 s after its last renderer lets go, so a quick change back reuses it; the loops held start again when
 * the app comes back to the front (./pool.ts).
 */
import { createVideoPlayer, type VideoPlayer } from "expo-video";
import { AppState, Platform } from "react-native";

import type { Species } from "../store";
import { videoOf } from "./media";
import { loops, type MediaTheme } from "./names";
import { playerKey } from "./playerKey";
import { createPlayerPool } from "./pool";

const RELEASE_AFTER = 2000;

const pool = createPlayerPool<string, VideoPlayer>(RELEASE_AFTER);

// the app back in front: the loops iOS and Android paused as it went to the back play again (./pool.ts)
AppState.addEventListener("change", (state) => {
  if (state === "active") pool.resumeLoops();
});

/**
 * One player for a renderer. Shared by species, clip and theme everywhere a player can show on two surfaces (iOS, web); on Android a
 * player draws on one VideoView at a time (expo-video moves it to the view that attached last and leaves the other a black surface), so
 * there each renderer holds a player of its own, keyed by `owner` (the layer's id).
 */
const keyFor = (species: Species, clip: string, theme: MediaTheme, owner: string) => playerKey(species, clip, theme, Platform.OS === "android" ? owner : null);

/** Get (or make) the player for a clip; null when the set has no such clip. Pair every acquire with a release of the same owner. */
export function acquireCreaturePlayer(species: Species, clip: string, theme: MediaTheme, owner: string): VideoPlayer | null {
  return pool.acquire(keyFor(species, clip, theme, owner), () => {
    const source = videoOf(species, clip, theme);
    if (source === null) return null;
    const player = createVideoPlayer(source);
    player.loop = loops(clip);
    player.muted = true;
    player.audioMixingMode = "mixWithOthers";
    if (player.loop) player.play();
    return player;
  });
}

export function releaseCreaturePlayer(species: Species, clip: string, theme: MediaTheme, owner: string) {
  pool.release(keyFor(species, clip, theme, owner));
}
