// Runs a draw at most once a frame, however often it's asked for in between: the live chat's mirror (./link.ts) is asked on every frame the
// connection hears (each streamed word, each of a sync's replayed messages, each receipt that moves), and the screen can show one change a
// frame at most. A draw that must be at once (the person switching chats, the end of a sync) runs now and takes the waiting one's place.
// While a reply streams, draws are also kept `gapMs` apart: each one lays the growing bubble out again, and at a frame each the words came in
// no faster to the eye while the screen dropped frames.

/** Asks for `callback` at the next frame; what it returns lets the request go. */
export type NextFrame = (callback: () => void) => () => void;

export interface FrameBatch {
  /** Draws at the next frame, once for every ask until then. */
  soon(): void;
  /** Draws now, and not again at the next frame for asks made before. */
  now(): void;
  cancel(): void;
}

/** How far apart draws are kept: `gapMs` is read at each ask (0: a frame apart). */
export type Spacing = { gapMs: () => number; clock?: () => number; later?: (callback: () => void, ms: number) => () => void };

export function frameBatch(run: () => void, nextFrame: NextFrame = platformFrame, spacing?: Spacing): FrameBatch {
  let cancelWaiting: (() => void) | undefined;
  const clock = spacing?.clock ?? Date.now;
  const later = spacing?.later ?? timeout;
  let ranAt = -Infinity;
  const draw = () => {
    ranAt = clock();
    run();
  };
  const cancel = () => {
    cancelWaiting?.();
    cancelWaiting = undefined;
  };
  const now = () => {
    cancel();
    draw();
  };
  const atFrame = () =>
    nextFrame(() => {
      cancelWaiting = undefined;
      draw();
    });
  return {
    soon: () => {
      if (cancelWaiting !== undefined) return;
      const wait = ranAt + (spacing?.gapMs() ?? 0) - clock();
      if (wait <= 0) {
        cancelWaiting = atFrame();
        return;
      }
      cancelWaiting = later(() => {
        cancelWaiting = atFrame();
      }, wait);
    },
    now,
    cancel,
  };
}

const FRAME_MS = 16;

function timeout(callback: () => void, ms: number): () => void {
  const timer = setTimeout(callback, ms);
  return () => clearTimeout(timer);
}

/**
 * The platform's next frame: requestAnimationFrame, or a frame's time where there is none, or where it waits for ever (a page hidden in a
 * browser runs no frames, and the chat must still take in what comes, so its words are ready and read out when the person looks again).
 */
function platformFrame(callback: () => void): () => void {
  const hidden = (globalThis as { document?: { visibilityState?: string } }).document?.visibilityState === "hidden";
  if (typeof requestAnimationFrame === "function" && !hidden) {
    const id = requestAnimationFrame(() => callback());
    return () => cancelAnimationFrame(id);
  }
  const timer = setTimeout(callback, FRAME_MS);
  return () => clearTimeout(timer);
}
