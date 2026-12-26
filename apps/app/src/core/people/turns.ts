import type { DeviceStore } from "../platform/device-store.ts";

const queues = new WeakMap<DeviceStore, Map<string, Promise<unknown>>>();

/**
 * Runs `change` once every change of the note `key` begun before it is done: a change reads the note and writes it whole, so two at once would
 * each write from the same read, and one of them would be lost.
 */
export function inTurn<T>(store: DeviceStore, key: string, change: () => Promise<T>): Promise<T> {
  const waiting = queues.get(store) ?? new Map<string, Promise<unknown>>();
  queues.set(store, waiting);
  const done = (waiting.get(key) ?? Promise.resolve()).then(change, change);
  waiting.set(
    key,
    done.catch(() => undefined),
  );
  return done;
}
