/** Whether a newer web build is out and the page is too busy to reload onto it: the "New version" pill (./UpdatePill.tsx) shows while this is true. */
import { useSyncExternalStore } from "react";

let waiting = false;
const listeners = new Set<() => void>();

export function setUpdateWaiting(next: boolean): void {
  if (next === waiting) return;
  waiting = next;
  for (const listener of Array.from(listeners)) listener();
}

export function useUpdateWaiting(): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => waiting,
    () => false,
  );
}
