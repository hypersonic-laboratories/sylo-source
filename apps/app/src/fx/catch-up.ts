/**
 * The catch-up rule of a streaming reply (the same as Sylo RS's): whether the words a block just gained fade in under a veil of their own, or
 * show at once. The chat commits a reply's words about every 80 ms and there is no clock between that and the screen, so a lump (a stall at the
 * edge, then everything at once) arrives as one big commit, and a stalled JS thread paints late: both show without a veil, so the fade never lags
 * the stream or covers words that were read already.
 */

/** ms: words painted this long after they grew (a stalled JS thread) snap in. */
export const LAG = 350;

/** chars: a jump this big in one commit is a catch-up, not a chunk. */
export const BURST = 240;

export function takesVeil({
  animate,
  ending,
  lag,
  added,
}: {
  /** The reply is still streaming and motion is on. */
  animate: boolean;
  /** The stream's last commit: it reveals the word it held back, veiled like any chunk. */
  ending: boolean;
  /** ms since the words grew. */
  lag: number;
  /** Characters this commit added. */
  added: number;
}): boolean {
  if (!(animate || ending)) return false;
  // the last commit's server time says nothing about lag
  if (animate && lag > LAG) return false;
  return added <= BURST;
}
