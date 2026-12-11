// The to-dos joined to a source (./todo-join.ts): a build with no list is returned as it came; with one, a to-do has no run's acts and a hand tick offers Undo.
import { describe, expect, test, vi } from "vitest";

import type { ThingAct, ThingsSource } from "./shape";
import { withTodos } from "./todo-join";
import { FRESH_FACTS, seedTodos } from "./todo-mock";
import type { Thing } from "./types";

const act: ThingAct = { id: "chat", label: "Open in Chat", hint: "", run: () => {} };
const base = (things: Thing[]): ThingsSource => ({
  things,
  loading: false,
  unavailable: null,
  words: { on: "On it", doneNote: null, emptyTitle: "", emptyLede: "", activityNote: null, footnote: () => null, pageNote: null },
  answer: () => act,
  openChat: () => act,
  acts: () => [act],
  said: () => "said",
  undo: null,
});
const does = { tick: vi.fn(), press: vi.fn(), move: vi.fn(), rename: vi.fn(), canRename: () => true, undo: vi.fn(), dismiss: vi.fn() };
const release = { wallet: false };

describe("withTodos", () => {
  test("a build with no list is returned as it came", () => {
    const source = base([]);
    expect(withTodos(source, null, null, release, does)).toBe(source);
  });

  test("the list's things come after the runs, with its order; a to-do has none of a run's acts, a run keeps its own", () => {
    const run: Thing = { id: "run-1", title: "A run", state: "on" };
    const list = seedTodos(FRESH_FACTS, 1, false);
    const joined = withTodos(base([run]), list, null, release, does);
    expect(joined.things[0]).toBe(run);
    expect(joined.things.length).toBeGreaterThan(1);
    expect(joined.order).toEqual(list.order);
    const todo = joined.things.find((thing) => thing.todo) as Thing;
    expect(joined.acts(todo)).toEqual([]);
    expect(joined.openChat(todo)).toBeNull();
    expect(joined.said(todo)).toBeNull();
    expect(joined.acts(run)).toEqual([act]);
    expect(joined.todo).not.toBeNull();
  });

  test("a hand tick offers Undo in the to-do's words", () => {
    const list = seedTodos(FRESH_FACTS, 1, false);
    const target = list.items.find((item) => item.starter === "import");
    const joined = withTodos(base([]), list, { todoId: target?.id ?? "" }, release, does);
    expect(joined.undo).toMatchObject({ thingId: target?.id, message: "Marked done: Bring over your memory" });
  });
});
