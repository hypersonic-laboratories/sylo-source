/**
 * Mascot clips (v0 interim rig): six 384 px / 24 fps opaque loops + matching stills. Once the filmed hedgehog's set is in
 * (assets/creatures/hedgehog, presence/media) and the creatures are filmed (presence/media/art.ts), Arrival plays its light clips
 * instead: one source for every state. Drawn, it plays the site's own, as before.
 *
 * Players are shared: one expo-video player per clip for the whole app, ref-counted, so ten visible
 * hedgehogs cost five decoders at most and stay frame-synced (one presence, many renderers).
 * A player is released 2 s after its last renderer unmounts (crossfades back and forth reuse it).
 */
import { createVideoPlayer, type VideoPlayer } from "expo-video";
import { AppState } from "react-native";

import { creatureArt, creatureMedia } from "./media/art";
import { stillOf, videoOf } from "./media/media";
import { createPlayerPool } from "./media/pool";
import type { Mood } from "./store";

export type ClipName = "idle" | "working" | "needs-you" | "making" | "sleeping" | "wave";

const SITE: Record<ClipName, { video: number; still: number; loop: boolean }> = {
  idle: { video: require("@/assets/mascot/sylo-idle.mp4"), still: require("@/assets/mascot/sylo-idle.webp"), loop: true },
  working: { video: require("@/assets/mascot/sylo-working.mp4"), still: require("@/assets/mascot/sylo-working.webp"), loop: true },
  "needs-you": { video: require("@/assets/mascot/sylo-needs-you.mp4"), still: require("@/assets/mascot/sylo-needs-you.webp"), loop: true },
  making: { video: require("@/assets/mascot/sylo-making.mp4"), still: require("@/assets/mascot/sylo-making.webp"), loop: true },
  sleeping: { video: require("@/assets/mascot/sylo-sleeping.mp4"), still: require("@/assets/mascot/sylo-sleeping.webp"), loop: true },
  wave: { video: require("@/assets/mascot/sylo-wave.mp4"), still: require("@/assets/mascot/sylo-wave.webp"), loop: false },
};

/** Each of the site's clips as the filmed hedgehog has it (the wave's still is the idle pose it starts and ends on). */
const FILMED: Record<ClipName, { clip: string; still: string }> = {
  idle: { clip: "idle", still: "idle" },
  working: { clip: "working", still: "working" },
  "needs-you": { clip: "needsYou", still: "needsYou" },
  making: { clip: "happy", still: "happy" },
  sleeping: { clip: "sleeping", still: "sleeping" },
  wave: { clip: "wave", still: "idle" },
};

function filmed(name: ClipName): { video: number; still: number; loop: boolean; stacked?: boolean } | null {
  const look = creatureMedia() === "clear" ? "clear" : "light";
  const video = videoOf("hedgehog", FILMED[name].clip, look);
  const still = stillOf("hedgehog", FILMED[name].still, look);
  // a clear clip (stacked alpha) is drawn with its halves put together (media/ClearClip, WebClip `stacked`)
  return video !== null && still !== null ? { video, still, loop: SITE[name].loop, stacked: look === "clear" } : null;
}

/**
 * True when the clips play filmed: their own backdrop (light media, `colors.light.creature.pill`) then fills the whole pod window, so no
 * square of a different colour shows inside the ring. The site's clips sit as a square in the warm interior, faded into it.
 */
export function clipsFilmed(): boolean {
  return creatureArt() === "filmed" && filmed("idle") !== null;
}

/** Each clip as the switch says now: read on every access, so the lab's switch reaches every screen as it draws again. */
export const clipAssets = Object.defineProperties(
  {},
  Object.fromEntries(
    (Object.keys(SITE) as ClipName[]).map((name) => [name, { enumerable: true, get: () => (creatureArt() === "filmed" ? filmed(name) : null) ?? SITE[name] }]),
  ),
) as Readonly<Record<ClipName, { video: number; still: number; loop: boolean; stacked?: boolean }>>;

/**
 * Fill for a <VideoView>: an explicit 100% box, not StyleSheet.absoluteFill. On web expo-video puts the
 * style straight on a <video>, a replaced element, which insets alone don't stretch: it kept its
 * intrinsic 384 px and showed only a corner of the hedgehog in the window.
 */
export const VIDEO_FILL = { position: "absolute", top: 0, left: 0, width: "100%", height: "100%" } as const;

/** Mood -> what the pod window shows. `live: false` = the still only (truthful static poses). */
export function clipForMood(mood: Mood): { clip: ClipName; live: boolean; desaturate?: boolean } {
  switch (mood) {
    case "idle":
    case "listening":
      return { clip: "idle", live: true };
    case "working":
      return { clip: "working", live: true };
    case "needsYou":
      return { clip: "needs-you", live: true };
    case "guard":
      // static guard pose only: never moving toward Allow
      return { clip: "needs-you", live: false };
    case "pleased":
      return { clip: "making", live: true };
    case "sealed":
      return { clip: "sleeping", live: true };
    case "offline":
      return { clip: "idle", live: false, desaturate: true };
  }
}

/** By the clip's source: the site's and the filmed hedgehog's are different players. */
const pool = createPlayerPool<number, VideoPlayer>(2000);

// the app back in front: the loops iOS and Android paused as it went to the back play again (media/pool.ts)
AppState.addEventListener("change", (state) => {
  if (state === "active") pool.resumeLoops();
});

/** Get (or create) the shared player for a clip. Pair every acquire with a release of the player it gave. */
export function acquirePlayer(clip: ClipName): VideoPlayer {
  const asset = clipAssets[clip];
  const player = pool.acquire(asset.video, () => {
    const p = createVideoPlayer(asset.video);
    p.loop = asset.loop;
    p.muted = true;
    p.audioMixingMode = "mixWithOthers";
    if (asset.loop) p.play();
    return p;
  });
  // make always gives a player, so the pool always has one
  return player as VideoPlayer;
}

export function releasePlayer(player: VideoPlayer) {
  pool.releasePlayer(player);
}
