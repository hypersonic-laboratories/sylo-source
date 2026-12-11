// The cover over a list that is not yet painted, as one pure step (the hook that runs it, with its timers, is ./emptyLeaving.tsx).

/** What the cover is doing: `holding` (on top, still), `fading` (its exit, 150 ms) or `none` (gone). */
export type Leaving = "none" | "holding" | "fading";

/**
 * The cover's state between renders: whether the list had rows, what it is doing, whether an empty state stood where the rows now are (`emptyOn`, as of this step),
 * and whether the hold is over such an empty state (`washed`: its wash under the composer holds with it).
 */
export type LeavingState = {
  readonly had: boolean;
  readonly phase: Leaving;
  readonly emptyOn: boolean;
  readonly washed: boolean;
};

/** The state of a list's first render: nothing is held for a list that opens with rows. */
export function leavingStart(hasItems: boolean, emptyDefined: boolean): LeavingState {
  return { had: hasItems, phase: "none", emptyOn: !hasItems && emptyDefined, washed: true };
}

/**
 * One step of the cover, pure so a test can walk it. `hasItems` going 0 to some starts a hold, which ends (fades out) once the list is shown. A list that MOUNTS
 * with its rows holds nothing. Rows going to none drops the hold.
 */
export function leavingStep(prev: LeavingState, hasItems: boolean, listShown: boolean, emptyDefined: boolean): LeavingState {
  let { had, phase, washed } = prev;
  if (had !== hasItems) {
    had = hasItems;
    phase = hasItems ? "holding" : "none";
    washed = hasItems;
  }
  let next: LeavingState = { ...prev, had, phase, washed };
  if (next.phase === "holding" && listShown) next = { ...next, phase: "fading" };
  const emptyOn = !hasItems && emptyDefined;
  next = { ...next, emptyOn };
  return next.phase === prev.phase && next.had === prev.had && next.emptyOn === prev.emptyOn && next.washed === prev.washed ? prev : next;
}
