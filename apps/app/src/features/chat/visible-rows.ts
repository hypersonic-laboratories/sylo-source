/**
 * The rows on screen, as the list says them: each row a scroll brings into view changes them. They are held outside React, and each reader takes
 * only what it makes of them (whether the working turn is on screen, which card has the light, whether a page above is due), so a scroll draws the
 * screen again only when one of those changes. Held in the screen's state, every change drew the whole chat screen, its list's frame and its dock
 * again, about four times a second while the thread scrolled.
 *
 *   const [visible] = useState(() => visibleRows(250));   <Transcript onVisibleIdsChange={visible.see} />
 *   const onScreen = useVisibleRead(visible, (ids) => ids === null || ids.includes(turnId));
 */
import { useRef, useSyncExternalStore } from "react";

import { beat } from "./beat";

export type VisibleRows = {
  /** The list's rows on screen now: the first change is handed on at once, the ones after it at most every `ms` (./beat.ts). */
  readonly see: (ids: readonly string[]) => void;
  /** The rows on screen as last handed on; null until the list has said. */
  readonly ids: () => readonly string[] | null;
  readonly subscribe: (listener: () => void) => () => void;
  readonly stop: () => void;
};

export function visibleRows(ms: number): VisibleRows {
  let now: readonly string[] | null = null;
  const listeners = new Set<() => void>();
  const pace = beat<readonly string[]>((ids) => {
    now = ids;
    for (const listener of listeners) listener();
  }, ms);
  return {
    see: pace.push,
    ids: () => now,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    stop: pace.stop,
  };
}

/** The rows on screen as fixed ones, for what is read without a list (a test). */
export function fixedRows(ids: readonly string[] | null): VisibleRows {
  return { see: () => undefined, ids: () => ids, subscribe: () => () => undefined, stop: () => undefined };
}

/**
 * What `read` makes of the rows on screen: the component draws again only when that changes, by `same` (a value compared as it is by default:
 * a boolean, a string). A new object that is the same as the last by `same` is the last one, so a reader of it does not draw either.
 */
export function useVisibleRead<T>(rows: VisibleRows, read: (ids: readonly string[] | null) => T, same: (a: T, b: T) => boolean = Object.is): T {
  const last = useRef<{ value: T } | null>(null);
  const snapshot = () => {
    const value = read(rows.ids());
    const was = last.current;
    if (was !== null && same(was.value, value)) return was.value;
    last.current = { value };
    return value;
  };
  return useSyncExternalStore(rows.subscribe, snapshot, snapshot);
}
