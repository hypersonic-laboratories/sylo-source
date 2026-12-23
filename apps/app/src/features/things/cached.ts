/**
 * What the Tasks tab keeps for its next launch (core/cache): the to-do list, whole (./todos.ts `TodoList`), in one sealed slot:
 *
 *   todos   the to-do list your Sylo keeps: a dozen small records, about 2 KB
 *
 * A launch draws it at once, before the connection opens; the list your Sylo sends then replaces it. The runs are not kept here: the run book is
 * kept and restored with the chat (./kept-runs.ts), and the Tasks list reads the same book (./live.ts).
 *
 * The slot's name says what it holds and nothing of it; the words (titles, names) are inside the sealed value. The to-dos are kept only in a
 * signed-in build (the sample build holds a list of its own and never reads or writes the cache). "No list yet" (signing in, a session ending)
 * never replaces a kept list.
 */
import { keepInCache } from "../../core/cache/cache.ts";

import type { TodoList } from "./todos";

export const TODOS_SLOT = "todos";
export const KEPT_VERSION = 1;

export interface KeptTodos {
  readonly v: typeof KEPT_VERSION;
  readonly list: TodoList;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);
const isString = (value: unknown): value is string => typeof value === "string";
const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isOptional = (value: unknown, is: (v: unknown) => boolean): boolean => value === undefined || is(value);
const isStringList = (value: unknown): value is string[] => Array.isArray(value) && value.every(isString);

function isTodoItem(value: unknown): boolean {
  return (
    isRecord(value) &&
    isString(value.id) &&
    isNumber(value.addedAt) &&
    (value.state === "todo" || value.state === "done") &&
    isOptional(value.starter, isString) &&
    isOptional(value.title, isString) &&
    isOptional(value.name, isString) &&
    isOptional(value.request, isString) &&
    isOptional(value.parent, isString) &&
    isOptional(value.doneAt, isNumber) &&
    isOptional(value.by, (by) => by === "hand" || by === "chat" || by === "fact" || by === "already" || by === "derived")
  );
}

/** Whether a value read back is a kept to-do list of this version, of the shape the list's screens read. */
export function isKeptTodos(value: unknown): value is KeptTodos {
  if (!isRecord(value) || value.v !== KEPT_VERSION || !isRecord(value.list)) return false;
  const { items, order, offered } = value.list;
  return Array.isArray(items) && items.every(isTodoItem) && isStringList(order) && isStringList(offered);
}

/** What the to-do store is, as far as keeping its list goes. */
export interface TodoStoreLike {
  getState(): { readonly list: TodoList | null };
  subscribe(listener: (state: { readonly list: TodoList | null }, previous: { readonly list: TodoList | null }) => void): () => void;
}

const NO_LIST: KeptTodos = { v: KEPT_VERSION, list: { items: [], order: [], offered: [] } };
const wrapped = new WeakMap<TodoList, KeptTodos>();

/**
 * Keeps the to-do list in its slot: restored when the cache opens, unless your Sylo's list is here already (`restore` puts it in the store and
 * in the live list as what is shown until the real one lands); written a moment after each change. The sample build never calls this.
 */
export function keepTodos(store: TodoStoreLike, restore: (list: TodoList) => void): () => void {
  return keepInCache(store, TODOS_SLOT, {
    pick: (state): KeptTodos => {
      if (state.list === null) return NO_LIST;
      let kept = wrapped.get(state.list);
      if (kept === undefined) {
        kept = { v: KEPT_VERSION, list: state.list };
        wrapped.set(state.list, kept);
      }
      return kept;
    },
    isValue: isKeptTodos,
    restore: (kept) => restore(kept.list),
    hasLive: (state) => state.list !== null,
    // no list yet (signing in, a session ending) never replaces a kept one
    worth: (value) => value !== NO_LIST,
  });
}
