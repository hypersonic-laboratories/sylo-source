/**
 * The to-dos joined to whichever source the Tasks list has: the runs and routines of a signed-in build, or the sample build's samples. The
 * to-dos are added as things (./todo-model.ts), the To Do section is given their order, and a tick by hand offers Undo through the source's own
 * toast. A build with no list (a signed-in one, until your Sylo sends it) is returned as it came. Pure.
 */
import { t } from "@lingui/core/macro";
import type { ThingsSource, TodoActs } from "./shape";
import { type TodoRelease, todoThings } from "./todo-model";
import type { TodoList } from "./todos";

/** What undoing the last tick needs. */
export type Undoable = { todoId: string } | null;

export type TodoDoes = TodoActs & { undo: () => void; dismiss: () => void };

export function withTodos(base: ThingsSource, list: TodoList | null, undoable: Undoable, release: TodoRelease, does: TodoDoes): ThingsSource {
  if (list === null) return base;
  const todos = todoThings(list, release);
  const mine = undoable ? todos.find((todo) => todo.id === undoable.todoId) : undefined;
  const title = mine?.title ?? "";
  return {
    ...base,
    things: [...base.things, ...todos],
    order: list.order,
    todo: { tick: does.tick, press: does.press, move: does.move, rename: does.rename, canRename: does.canRename },
    // a to-do's page has the button and subtasks of its own (ThingPage); the source's acts are a run's and a sample's
    acts: (thing) => (thing.todo ? [] : base.acts(thing)),
    openChat: (thing) => (thing.todo ? null : base.openChat(thing)),
    answer: (thing) => (thing.todo ? null : base.answer(thing)),
    said: (thing) => (thing.todo ? null : base.said(thing)),
    undo: mine ? { thingId: mine.id, message: t`Marked done: ${title}`, run: does.undo, dismiss: does.dismiss } : base.undo,
  };
}
