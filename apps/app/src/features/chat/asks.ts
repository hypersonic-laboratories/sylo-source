// The chat's open asks (approvals, questions, anything that waits on the person) counted once whenever its items change, and kept in the
// store beside them: the Chat tab's badge reads the count, where it counted every row on every streamed word. Each row's count is kept with
// the row (a row is never changed in place: a change is a new row), so a new list counts only the rows that are new.
import type { StateCreator } from "zustand";

type WithAsks<I> = { readonly items: readonly I[]; readonly asks: number };

/**
 * Makes a store keep `asks` equal to the sum of `count` over its items, through its own writes and `setState` from outside alike. `count`
 * is asked once for each row object.
 */
export function keepsAsks<S extends WithAsks<I>, I extends object>(count: (item: I) => number, config: StateCreator<S, [], []>): StateCreator<S, [], []> {
  const counted = new WeakMap<I, number>();
  const total = (items: readonly I[]): number => {
    let sum = 0;
    for (const item of items) {
      let n = counted.get(item);
      if (n === undefined) {
        n = count(item);
        counted.set(item, n);
      }
      sum += n;
    }
    return sum;
  };
  return (set, get, api) => {
    type Next = S | Partial<S>;
    const withAsks = (state: S, next: Next): Next =>
      next.items !== undefined && next.items !== state.items ? ({ ...next, asks: total(next.items) } as Next) : next;
    const keeping = ((partial: Next | ((state: S) => Next), replace?: boolean) =>
      set((state) => withAsks(state, typeof partial === "function" ? partial(state) : partial) as S, replace as false)) as typeof set;
    api.setState = keeping;
    return config(keeping, get, api);
  };
}

/** How long after a card that waits on the person arrives the list still follows the end, so the card is brought into view and not left under the fold. */
export const ASK_FOLLOW_MS = 2000;

/** Whether a card that waits on the person has arrived: the count of open asks went up. A card answered, or the chat opening on cards it already holds, is no arrival. */
export function askArrived(was: number | undefined, now: number): boolean {
  return was !== undefined && now > was;
}
