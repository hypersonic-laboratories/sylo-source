// What each row of the chat reads of the rows around it: whether it ends its speaker's run (its tail corner), whether it is the end of the
// chat, and the row right over it that a reaction's chip may be drawn up over; with the counts the chat screen keeps. A row asked these by
// searching the whole list, every row on every change, so a streamed word at 10,000 messages cost each row on screen four passes over all
// of them. A row's facts are worked out from its place and its two neighbours the first time it asks of a list, and kept with the list (a
// list never changes once written: a change is a new list). Its place is looked for among the last rows first, where the rows on screen
// are while a reply is written; only a row further up has the whole list read, once, into where each row is. Ids are unique in a list
// (it keys its rows by them).
import { endsRunAt, rowOverAt } from "./stamps";
import type { ChatItem } from "./store";

/** What row `id` reads of its neighbours; `item` is the row itself. */
export type RowFacts = {
  readonly item: ChatItem | undefined;
  /** It ends its speaker's run (./stamps `endsRun`). */
  readonly tail: boolean;
  /** It is the last row of the chat. */
  readonly isLast: boolean;
  /** The row right over it with nothing between (./stamps `rowOver`), or null. */
  readonly over: string | null;
};

/** The rows the chat screen counts: yours, your Sylo's turns, and its turns that answer a card. */
export type ChatTotals = { readonly users: number; readonly turns: number; readonly answers: number };

/** What was worked out of a list so far: each row's facts asked for, where every row is (once a row far up asked), the counts. */
type ListIndex = {
  at: ReadonlyMap<string, number> | undefined;
  readonly facts: Map<string, RowFacts>;
  totals: ChatTotals | undefined;
};

/** How many of the last rows are looked through for a row before the whole list is read into a map. */
const NEAR_END = 64;

const NOT_THERE: RowFacts = { item: undefined, tail: true, isLast: false, over: null };
const indexes = new WeakMap<readonly ChatItem[], ListIndex>();

function indexOf(items: readonly ChatItem[]): ListIndex {
  let index = indexes.get(items);
  if (index === undefined) {
    index = { at: undefined, facts: new Map(), totals: undefined };
    indexes.set(items, index);
  }
  return index;
}

/** Where row `id` is in `items`, or undefined: among the last rows first, then from where every row is, read once for the list. */
function placeOf(items: readonly ChatItem[], index: ListIndex, id: string): number | undefined {
  const from = Math.max(0, items.length - NEAR_END);
  for (let i = items.length - 1; i >= from; i -= 1) if ((items[i] as ChatItem).id === id) return i;
  if (from === 0) return undefined;
  if (index.at === undefined) {
    const at = new Map<string, number>();
    for (const [i, item] of items.entries()) at.set(item.id, i);
    index.at = at;
  }
  return index.at.get(id);
}

/** What row `id` reads of its neighbours in `items`: worked out the first time it is asked of this list, from its place and the two beside it. */
export function rowFacts(items: readonly ChatItem[], id: string): RowFacts {
  const index = indexOf(items);
  const known = index.facts.get(id);
  if (known !== undefined) return known;
  const i = placeOf(items, index, id);
  if (i === undefined) return NOT_THERE;
  const facts: RowFacts = { item: items[i], tail: endsRunAt(items, i), isLast: items.at(-1)?.id === id, over: rowOverAt(items, i) };
  index.facts.set(id, facts);
  return facts;
}

/** The rows the chat screen counts in `items`: counted once for the list. */
export function chatTotals(items: readonly ChatItem[]): ChatTotals {
  const index = indexOf(items);
  if (index.totals !== undefined) return index.totals;
  let users = 0;
  let turns = 0;
  let answers = 0;
  for (const item of items) {
    if (item.kind === "user") users += 1;
    else {
      turns += 1;
      if (item.trigger === "answer") answers += 1;
    }
  }
  index.totals = { users, turns, answers };
  return index.totals;
}
