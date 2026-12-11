/**
 * The frames a session's stream pushes, handed to the thread at most once per `ms`. Pure but for its clock (tested).
 *
 * A session writing fast (a run printing, a burst of lines) pushes a frame per line, and each frame used to be its own state change: a render of the thread, its rows
 * and the list per frame, on a phone that can draw a few of them a second. Here the first frame goes at once (the leading edge) and the ones that follow within
 * the window go together, in order, when it ends (the trailing edge): never one dropped or reordered, and the batch is applied in one tick, so React draws it once.
 */

export type WindowClock = { now: () => number; set: (fn: () => void, ms: number) => unknown; clear: (handle: unknown) => void };
const realClock: WindowClock = { now: () => Date.now(), set: (fn, ms) => setTimeout(fn, ms), clear: (h) => clearTimeout(h as ReturnType<typeof setTimeout>) };

export type FrameWindow<T> = {
  /** A frame that may wait for the window to end. */
  push: (frame: T) => void;
  /** Anything waiting goes now, in order (before a frame that must not overtake it). */
  flush: () => void;
  /** Drop what is waiting (the thread is going). */
  cancel: () => void;
};

export function createFrameWindow<T>(ms: number, apply: (frames: T[]) => void, clock: WindowClock = realClock): FrameWindow<T> {
  let waiting: T[] = [];
  let timer: unknown = null;
  let appliedAt = Number.NEGATIVE_INFINITY;
  const flush = () => {
    if (timer !== null) clock.clear(timer);
    timer = null;
    if (waiting.length === 0) return;
    const frames = waiting;
    waiting = [];
    appliedAt = clock.now();
    apply(frames);
  };
  return {
    push: (frame) => {
      waiting.push(frame);
      if (timer !== null) return;
      const wait = ms - (clock.now() - appliedAt);
      if (wait <= 0) flush();
      else timer = clock.set(flush, wait);
    },
    flush,
    cancel: () => {
      if (timer !== null) clock.clear(timer);
      timer = null;
      waiting = [];
    },
  };
}
