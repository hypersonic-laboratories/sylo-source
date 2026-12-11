// How the word under a sent message changes (Delivered, Read, Sending…, Not sent): a quick crossfade in place. The old word is gone by about 70 ms and the new one
// comes in from about 40 ms, so the two are never both strong; the whole change takes 160 ms, and none at all under reduced motion.
export const STATUS_TX_MS = 160;

export type Frame = { readonly opacity: number };

/** The new word and the old one at t (0..1 of the change, linear). */
export function framesAt(t: number): { readonly into: Frame; readonly out: Frame } {
  "worklet";
  return {
    into: { opacity: Math.min(1, Math.max(0, (t - 0.25) / 0.75)) },
    out: { opacity: Math.min(1, Math.max(0, 1 - t / 0.45)) },
  };
}
