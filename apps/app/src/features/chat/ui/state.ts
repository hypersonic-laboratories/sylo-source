/**
 * What the person did to a block on this device, for as long as the app runs: which choice of a block was sent (so a block sends once, rule
 * 273, and keeps showing which one even after its row scrolls away and back), and which items of a checklist are ticked (ticks are only
 * visual and never leave the device; turning a list into Things is a later action). Nothing here is stored or sent anywhere.
 *
 *   useSpent(blockKey)              the key of the choice sent from this block, or undefined
 *   spend(blockKey, choiceKey)      the first send wins: a block that's spent stays spent
 *   useTicks(blockKey) / tick(…)    a checklist's ticked items, by index
 *
 * A block's key is its message's and its place in it (`<message id>:<block index>`), so two replies that write the same block keep apart.
 */
import { useSyncExternalStore } from "react";

const spent = new Map<string, string>();
const ticks = new Map<string, ReadonlySet<number>>();
const listeners = new Set<() => void>();

function changed() {
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Marks a block as spent by one of its choices; false when it was spent already (the tap does nothing). */
export function spend(blockKey: string, choiceKey: string): boolean {
  if (spent.has(blockKey)) return false;
  spent.set(blockKey, choiceKey);
  changed();
  return true;
}

export function useSpent(blockKey: string): string | undefined {
  return useSyncExternalStore(
    subscribe,
    () => spent.get(blockKey),
    () => spent.get(blockKey),
  );
}

const NO_TICKS: ReadonlySet<number> = new Set();

/** Ticks or unticks a checklist's item. */
export function tick(blockKey: string, item: number) {
  const now = new Set(ticks.get(blockKey) ?? NO_TICKS);
  if (now.has(item)) now.delete(item);
  else now.add(item);
  ticks.set(blockKey, now);
  changed();
}

export function useTicks(blockKey: string): ReadonlySet<number> {
  return useSyncExternalStore(
    subscribe,
    () => ticks.get(blockKey) ?? NO_TICKS,
    () => ticks.get(blockKey) ?? NO_TICKS,
  );
}

/** Dev: forget every block's taps (the lab's "reset"). */
export function forgetBlocks() {
  spent.clear();
  ticks.clear();
  changed();
}
