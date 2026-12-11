/**
 * One reading of the window's bottom gesture strip, shared by everything that clears the bar (the bar, the page above it, the call dock): a reading of
 * its own in each of them could disagree for a frame. Pure: the reader and the clock are handed in (gesture-inset.ts hands the native module, the app's
 * state and a timer), so it is tested as it is.
 */
export interface GestureStore {
  /** The strip now (dp), the last reading. */
  get(): number;
  /** Read again; listeners hear a reading that changed. */
  refresh(): void;
  /** Listens while anyone does: the store reads on the first listener, once more late (the window may not have its insets in the first frame) and whenever `watch` says. */
  subscribe(listener: () => void): () => void;
}

export function createGestureStore(
  read: () => number,
  /** Calls `refresh` whenever the strip may have changed (the app coming forward: navigation mode is a system setting); returns what stops it. */
  watch: (refresh: () => void) => () => void,
  later: (refresh: () => void) => () => void,
): GestureStore {
  let value = read();
  const listeners = new Set<() => void>();
  let stop: (() => void) | undefined;
  const refresh = () => {
    const next = read();
    if (next === value) return;
    value = next;
    for (const listener of [...listeners]) listener();
  };
  return {
    get: () => value,
    refresh,
    subscribe(listener) {
      listeners.add(listener);
      if (listeners.size === 1) {
        refresh();
        const stopWatch = watch(refresh);
        const stopLater = later(refresh);
        stop = () => {
          stopWatch();
          stopLater();
        };
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          stop?.();
          stop = undefined;
        }
      };
    },
  };
}
