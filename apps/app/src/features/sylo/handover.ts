/**
 * Customize swaps one creature for another. The new one is mounted under the old, and the old stays until the new one's picture is on screen, so the
 * pod never shows a bare disc between them. Newest first: the array is the stacking order, bottom to top.
 */
export type Held<L> = { id: number; look: L; leaving: boolean };

/** A creature arrives: it goes under all the ones held. */
export function arrive<L>(held: readonly Held<L>[], id: number, look: L): Held<L>[] {
  return [{ id, look, leaving: false }, ...held];
}

/** Creature `id` is on screen: the ones above it (older, or skipped by a quicker switch) start to go. Unchanged when none is above or `id` is gone. */
export function settled<L>(held: Held<L>[], id: number): Held<L>[] {
  const at = held.findIndex((h) => h.id === id);
  if (at < 0 || held.slice(at + 1).every((h) => h.leaving)) return held;
  return held.map((h, i) => (i > at ? { ...h, leaving: true } : h));
}

/** The ones that were leaving are gone. Unchanged when none was. */
export function swept<L>(held: Held<L>[]): Held<L>[] {
  return held.some((h) => h.leaving) ? held.filter((h) => !h.leaving) : held;
}
