// The app's hidden ways in: quick taps on a title, as other apps hide theirs (the developer screen, ten on Settings › Account's title; a
// server of the person's own, ten on the sign-in heading). Nothing on screen hints at them.

export const TAPS_TO_OPEN = 10;
/** Each tap must come this soon after the one before, or the count starts again. */
export const TAP_GAP_MS = 700;

export interface Taps {
  readonly count: number;
  readonly lastAt: number;
}

export const NO_TAPS: Taps = Object.freeze({ count: 0, lastAt: Number.NEGATIVE_INFINITY });

/** One more tap at `now`: the count it makes, and whether it opens what the taps hide (after `toOpen` of them), which starts the count again. */
export function tapped(taps: Taps, now: number, toOpen: number = TAPS_TO_OPEN): { readonly taps: Taps; readonly opens: boolean } {
  const count = now - taps.lastAt <= TAP_GAP_MS ? taps.count + 1 : 1;
  return count >= toOpen ? { taps: NO_TAPS, opens: true } : { taps: { count, lastAt: now }, opens: false };
}
