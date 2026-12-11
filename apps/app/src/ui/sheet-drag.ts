/** A sheet's drag down, as numbers (the gesture is in ./DetailSheet.tsx): how far it follows the finger, and when a release lets it go. */

/** The share of the sheet's height a release past which dismisses it. */
const DISMISS_AT = 0.25;
/** A flick (pt/s) that dismisses it however short it travelled. */
const DISMISS_VELOCITY = 700;
/** Pulled up (above its resting place) it follows at this share of the finger: a sheet resists, it does not leave its edge. */
const RESIST_UP = 0.12;

/** Where the sheet sits (pt below its resting place) for a drag of `translationY` (positive is down). */
export function sheetOffset(translationY: number): number {
  "worklet";
  return translationY < 0 ? translationY * RESIST_UP : translationY;
}

/** Whether a release at `translationY` (pt, positive is down) moving `velocityY` (pt/s) dismisses a sheet `height` pt tall. */
export function dismissesSheet(translationY: number, velocityY: number, height: number): boolean {
  "worklet";
  return translationY > height * DISMISS_AT || velocityY > DISMISS_VELOCITY;
}
