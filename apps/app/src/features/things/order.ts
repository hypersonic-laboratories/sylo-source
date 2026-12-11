/**
 * The To Do section's order: one list of keys across the to-dos (`t:<todo id>`), kept by
 * your Sylo so every device shows the same. Pure, so a merge and a move are tested without a screen.
 *
 * A thing with no key in the order (a starter just added) goes on top; a key that names nothing is dropped the next time
 * the order is written. Children keep their catalog order under their parent and are never keys.
 */
import { placeByKeys } from "@sylo/protocol/client/to-do";

import type { Thing } from "./types";

/** The key a thing has in the order; null for one that is not reordered (a run, a sample watch). */
export function orderKeyOf(thing: Thing): string | null {
  // the starters stand in their own order (./todo-model.ts); only a task the person wrote is moved
  if (thing.todo && thing.todo.starter === undefined) return `t:${thing.id}`;
  return null;
}

/** `keys` in the order `order` puts them: the keys it lacks first, in the order given, then the rest as ordered; keys it names that are not in `keys` leave. */
export { mergeOrder } from "@sylo/protocol/client/to-do";

/** `things` in the order `order` gives their keys, those it cannot place (no key) after them in the order given: the protocol's rule, which the rows of `toDoOf` follow too. */
export function placeByOrder(things: readonly Thing[], order: readonly string[]): Thing[] {
  return placeByKeys(things, order, orderKeyOf);
}

/** `keys` with the one at `from` moved to `to` (both clamped); the same array when nothing moves. */
export function moveKey(keys: readonly string[], from: number, to: number): readonly string[] {
  const last = keys.length - 1;
  const a = Math.min(Math.max(from, 0), last);
  const b = Math.min(Math.max(to, 0), last);
  if (a === b || keys.length === 0) return keys;
  const next = [...keys];
  const [moved] = next.splice(a, 1);
  next.splice(b, 0, moved);
  return next;
}

/**
 * Where a row lands when it is dragged `dy` down (up when negative): the place its middle is over. It lands where it is seen to sit, so the
 * row's middle crossing the line between two places is the whole move (a row has to travel its height only to sit in the next place, not to
 * pass the middle of the row there, which landed every drop one place short). Worklet-safe.
 */
export function dropIndex(heights: readonly number[], from: number, dy: number): number {
  "worklet";
  let top = 0;
  let mine = 0;
  for (let i = 0; i < heights.length; i++) {
    if (i === from) mine = top + heights[i] / 2;
    top += heights[i];
  }
  const at = mine + dy;
  let edge = 0;
  for (let i = 0; i < heights.length; i++) {
    edge += heights[i];
    if (at < edge) return i;
  }
  return Math.max(heights.length - 1, 0);
}

/** How far row `i` moves aside (points, down is positive) while row `from` is held over the place `to`. Worklet-safe. */
export function shiftOf(heights: readonly number[], from: number, to: number, i: number): number {
  "worklet";
  if (i === from) return 0;
  if (from < to && i > from && i <= to) return -heights[from];
  if (to < from && i >= to && i < from) return heights[from];
  return 0;
}

/** How far the held row `from` travels to sit in the place `to`: the rows it passes, in points. Worklet-safe. */
export function travelTo(heights: readonly number[], from: number, to: number): number {
  "worklet";
  let sum = 0;
  if (to > from) for (let i = from + 1; i <= to; i++) sum += heights[i];
  else for (let i = to; i < from; i++) sum -= heights[i];
  return sum;
}

/**
 * `known` with row `index` at height `h`, or null when it is already so. Rows report their height as they are laid out, and a section whose rows
 * mount together (the sidebar again after Settings) reports all of them in one tick: each report must build on the last, not on the copy the
 * shared value last showed this thread, or the later report writes back the earlier rows as 0 and the drop lands a slot or three away.
 */
export function withHeight(known: readonly number[], index: number, h: number): number[] | null {
  if (known[index] === h) return null;
  const next = Array.from({ length: Math.max(known.length, index + 1) }, (_, i) => (i === index ? h : (known[i] ?? 0)));
  return next;
}
