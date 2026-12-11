// To-dos: the things the person can tick off in their Tasks (the to-dos section of the client protocol). A to-do is a record of the person's,
// not a run: one list per person, kept sealed by the server, seeded with the starters of the catalog (client/starters.ts) and changed by what
// the server sees the person do and by the person's own ticks. This file is what the frames, the server and the clients share: the limits,
// the spellings, and the pure rules for a tick and for a parent that is done when its children are, so no two sides read a list differently.
//
// An item's id and the starter ids in it are content: they say what the person did. They go nowhere but the person's own sealed list and
// their own connections, never into a log line, an error report, diagnostics or analytics.
import type { TodoItem } from "./frames.ts";
import { starterFor } from "./starters.ts";

/** A to-do's id: `t-` and ten random base32 characters, opaque, and the only thing that may be named in a deep link. */
export const TODO_ID = /^t-[a-z2-7]{10}$/;
/**
 * A key of the To Do section's order (rule 351): `t:` and a to-do's id, or `r:` and a routine's id, which lives in the same section and is
 * the routines' own.
 */
export const TODO_ORDER_KEY = /^(?:t:t-[a-z2-7]{10}|r:[A-Za-z0-9_-]{1,64})$/;
/** The most items a list holds (rule 347). */
export const MAX_TODO_ITEMS = 200;
/** How many days an item the person had their Sylo take off the list can be put back (`sylo todo undo`); after that it is erased from the sealed list. */
export const TODO_UNDO_DAYS = 30;
/** The most keys a list's order holds (rule 351): room for every to-do and a good many routines. */
export const MAX_TODO_ORDER = 400;
/** The longest title of a to-do the person writes, in characters. */
export const MAX_TODO_TITLE = 120;
/** The most starter ids a `todos` frame offers (rule 350): room for a catalog several times today's. */
export const MAX_STARTERS_OFFERED = 64;

/** How an item's state came to be done (rule 348): the person's hand, a message they sent, a fact the server saw, true already when seeded, or its children. */
export const todoBys = ["hand", "chat", "fact", "already", "derived"] as const;
/** What a `todo_op` of `set` says moved it: the person's hand, or the message a button sent (rule 352). */
export const todoVias = ["hand", "chat"] as const;
/** The ops of a `todo_op` (rules 351, 352 and 612): `rename` since `TODO_NAME_MINOR`, `remove` with the capability `task_card_ops`. */
export const todoOps = ["set", "order", "rename", "remove"] as const;
export const todoStates = ["todo", "done"] as const;
/** What a `todo_op` came to (rule 353): carried out, or not. */
export const todoOutcomes = ["done", "refused"] as const;
/** Why a `todo_op` wasn't carried out, in the order the server checks (rule 353). A later minor may add to them. */
export const todoCodes = ["no_keys", "busy", "unknown", "unavailable", "refused"] as const;

/** The key of the order for an item (rule 351). */
export function todoOrderKey(item: { readonly id: string }): string {
  return `t:${item.id}`;
}

/**
 * Why `items` can't be a list, if they can't (rule 347): an id twice, a parent that names no item or an item that is itself a child (one
 * level only), or an item sitting under itself.
 */
export function todoItemsProblem(items: readonly { readonly id: string; readonly parent?: string }[]): string | undefined {
  const byId = new Map<string, { readonly id: string; readonly parent?: string }>();
  for (const item of items) {
    if (byId.has(item.id)) {
      return "no id twice";
    }
    byId.set(item.id, item);
  }
  for (const item of items) {
    if (item.parent === undefined) {
      continue;
    }
    const parent = byId.get(item.parent);
    if (parent === undefined || parent.parent !== undefined || item.parent === item.id) {
      return "a parent is an item with no parent of its own";
    }
  }
  return undefined;
}

/**
 * A name the person typed for a to-do (rule 611), as the wire takes it: trimmed. `""` when nothing is left, which takes the name back (rule 614);
 * undefined when it is longer than `MAX_TODO_TITLE` characters or holds a control character, a bidi override, a lone surrogate or nothing to see, which no name may.
 */
export function cleanTodoName(text: string): string | undefined {
  const name = text.trim();
  if (name.length > MAX_TODO_TITLE || /\p{Cc}/u.test(name) || /[\u202A-\u202E\u2066-\u2069]/u.test(name) || !name.isWellFormed()) {
    return undefined;
  }
  // Something to see in it: a name of only invisible characters would show nothing.
  return name === "" || /[^\p{White_Space}\p{Cf}]/u.test(name) ? name : undefined;
}

/**
 * `items` with the person's name for the item of id `id` set to `name`, or taken back when `name` is undefined (rule 612); undefined when the
 * list holds no such item. A name the item already has, or none where it has none, is no change (rule 614): the same array and `changed: false`.
 * `name` is a clean name (`cleanTodoName`); an empty one counts as none, as the server reads it. Nothing else of the item moves.
 */
export function setTodoName(
  items: readonly TodoItem[],
  id: string,
  name: string | undefined,
): { readonly items: readonly TodoItem[]; readonly changed: boolean } | undefined {
  const target = items.find((item) => item.id === id);
  if (target === undefined) {
    return undefined;
  }
  const next = name === undefined || name === "" ? undefined : name;
  if (target.name === next) {
    return { items, changed: false };
  }
  const set = (item: TodoItem): TodoItem => {
    if (item.id !== id) {
      return item;
    }
    const { name: _name, ...rest } = item;
    return next === undefined ? rest : { ...rest, name: next };
  };
  return { items: items.map(set), changed: true };
}

/**
 * `items` with the item of id `id` done or not, as `by` says moved it (rule 352); undefined when the list holds no such item. A parent and its
 * children move together, so a parent never sits done beside a subtask that holds it back still to do, nor in To Do with every subtask done: ticking a parent
 * ticks the children still to do with it, `by` the same way; ticking a parent back reopens its done children; ticking a child back reopens its
 * parent, however the parent came to be done, when that child holds it back: `offered` is the starter ids the server offers, and a child shown
 * before its feature is there holds back nothing until its starter is offered (`deriveParents`). Left out, every child holds its parent back.
 */
export function setTodoState(
  items: readonly TodoItem[],
  id: string,
  done: boolean,
  by: "hand" | "chat" | "fact" | "already",
  at: number,
  offered?: readonly string[],
): { readonly items: readonly TodoItem[]; readonly changed: boolean } | undefined {
  const target = items.find((item) => item.id === id);
  if (target === undefined) {
    return undefined;
  }
  // A set, never a toggle: an item already in the state asked for stays exactly as it was, its first time and way kept.
  if ((target.state === "done") === done) {
    return { items, changed: false };
  }
  const holds = offered === undefined || holdsBack(target, offered);
  const reopened = done || !holds ? undefined : items.find((item) => item.id === target.parent && item.state === "done");
  const set = (item: TodoItem): TodoItem => {
    if (item.id === id) {
      return withState(item, done, by, at);
    }
    if (item.parent === id && (item.state === "done") !== done) {
      return withState(item, done, by, at);
    }
    return item.id === reopened?.id ? withState(item, false, "derived", at) : item;
  };
  return { items: items.map(set), changed: true };
}

/**
 * `items` with each parent done whose children that hold it back are all done (rule 352), `by: "derived"` at `at`; the same array when none
 * is. `offered` is the starter ids the server offers: a child shown before its feature is there ("soon") holds its parent back only once its
 * starter is offered. A parent done already stays as it is, by hand or derived: nothing here reopens one, a child ticked back does (`setTodoState`).
 */
export function deriveParents(items: readonly TodoItem[], offered: readonly string[], at: number): readonly TodoItem[] {
  const closing = new Set<string>();
  for (const parent of items) {
    if (parent.state === "done" || parent.parent !== undefined) {
      continue;
    }
    const holding = items.filter((item) => item.parent === parent.id && holdsBack(item, offered));
    if (holding.length > 0 && holding.every((child) => child.state === "done")) {
      closing.add(parent.id);
    }
  }
  return closing.size === 0 ? items : items.map((item) => (closing.has(item.id) ? withState(item, true, "derived", at) : item));
}

function holdsBack(child: TodoItem, offered: readonly string[]): boolean {
  const starter = child.starter === undefined ? undefined : starterFor(child.starter);
  return starter?.soon !== true || offered.includes(starter.id);
}

function withState(item: TodoItem, done: boolean, by: (typeof todoBys)[number], at: number): TodoItem {
  const { doneAt: _doneAt, by: _by, ...rest } = item;
  return done ? { ...rest, state: "done", doneAt: at, by } : { ...rest, state: "todo" };
}
