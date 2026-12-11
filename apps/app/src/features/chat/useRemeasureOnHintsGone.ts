import { type RefObject, useEffect, useRef } from "react";

/**
 * A list given a height for a row as `getFixedItemSize` keeps that height as the row's own and drops the row's layouts that say otherwise (Legend List 3.6.0: a fixed size
 * equal to the one it holds skips the measuring and the layout). When the function it asks changes (the hints for the first frame are let go: apps/code/useRowHints.ts) it
 * is asked no more, but it still holds the heights it was given: every drawn row is measured again, where heights that were right move nothing.
 */
export function useRemeasureOnHintsGone(list: RefObject<{ clearCaches?(options?: { mode?: "sizes" | "full" }): void } | null>, knownSize: unknown): void {
  const was = useRef(knownSize);
  useEffect(() => {
    if (was.current === knownSize) return;
    was.current = knownSize;
    list.current?.clearCaches?.({ mode: "sizes" });
  }, [list, knownSize]);
}
