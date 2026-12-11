// The hidden way in to the developer screen: ten quick taps on a title, as other apps hide theirs. Nothing on screen hints at it.

export const TAPS_TO_OPEN = 10;
/** Each tap must come this soon after the one before, or the count starts again. */
export const TAP_GAP_MS = 700;

export interface Taps {
  readonly count: number;
  readonly lastAt: number;
}

export const NO_TAPS: Taps = Object.freeze({ count: 0, lastAt: Number.NEGATIVE_INFINITY });

/** One more tap at `now`: the count it makes, and whether it opens the screen, which starts the count again. */
export function tapped(taps: Taps, now: number): { readonly taps: Taps; readonly opens: boolean } {
  const count = now - taps.lastAt <= TAP_GAP_MS ? taps.count + 1 : 1;
  return count >= TAPS_TO_OPEN ? { taps: NO_TAPS, opens: true } : { taps: { count, lastAt: now }, opens: false };
}
