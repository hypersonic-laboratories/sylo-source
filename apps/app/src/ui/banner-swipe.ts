/**
 * The banner's swipe, as numbers (ui/Banner draws it; ./banner-swipe.test.ts holds them): where the card sits under a finger, and whether a
 * release dismisses it. Worklets, so the gesture runs on the UI thread. A swipe sideways never reaches here: the pan fails on it.
 */

/** A swipe up dismisses past this share of the card's height... */
export const DISMISS_AT = 0.3;
/** ...or released this fast upward (pt/s). */
export const DISMISS_VELOCITY = 600;
/** Pulled down, the card follows this much of the finger and no more. */
export const PULL = 0.15;

/** Where the card sits (pt from its rest) with the finger `translationY` from where it began: up with the finger, down at a fraction. */
export function bannerOffset(translationY: number): number {
  "worklet";
  return translationY < 0 ? translationY : translationY * PULL;
}

/** Whether a release at `translationY` (pt, negative is up) moving `velocityY` (pt/s) dismisses a card `height` pt tall. */
export function dismissesBanner(translationY: number, velocityY: number, height: number): boolean {
  "worklet";
  return translationY < -height * DISMISS_AT || velocityY < -DISMISS_VELOCITY;
}
