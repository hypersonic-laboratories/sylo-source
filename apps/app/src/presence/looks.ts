/**
 * Your Sylo's look: one of the six creatures (presence/rig), or one of the plush shape bots (presence/plush), the second set kept
 * for this choice. The onboarding store holds the creature (`species`, always one of the six, so everything drawn as a creature
 * has one) and the bot when one is chosen (`bot`); the profile your Sylo holds names the look by one id (`character`), the bot's
 * when there is one. Pure.
 *
 *   characterOf({ species: "fox", bot: null })      // "fox"
 *   characterOf({ species: "fox", bot: "star" })    // "star"
 *   lookOf("star")                                  // { bot: "star" }
 *   lookOf("fox")                                   // { species: "fox", bot: null }
 *   lookOf("dragon")                                // undefined: a look from a newer app, which this one keeps (`newerLook`) and never replaces
 */

import { SHAPES, type ShapeId } from "./plush/shapes";
import type { PlushState } from "./plush/sim";
import type { AvatarState } from "./rig/pose";
import { SPECIES } from "./rig/species";
import type { Species } from "./store";

/** The shape bots offered beside the creatures: six, as the creatures are, the friendliest of the fourteen bodies. */
export const BOT_SET: readonly ShapeId[] = ["circle", "star", "heart", "flower", "ghost", "cloud"];

/** The picker's sets of looks: the creatures, and the shape bots. */
export type LookSet = "creatures" | "bots";

/** The sets the picker offers, in its track's order: the creatures alone for now (the bots kept working for a later choice). */
export const OFFERED: readonly LookSet[] = ["creatures"];

/** The set the picker shows: the one asked for if it's offered, else the first offered. */
export function shownSet(asked: LookSet | undefined, offered: readonly LookSet[] = OFFERED): LookSet {
  return asked !== undefined && offered.includes(asked) ? asked : offered[0]!;
}

/** What the store holds of the look. */
export interface LookChoice {
  readonly species: Species;
  readonly bot: ShapeId | null;
  /**
   * A look your Sylo holds that this app doesn't draw (one a newer app gave it): kept as its id, so this app's own creature (drawn in
   * its place) is never sent over it. Cleared by a look chosen here.
   */
  readonly newerLook?: string | null;
}

/** The id the profile names the look by: a newer app's look this one keeps, else the bot when one is chosen, otherwise the creature. */
export function characterOf(choice: LookChoice): string {
  return choice.newerLook ?? choice.bot ?? choice.species;
}

/**
 * What a profile's character means for the store, and what a tile in the picker sets: a creature (and no bot), a bot (the creature kept
 * underneath), or undefined for nothing this app draws. Either one clears a newer app's look.
 */
export function lookOf(character: string): Partial<LookChoice> | undefined {
  if (SPECIES.some((s) => s.id === character)) return { species: character as Species, bot: null, newerLook: null };
  if (Object.hasOwn(SHAPES, character)) return { bot: character as ShapeId, newerLook: null };
  return undefined;
}

/**
 * A bot in a round window of `size`: its canvas leaves room to hop round a body about half its width, so in a window it's drawn larger
 * and a little up, its body about as big as a creature's in the same window, its base above the rim.
 */
export function botFrame(size: number): { size: number; left: number; top: number } {
  const zoom = 1.3;
  return { size: size * zoom, left: (size - size * zoom) / 2, top: (size - size * zoom) / 2 - size * 0.08 };
}

/** Whether a look is the store's choice now. */
export function isChosen(choice: LookChoice, character: string): boolean {
  return characterOf(choice) === character;
}

/** The bot's nearest pose to the rig's state: it has no laptop, phone or shield, so working is working, talking on a call talks, a guard needs you. */
export function plushStateFor(state: AvatarState): PlushState {
  switch (state) {
    case "thinking":
      return "thinking";
    case "working":
      return "working";
    case "wave":
    case "happy":
      return "happy";
    case "needsYou":
    case "guard":
      return "needsYou";
    case "sleeping":
    case "offline":
      return "sleeping";
    case "phoneTalk":
      return "talking";
    default:
      return "idle";
  }
}
