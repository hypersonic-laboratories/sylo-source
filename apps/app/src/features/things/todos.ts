/**
 * The person's to-dos: the list your Sylo keeps (client protocol, to-dos) and what a tick does to it. Pure. The shapes are the protocol's
 * `TodoItem` and `todos` frame; the rules for a tick and for a parent that is done when its children are are the ones your Sylo applies, so a
 * tick shows at once and the server's frame, when it comes, says the same.
 *
 * Nothing is ever seeded as done: a starter is done only because its fact is true (./todo-mock.ts stands the facts in for the sample build).
 */
import { deriveParents, setTodoState } from "@sylo/protocol/client/todos";
import type { WorkSource } from "@sylo/protocol/client/work-source";

import type { Thing, ThingState } from "./types";

export type TodoBy = "hand" | "chat" | "fact" | "already" | "derived";

export type TodoItem = {
  id: string;
  starter?: string;
  title?: string;
  /** The person's own name for it, in place of its title or the starter's words. */
  name?: string;
  parent?: string;
  addedAt: number;
  state: "todo" | "done";
  doneAt?: number;
  by?: TodoBy;
  /** Where the item came from (client protocol, rule 1030); none on a starter. */
  source?: WorkSource;
  /** The record of the contact's card it was made from (client protocol, rule 1173): its title is then the fixed words. */
  request?: string;
};

/** The `todos` frame: the items in the order they were added, the To Do section's order, and the starters this Sylo offers. */
export type TodoList = {
  items: readonly TodoItem[];
  /** "t:<todo id>" or "r:<routine id>", top level only. */
  order: readonly string[];
  offered: readonly string[];
};

export { deriveParents } from "@sylo/protocol/client/todos";

/**
 * A set, never a toggle: the item done or not, by the rules your Sylo applies (client protocol, rule 352; `@sylo/protocol`'s `setTodoState` and
 * `deriveParents`, the same code), so the tick shows at once and the server's frame says the same. Ticking a parent ticks the subtasks still to
 * do; ticking a subtask back reopens its parent; ticking the last open subtask closes it. `changed` is false when the item was already so.
 */
export function setTodo(list: TodoList, id: string, done: boolean, by: "hand" | "chat" | "fact", at: number): { list: TodoList; changed: boolean } | undefined {
  const set = setTodoState(list.items, id, done, by, at, list.offered);
  if (set === undefined) return undefined;
  if (!set.changed) return { list, changed: false };
  return { list: { ...list, items: deriveParents(set.items, list.offered, at) }, changed: true };
}

/**
 * The to-do `id` with the person's own name (`undefined`: none, back to what it was added as), as your Sylo keeps it (rule 612): the name is trimmed,
 * and one that holds nothing takes it back. Undefined where the list has no such to-do; `changed` is false when it already reads so.
 */
export function renameTodo(list: TodoList, id: string, name: string | undefined): { list: TodoList; changed: boolean } | undefined {
  const item = list.items.find((each) => each.id === id);
  if (!item) return undefined;
  const next = name?.trim() ? name.trim() : undefined;
  if (item.name === next) return { list, changed: false };
  const { name: _was, ...rest } = item;
  const renamed: TodoItem = next === undefined ? rest : { ...rest, name: next };
  return { list: { ...list, items: list.items.map((each) => (each.id === id ? renamed : each)) }, changed: true };
}

/** The to-dos that were not done a moment ago and are now. The first sight of a list is never a tick. */
export function justDone(before: ReadonlyMap<string, ThingState>, things: readonly Thing[]): string[] {
  const out: string[] = [];
  for (const t of things) if (t.todo && t.state === "done" && before.has(t.id) && before.get(t.id) !== "done") out.push(t.id);
  return out;
}
