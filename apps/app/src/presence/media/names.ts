/**
 * The filmed creatures' clips, by name, as they sit in assets/creatures/<species>/<clip>.<theme>.<mp4|webp>:
 *
 *   loops        idle thinking working happy needsYou sleeping phone phoneTalk covering   (a clip and its still each)
 *   still only   guard                                                          (never moving toward Allow)
 *   one-shots    wave greeting react-love react-laugh react-yes react-wow react-cheer   (start and end on the idle pose)
 *   transitions  idle-to-<loop>, <loop>-to-idle for every loop but idle         (idle is the hub)
 *
 * Pure: the manifest's test and the player both read it.
 */
import type { AvatarState } from "../rig/pose";

export const LOOPS = ["idle", "thinking", "working", "happy", "needsYou", "sleeping", "phone", "phoneTalk", "covering"] as const;
export type LoopClip = (typeof LOOPS)[number];

export const STILL_ONLY = ["guard"] as const;

export const REACTIONS = ["react-love", "react-laugh", "react-yes", "react-wow", "react-cheer"] as const;
export type ReactionShot = (typeof REACTIONS)[number];

/**
 * The greeting: a blink and a wave (about 3.6 s) that begins and ends on the very same idle frame, so it loops with no seam and lands
 * on idle like every one-shot. Played when your Sylo's avatar is tapped open, before it settles into its state's clip.
 */
export const GREETING = "greeting";

/**
 * The hatch: the creature curled up as it was in its egg bursts out of the ball, a few pieces of shell flying, spins round once and lands on
 * its idle pose (its last frame is idle's first). Played once, on the egg screen, as the shell breaks (features/onboarding/egg). Clear media only.
 */
export const HATCH = "hatch";

export const ONE_SHOTS = ["wave", GREETING, HATCH, ...REACTIONS] as const;
export type OneShot = (typeof ONE_SHOTS)[number];

/** The media's look: a pill theme's clips (composited on that pill), or "clear", the creature cut out (transparent, stacked alpha). */
export type MediaTheme = "light" | "dark" | "clear";
/** The two pills every clip was composited on. */
export type PillTheme = Exclude<MediaTheme, "clear">;
export const THEMES: readonly PillTheme[] = ["light", "dark"];

/** Every transition through the idle hub: into each loop and back out of it. */
export const TRANSITIONS: readonly string[] = LOOPS.filter((l) => l !== "idle").flatMap((l) => [`idle-to-${l}`, `${l}-to-idle`]);

export const toIdle = (loop: LoopClip) => `${loop}-to-idle`;
export const fromIdle = (loop: LoopClip) => `idle-to-${loop}`;

/** A one-shot of the set: a wave, the greeting, a reaction (not a transition). */
export function isOneShotClip(clip: string): boolean {
  return (ONE_SHOTS as readonly string[]).includes(clip);
}

/** Which clips loop, by name (the rest play once). */
export function loops(clip: string): boolean {
  return (LOOPS as readonly string[]).includes(clip);
}

/**
 * What a rig state shows filmed: the still under everything, and the loop over it (null: the still alone). Guard holds still; offline is
 * the idle still, greyed; a wave is the wave once, landing on idle.
 */
export function shotFor(state: AvatarState): { still: string; loop: LoopClip | null; once?: OneShot; grey?: boolean } {
  switch (state) {
    case "guard":
      return { still: "guard", loop: null };
    case "offline":
      return { still: "idle", loop: null, grey: true };
    case "wave":
      return { still: "idle", loop: "idle", once: "wave" };
    default:
      return { still: state, loop: state };
  }
}

/** The one-shot for a reaction your Sylo puts on a message: ❤️ love, 😂 laugh, 👍 yes, 😮 wow, 🎉 cheer; any other emoji, yes. */
export function reactionShot(emoji: string): ReactionShot {
  // the bare emoji: no variation selector, no skin tone
  const bare = emoji.replace(/[︎️]|\uD83C[\uDFFB-\uDFFF]/g, "");
  switch (bare) {
    case "❤":
    case "😍":
    case "🥰":
      return "react-love";
    case "😂":
    case "🤣":
      return "react-laugh";
    case "😮":
    case "😯":
    case "😲":
    case "🤯":
      return "react-wow";
    case "🎉":
    case "🥳":
      return "react-cheer";
    default:
      return "react-yes";
  }
}
