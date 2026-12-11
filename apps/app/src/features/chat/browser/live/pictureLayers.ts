// The pictures a sealed view of the person's own Chrome keeps on its stage while the newest one is being drawn: see SealedPicture.tsx. Pure, so the order the
// stage meets pictures in is tested without a screen.
//
// One picture is decoded at a time. The phone decodes at its own pace, and a page that is loading sends many pictures a second: a decode that is cut off by
// the next picture arriving never finishes, so a phone slower than the stream (a busy one, a big landscape picture) drew nothing newer for as long as the
// stream ran, while every arrival mounted another `Image` and rendered the stage again. So the decode that has begun is let finish, and only the newest
// picture that arrived meanwhile waits behind it (each arrival replaces the one waiting): the stage moves on at the phone's pace, never has more than two
// pictures mounted, and renders once for an arrival that has to wait for nothing and once for a picture drawn.

/**
 * How long a picture is waited for before the ones beneath it go anyway, when the phone has not said it loaded: a safety for a phone that never does, not
 * the usual way (a picture's own load is). Long enough for a slow phone's decode of the biggest picture the extension sends. The stage's hand-over from a live
 * picture to the kept frame (waiting.ts `liveLayer`) waits no longer.
 */
export const SETTLE_MS = 2000;

/** A picture on the stage, numbered by the order it arrived in. */
export interface Layer<P> {
  readonly n: number;
  readonly picture: P;
}

/**
 * What the stage holds: the picture on screen (`shown`, drawn, with nothing yet before the first), the one being decoded over it (`loading`, which draws
 * nothing until it has loaded, so `shown` is seen through it), and the newest one that came while that was decoding (`waiting`, not mounted).
 */
export interface Stack<P> {
  readonly shown: Layer<P> | null;
  readonly loading: Layer<P> | null;
  readonly waiting: Layer<P> | null;
}

/** The stage of a view that begins with this picture, which is the one being decoded. */
export function begun<P>(layer: Layer<P>): Stack<P> {
  return { shown: null, loading: layer, waiting: null };
}

/** The stage begins again from this picture, which is decoded over the one on screen (kept until it is drawn): what a stalled stage does to heal. */
export function restarted<P>(stack: Stack<P>, layer: Layer<P>): Stack<P> {
  return { shown: stack.shown, loading: layer, waiting: null };
}

/** A newer picture: decoded now when nothing is, else it waits (and the one that waited before it is dropped, never having been mounted). */
export function arrived<P>(stack: Stack<P>, layer: Layer<P>): Stack<P> {
  if (stack.loading === null) {
    return { shown: stack.shown, loading: layer, waiting: null };
  }
  return { shown: stack.shown, loading: stack.loading, waiting: layer };
}

/**
 * The picture `n` has been drawn (it decoded, or has had time to): it is what is on screen, and the waiting one starts to be decoded. A picture that is not
 * the one being decoded (a late word of one already gone) changes nothing, and the same stack comes back.
 */
export function drawn<P>(stack: Stack<P>, n: number): Stack<P> {
  if (stack.loading === null || stack.loading.n !== n) {
    return stack;
  }
  return { shown: stack.loading, loading: stack.waiting, waiting: null };
}

/**
 * The picture `n` could not be drawn (the phone failed to decode it): it goes, what is on screen stays on screen, and the waiting one starts to be decoded.
 * A picture that is not the one being decoded changes nothing.
 */
export function failed<P>(stack: Stack<P>, n: number): Stack<P> {
  if (stack.loading === null || stack.loading.n !== n) {
    return stack;
  }
  return { shown: stack.shown, loading: stack.waiting, waiting: null };
}

/** The pictures to mount, the one on screen beneath the one decoding over it. */
export function mounted<P>(stack: Stack<P>): Layer<P>[] {
  const all: Layer<P>[] = [];
  if (stack.shown !== null) {
    all.push(stack.shown);
  }
  if (stack.loading !== null) {
    all.push(stack.loading);
  }
  return all;
}

/**
 * The stack after the layer that is wanted changes to `want` (an address, for the still under the page): the first one is decoded alone, a later one over the
 * one on screen, which stays until it is drawn. None wanted (the frame was forgotten): nothing of the old one stays. The same stack comes back when `want` is
 * already the newest layer.
 */
export function followed<P>(stack: Stack<P>, want: P | undefined, n: number): Stack<P> {
  const newest = stack.waiting ?? stack.loading ?? stack.shown;
  if (want === undefined) {
    return newest === null ? stack : { shown: null, loading: null, waiting: null };
  }
  if (newest !== null && newest.picture === want) {
    return stack;
  }
  return newest === null ? begun({ n, picture: want }) : arrived(stack, { n, picture: want });
}
