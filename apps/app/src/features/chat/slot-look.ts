// What the composer's trailing slot looks like for a mode (./composer-rules.ts), as plain numbers. Each look is a pure function of the mode and
// whether a send has just lifted the arrow, and the views take it as their style props (opacity and transform, eased by CSS transitions), so what is
// drawn is always what the mode says: nothing is a final write by an animation that a React commit can land a frame before or after.

import { t } from "@lingui/core/macro";
import type { Mode } from "./composer-rules";

/** How far the arrow leaves upward on a send, pt. */
export const LIFT_PT = 14;
/** How long the arrow takes to leave, ms. */
export const LIFT_MS = 160;
/**
 * Send and stop share one fixed slot: the glyph that goes leaves first, then the other comes in, each over this (ms), so the two never cross in
 * the circle. Reduce Motion crossfades them in place over `duration.quick` instead.
 */
export const SWAP_MS = 120;
/** The scale a glyph leaves to and comes in from: a little smaller, never from nothing. */
export const SWAP_SCALE = 0.9;
/** When a quiet arrow is back after a send, ms from the press: the server's thinking frame usually lands inside this, so stop takes the slot before it blinks in. */
export const RETURN_MS = 600;

export type SlotLook = {
  /** The mic: always drawn, in every mode, where there is something to write a take down with (`micHere`). */
  mic: 0 | 1;
  /** The mic's own slot beside the trailing circle: held in every mode, so nothing moves when words appear or a turn starts. */
  micAside: 0 | 1;
  arrow: { opacity: 0 | 1; lift: number; scale: number };
  stop: { opacity: 0 | 1; scale: number };
};

/**
 * `lifted`: a send has just sent the arrow away; Reduce Motion never moves it (it only fades). `micHere`: the mic is drawn beside the circle, in every mode;
 * false only where a take cannot be written down (a coding session's dictation on a connection that does not do it), and then the circle has the row to itself.
 */
export function slotLook(mode: Mode, lifted: boolean, reduced: boolean, micHere = true): SlotLook {
  // Reduce Motion never lifts the arrow, so a held send leaves it drawn
  const arrowOn = mode !== "stop" && !(lifted && !reduced);
  return {
    mic: micHere ? 1 : 0,
    micAside: micHere ? 1 : 0,
    arrow: { opacity: arrowOn ? 1 : 0, lift: lifted && !reduced ? -LIFT_PT : 0, scale: arrowOn || reduced ? 1 : SWAP_SCALE },
    stop: { opacity: mode === "stop" ? 1 : 0, scale: mode === "stop" || reduced ? 1 : SWAP_SCALE },
  };
}

/** How long the arrow stays away after a send, whatever the send did: new words bring it back once it has left, anything else waits out the return. */
export function liftSpan(mode: Mode): number {
  return mode === "send" ? LIFT_MS : RETURN_MS;
}

/** ms until a lift pressed `since` ms ago is over in `mode`; 0 when it already is. The mode may change while the lift runs, so this is asked again then. */
export function liftLeft(mode: Mode, since: number): number {
  return Math.max(0, liftSpan(mode) - since);
}

/** What the circle beside the mic is and says, from the mode: Send is always drawn, and is not pressable (nor read as enabled) with nothing to send. */
export function circleOf(mode: Mode, name: string): { label: string; disabled: boolean; hint: string | undefined } {
  return {
    label: mode === "stop" ? t`Stop ${name}` : t`Send`,
    disabled: mode === "idle",
    hint: mode === "idle" ? t`Type a message first` : undefined,
  };
}
