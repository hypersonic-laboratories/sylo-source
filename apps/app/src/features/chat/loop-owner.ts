/**
 * The turn whose ledger runs the screen's one working loop: the active turn while its ledger is on screen, else none (the header's status line has it).
 *
 * A store, not a context value: a context value changed at each message's start and end drew every reply row on screen for a flag that is true on
 * one of them. A row asks `useOwnsLoop` for its own boolean, so only the turn that gives the loop up and the one that takes it draw.
 */
import { createContext, createElement, type ReactNode, use, useLayoutEffect, useState, useSyncExternalStore } from "react";

export type LoopOwnerStore = {
  /** The owner now, and the way to follow it (`useSyncExternalStore`'s two). */
  get: () => string | null;
  subscribe: (listener: () => void) => () => void;
  /** Hand the loop to this turn (or to none); the rows that gain or lose it are told. */
  set: (id: string | null) => void;
  /** Name the owner without telling anyone yet: what a row drawing in this same pass reads, ahead of the `set` that tells the rows already there. */
  adopt: (id: string | null) => void;
};

export function createLoopOwnerStore(): LoopOwnerStore {
  let owner: string | null = null;
  // what the listeners last heard: `adopt` moves `owner` ahead of it, and `set` catches the rows up
  let told: string | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => owner,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    adopt: (id) => {
      owner = id;
    },
    set: (id) => {
      owner = id;
      if (id === told) return;
      told = id;
      for (const listener of [...listeners]) listener();
    },
  };
}

/** Outside a chat screen nobody owns the loop. */
const NO_LOOP_OWNER: LoopOwnerStore = { get: () => null, subscribe: () => () => undefined, set: () => undefined, adopt: () => undefined };
export const LoopOwnerContext = createContext<LoopOwnerStore>(NO_LOOP_OWNER);

/** Whether this turn's ledger runs the screen's working loop. Draws the row only when the answer changes. */
export function useOwnsLoop(id: string): boolean {
  const store = use(LoopOwnerContext);
  return useSyncExternalStore(
    store.subscribe,
    () => store.get() === id,
    () => false,
  );
}

/** One screen's loop owner: the turn it names holds the loop, and the rows under it read their own boolean. */
export function LoopOwnerProvider({ owner, children }: { owner: string | null; children: ReactNode }) {
  const [store] = useState(createLoopOwnerStore);
  // A row that mounts in this same pass (a reply starting) reads the owner in its first draw, so it shows the loop from its first frame; writing the
  // same value again is harmless, so a pass that React repeats or drops leaves nothing behind
  store.adopt(owner);
  // before the paint, so the rows already there gain or lose the loop in the frame the screen changes
  useLayoutEffect(() => store.set(owner), [store, owner]);
  return createElement(LoopOwnerContext, { value: store }, children);
}
