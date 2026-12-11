// What ends each row of the transcript, across (its last bubble's left and right edges), kept by the row's id: the row under it reads it to
// tell whether a reaction's chip, drawn up over that row, would touch it (./reaction-chip.ts). Kept after a row leaves the list, so a row
// scrolled back into view under it settles at once.
//
//   setFoot(item.id, { left: 210, right: 370, width: 370 });   // from the row, once it's laid out
//   const above = useFoot(idOfTheRowAbove);                      // in the row under it
import { type RefObject, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import type { Extent, Foot } from "./reaction-chip";

/** How many rows' feet are kept: the oldest written go first past it. */
const KEEP = 600;

const feet = new Map<string, Foot>();
const listeners = new Set<() => void>();

function same(a: Foot | undefined, b: Foot): boolean {
  if (a === undefined || a === "wide" || b === "wide") return a === b;
  return a.left === b.left && a.right === b.right && a.width === b.width;
}

/** Row `id` ends in `foot`. Told only when it changed. */
export function setFoot(id: string, foot: Foot): void {
  if (same(feet.get(id), foot)) return;
  feet.delete(id);
  feet.set(id, foot);
  if (feet.size > KEEP) {
    for (const oldest of feet.keys()) {
      feet.delete(oldest);
      break;
    }
  }
  for (const listener of [...listeners]) listener();
}

export function footOf(id: string | null): Foot | undefined {
  return id === null ? undefined : feet.get(id);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const nobody = (): (() => void) => () => undefined;

/** What ends row `id`, or undefined while it isn't known (no such row, or it was never laid out here). Null asks nothing, so it is told nothing. */
export function useFoot(id: string | null): Foot | undefined {
  return useSyncExternalStore(
    id === null ? nobody : subscribe,
    () => footOf(id),
    () => undefined,
  );
}

/** Dev and tests: forget every row. */
export function clearFeet(): void {
  feet.clear();
}

/** A view's layout box as the platform reports it, without any transform on the way: the web's DOM, and React Native's own nodes. */
type Box = { offsetLeft?: number; offsetTop?: number; offsetWidth?: number; offsetHeight?: number };

/**
 * `bubble` across `row`, its parent, read from the committed layout (so before the row first paints); null where the platform can't say.
 */
export function extentIn(row: unknown, bubble: unknown): Extent | null {
  const r = row as Box | null;
  const b = bubble as Box | null;
  if (typeof r?.offsetWidth !== "number" || typeof b?.offsetLeft !== "number" || typeof b.offsetWidth !== "number") return null;
  if (!(r.offsetWidth > 0) || !(b.offsetWidth > 0)) return null;
  return { left: b.offsetLeft, right: b.offsetLeft + b.offsetWidth, width: r.offsetWidth };
}

/** Whether `child` is the last thing in `parent`, its parent: nothing is laid out under it. */
export function endsIn(parent: unknown, child: unknown): boolean {
  const p = parent as Box | null;
  const c = child as Box | null;
  if (typeof p?.offsetHeight !== "number" || typeof c?.offsetTop !== "number" || typeof c.offsetHeight !== "number") return false;
  return p.offsetHeight - (c.offsetTop + c.offsetHeight) <= 1;
}

/**
 * `bubble` across `row`, its parent, for the row's own chip: undefined until the row's first layout is committed (read then, before it
 * paints), null where it can't be measured. `measure` reads it again: call it when the bubble's layout changes. `onMeasured` hears each
 * reading at once, in the same commit: a row tells its foot there, so the row under it settles before either paints.
 *
 * The reading is the row's state only while `track` (the row has a reaction, whose chip needs it): any other row keeps it in `seen` and tells its
 * foot, and no row draws again for a number it does not show. A row that comes to need it reads it then, in the commit that brings the reaction.
 */
export function useExtent(
  row: RefObject<unknown>,
  bubble: RefObject<unknown>,
  onMeasured: (extent: Extent | null) => void,
  track = true,
): [Extent | null | undefined, () => void, RefObject<Extent | null | undefined>] {
  const [extent, setExtent] = useState<Extent | null | undefined>(undefined);
  const seen = useRef<Extent | null | undefined>(undefined);
  const measure = () => {
    const next = extentIn(row.current, bubble.current);
    seen.current = next;
    onMeasured(next);
    if (track) setExtent((was) => (was === next || (was && next && same(was, next)) ? was : next));
  };
  // once, as the row mounts (before it paints); later layouts call `measure`
  useLayoutEffect(measure, []);
  // a row whose reaction has just come: its chip reads the extent in this commit
  const wasTracking = useRef(track);
  useLayoutEffect(() => {
    if (track && !wasTracking.current) measure();
    wasTracking.current = track;
  }, [track]);
  return [extent, measure, seen];
}
