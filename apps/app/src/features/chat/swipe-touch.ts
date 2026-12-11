/**
 * Which message a finger is on, for the list's one swipe-to-reply pan (./SwipeReply.tsx). A row holds no gesture: its bubble reports the touch
 * that lands on it (`touch`) and the pan, which is the list's, moves whichever row this names. The row that is named draws its slide and its
 * reply arrow; the others subscribe and stay as they were. The name is kept `MARK_LINGER_MS` after the finger lifts, as the row springs home
 * and the arrow fades. Kept free of the native gesture and animation libraries so the unit tests can mount it (./swipe-touch.test.ts).
 */
import { useSyncExternalStore } from "react";

/** How long (ms) the row stays named after the finger is off it: the row springs home in about 150 ms, and the arrow goes with it. */
export const MARK_LINGER_MS = 500;

export type SwipeTouches = {
  subscribe: (listener: () => void) => () => void;
  /** The row that has the finger (or just had it), if any. */
  holder: () => string | null;
  /** A finger landed on row `id`; `reply` is what a completed swipe on it does. */
  touch: (id: string, reply: () => void) => void;
  /** The finger is done: the row stays named for `MARK_LINGER_MS` more. */
  release: () => void;
  /** A swipe on the holder completed. */
  reply: () => void;
};

/** `onSwitch` runs when the name moves from one row to another, before the new row hears of it (the pan's travel starts from zero on the new row). */
export function swipeTouches(onSwitch: () => void = () => undefined): SwipeTouches {
  let holder: string | null = null;
  let doReply: () => void = () => undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const l of [...listeners]) l();
  };
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    holder: () => holder,
    touch(id, reply) {
      clearTimeout(timer);
      doReply = reply;
      if (id === holder) return;
      if (holder !== null) onSwitch();
      holder = id;
      notify();
    },
    release() {
      clearTimeout(timer);
      if (holder === null) return;
      timer = setTimeout(() => {
        holder = null;
        doReply = () => undefined;
        notify();
      }, MARK_LINGER_MS);
    },
    reply() {
      doReply();
    },
  };
}

/** Whether row `id` is the one named, drawing only the leaf that asks (a row's own draw is not involved). */
export function useHeld(touches: SwipeTouches, id: string | null): boolean {
  return useSyncExternalStore(
    touches.subscribe,
    () => id !== null && touches.holder() === id,
    () => false,
  );
}

/** How long (ms) the times stay drawn after the finger lets go: the rows spring home in about 150 ms and the times fade with them. */
export const REVEAL_LINGER_MS = 350;

export type RevealFlag = { subscribe: (listener: () => void) => () => void; get: () => boolean; start: () => void; end: () => void };

/** Whether the list's rows are showing their times (the swipe to the left): true from when it takes hold until `REVEAL_LINGER_MS` after the finger lets go, so only then does a row draw its time. */
export function revealFlag(): RevealFlag {
  let on = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<() => void>();
  const set = (next: boolean) => {
    if (on === next) return;
    on = next;
    for (const l of [...listeners]) l();
  };
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    get: () => on,
    start() {
      clearTimeout(timer);
      set(true);
    },
    end() {
      clearTimeout(timer);
      if (on) timer = setTimeout(() => set(false), REVEAL_LINGER_MS);
    },
  };
}

export function useRevealing(flag: RevealFlag): boolean {
  return useSyncExternalStore(flag.subscribe, flag.get, () => false);
}
