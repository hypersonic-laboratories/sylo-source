/**
 * When a list is asked to measure its rows again. Pure, so each case is tested apart (./relayout.test.ts); `usePlaceKeeper` is the hook that applies it.
 *
 * The layout epoch (../layout-epoch.ts: a count of the changes of the window's width and the system text size) goes up, and every row of every list has
 * another height. A list on screen is told once per count. A list that is not (a tab behind this one, a screen pushed over it) is told when it is next in
 * front, once, however many times the count went up while it was hidden: what it holds is wrong, and it has no one looking at it.
 *
 * It compares counts and not widths or text sizes on purpose: 1.0 -> 2.0 -> 1.0 ends at the layout it started at, and every row still changed twice.
 */
export type Relayout = {
  /** The epoch the list was last told about (or mounted at). */
  readonly seen: number;
  /** The list is to measure its rows again now. */
  readonly clear: boolean;
};

/** The state after the list is drawn at `epoch`, `focused` or not: it clears when the epoch is not the one it knows and someone can see it. */
export function relayoutAt(seen: number, epoch: number, focused: boolean): Relayout {
  if (!focused || epoch === seen) return { seen, clear: false };
  return { seen: epoch, clear: true };
}
