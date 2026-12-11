// Gives the screen its turn: resolves after whatever is waiting to run (a frame, a tap, a scroll) has run. Long work on the one thread that draws
// the app does a few milliseconds of itself and awaits this, so nothing it does holds a frame back for long.
//
// The browser's own `scheduler.yield()` where it has one (it keeps the work's place in the queue); else a message, which a browser runs as soon as
// the queue is clear and never delays the way a nested `setTimeout` is delayed (4 ms after the fifth in a row); else `setTimeout`, which is what
// React Native has and which it does not delay.

interface Scheduler {
  yield?: () => Promise<void>;
}

/** A long task is anything the thread holds for longer than this (the browser's own definition); the vault's slices stay well under it. */
export const LONG_TASK_MS = 50;

export function yieldNow(): Promise<void> {
  const scheduler = (globalThis as { scheduler?: Scheduler }).scheduler;
  if (typeof scheduler?.yield === "function") {
    return scheduler.yield();
  }
  if (typeof MessageChannel === "function" && typeof document !== "undefined") {
    return new Promise((resolve) => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        channel.port1.close();
        resolve();
      };
      channel.port2.postMessage(0);
    });
  }
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** Milliseconds on a clock that only goes forward, for measuring how long a slice of work has held the thread. */
export function monotonicNow(): number {
  return typeof performance === "object" && typeof performance.now === "function" ? performance.now() : Date.now();
}
