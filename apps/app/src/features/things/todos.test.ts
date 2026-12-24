// The to-do list's rules (./todos.ts, ./todo-mock.ts, ./todo-model.ts, ./order.ts): what a tick does, what the sample facts make done, which
// starters a release draws, and the order of the To Do section.

import { STARTER_TITLES } from "@sylo/protocol/client/starters";
import { describe, expect, test } from "vitest";
import { mergeOrder, moveKey, placeByOrder } from "./order";
import { STARTERS } from "./starter-catalog";
import { starterWords } from "./starter-words";
import { FRESH_FACTS, seedTodos } from "./todo-mock";
import { drawn, todoThings } from "./todo-model";
import { deriveParents, renameTodo, setTodo, type TodoList } from "./todos";
import type { Thing } from "./types";

const NOW = 1_000_000;
const seed = (facts = FRESH_FACTS, wallet = false, all = false) => seedTodos(facts, NOW, wallet, all);
const idOf = (list: TodoList, starter: string) => list.items.find((item) => item.starter === starter)?.id ?? "";
const stateOf = (list: TodoList, starter: string) => list.items.find((item) => item.starter === starter)?.state;

describe("a to-do made from a contact's card", () => {
  test("keeps the record it stands for through a tick, a tick back, a rename and the name taken back", () => {
    const card = "A".repeat(22);
    const made: TodoList = { items: [{ id: "t-a", title: "A contact's request", addedAt: NOW, state: "todo", request: card }], order: ["t:t-a"], offered: [] };
    const done = setTodo(made, "t-a", true, "hand", NOW + 1)?.list as TodoList;
    expect(done.items).toMatchObject([{ state: "done", request: card }]);
    const named = renameTodo(setTodo(done, "t-a", false, "hand", NOW + 2)?.list as TodoList, "t-a", "Call back")?.list as TodoList;
    expect(named.items).toMatchObject([{ state: "todo", name: "Call back", request: card }]);
    expect(renameTodo(named, "t-a", undefined)?.list).toEqual(made);
  });
});

describe("a contact's request as a thing", () => {
  test("is the fixed words with the card's id, so what they wrote is in no title, search, notice or prompt made from the list", () => {
    const card = "A".repeat(22);
    const item = { id: "t-a", title: "A contact's request", addedAt: NOW, state: "todo", request: card } as const;
    const of = (each: TodoList["items"][number]) =>
      todoThings({ items: [each], order: [`t:${each.id}`], offered: [] }, { wallet: false, all: false } as never)[0];
    expect(of(item)).toMatchObject({ title: "A contact’s request", request: card });
    expect(of({ ...item, name: "Water the plants" })).toMatchObject({ title: "Water the plants", request: card, todo: { renamed: true } });
    expect(of({ id: "t-b", title: "Milk", addedAt: NOW, state: "todo" })).not.toHaveProperty("request");
  });
});

describe("the seeded list", () => {
  test("nothing is written done unless its fact is true", () => {
    const list = seed();
    const done = list.items.filter((item) => item.state === "done").map((item) => item.starter);
    expect(done.sort()).toEqual(["hatched", "named"]);
    expect(stateOf(seed({ ...FRESH_FACTS, named: false, hatched: false }), "named")).toBe("todo");
  });

  test("each fact makes its own starter done, and the parent follows when every subtask is", () => {
    const list = seed({ ...FRESH_FACTS, mail: true, imported: true, keptWords: true });
    expect(stateOf(list, "connect-email")).toBe("done");
    expect(stateOf(list, "connect")).toBe("done");
    expect(stateOf(list, "import")).toBe("done");
    expect(stateOf(list, "kept-words")).toBe("done");
    // one subtask of Finish setting up is still to do, so the parent is
    expect(stateOf(list, "setup")).toBe("todo");
    expect(stateOf(list, "autonomy")).toBe("todo");
  });

  test("a starter whose feature is missing is not written; the calendar subtask is, and does not hold its parent back", () => {
    const list = seed();
    const starters = list.items.map((item) => item.starter);
    expect(starters).not.toContain("own-face");
    expect(starters).not.toContain("feed");
    expect(starters).not.toContain("card");
    expect(starters).toContain("connect-calendar");
    expect(list.offered).not.toContain("connect-calendar");
    expect(stateOf(seed({ ...FRESH_FACTS, mail: true }), "connect")).toBe("done");
  });

  test("the To Do order lists the top-level starters in the catalog's order, subtasks never", () => {
    const list = seed();
    expect(list.order).toEqual(["connect", "import", "setup", "brief"].map((starter) => `t:${idOf(list, starter)}`));
  });

  test("the wallet's starter is written where the build has a wallet", () => {
    expect(seed(FRESH_FACTS, true).items.map((item) => item.starter)).toContain("card");
    expect(seed(FRESH_FACTS, false, true).items.map((item) => item.starter)).toContain("own-face");
  });
});

describe("a tick", () => {
  test("is a set: ticking what is done changes nothing, and keeps its first time and way", () => {
    const list = seed();
    const named = idOf(list, "named");
    const again = setTodo(list, named, true, "hand", NOW + 5);
    expect(again?.changed).toBe(false);
    expect(again?.list.items.find((item) => item.id === named)?.by).toBe("already");
  });

  test("the last subtask done closes its parent; ticking it back reopens a parent that was closed by its children", () => {
    let list = seed();
    const [words, autonomy, finish] = [idOf(list, "kept-words"), idOf(list, "autonomy"), idOf(list, "setup")];
    list = setTodo(list, words, true, "hand", NOW + 1)?.list ?? list;
    expect(stateOf(list, "setup")).toBe("todo");
    list = setTodo(list, autonomy, true, "hand", NOW + 2)?.list ?? list;
    expect(list.items.find((item) => item.id === finish)).toMatchObject({ state: "done", by: "derived", doneAt: NOW + 2 });
    list = setTodo(list, autonomy, false, "hand", NOW + 3)?.list ?? list;
    expect(stateOf(list, "setup")).toBe("todo");
    expect(list.items.find((item) => item.id === finish)?.doneAt).toBeUndefined();
  });

  test("a parent ticked by hand is reopened when a subtask is un-ticked, so it is never done beside an open subtask", () => {
    let list = seed();
    const finish = idOf(list, "setup");
    list = setTodo(list, finish, true, "hand", NOW + 1)?.list ?? list;
    const words = idOf(list, "kept-words");
    list = setTodo(list, words, false, "hand", NOW + 3)?.list ?? list;
    expect(stateOf(list, "setup")).toBe("todo");
    expect(stateOf(list, "autonomy")).toBe("done");
    list = setTodo(list, words, true, "hand", NOW + 4)?.list ?? list;
    expect(list.items.find((item) => item.id === finish)).toMatchObject({ state: "done", by: "derived", doneAt: NOW + 4 });
  });

  test("un-ticking a done parent reopens its subtasks, so it is not left done-but-open", () => {
    const list = seed({ ...FRESH_FACTS, keptWords: true });
    const finish = idOf(list, "setup");
    const autonomy = idOf(list, "autonomy");
    const closed = setTodo(setTodo(list, autonomy, true, "hand", NOW)?.list ?? list, finish, true, "hand", NOW)?.list ?? list;
    expect(stateOf(closed, "setup")).toBe("done");
    const reopened = setTodo(closed, finish, false, "hand", NOW + 1)?.list ?? closed;
    expect(stateOf(reopened, "setup")).toBe("todo");
    expect(stateOf(reopened, "autonomy")).toBe("todo");
    expect(stateOf(reopened, "kept-words")).toBe("todo");
  });

  test("an item that is not there is refused", () => {
    expect(setTodo(seed(), "t-aaaaaaaaaa", true, "hand", NOW)).toBeUndefined();
  });

  test("deriveParents leaves a list alone when no parent closes", () => {
    const list = seed();
    expect(deriveParents(list.items, list.offered, NOW)).toBe(list.items);
  });
});

describe("what the Tasks list draws", () => {
  const starters = (list: TodoList, wallet = false) => todoThings(list, { wallet }).map((thing) => thing.todo?.starter);

  test("a fresh account's list is four tasks, flat: no parent, no subtask, no calendar, none of the onboarding's", () => {
    const things = todoThings(seed(), { wallet: false });
    expect(things.map((thing) => thing.todo?.starter)).toEqual(["connect-email", "import", "kept-words", "brief"]);
    expect(things.map((thing) => thing.title)).toEqual(["Connect your email", "Bring over your memory", "Save your Emergency Kit", "Set up morning brief"]);
    expect(things.map((thing) => thing.todo?.emoji)).toEqual(["📧", "🧠", "🛟", "☀️"]);
    expect(things.every((thing) => thing.state === "watching")).toBe(true);
    expect(things.flatMap((thing) => Object.keys(thing.todo ?? {}))).not.toContain("children");
  });

  test("an account made before the flat list keeps what it had: the subtasks are tasks of their own with their state, and the parents are not drawn", () => {
    const list = seed({ ...FRESH_FACTS, mail: true, keptWords: true });
    expect(stateOf(list, "connect")).toBe("done");
    const things = todoThings(list, { wallet: false });
    // the open first steps (To Do's rows, in their own order), then the done ones (Done's, newest first): the order `toDoOf` gives them
    expect(things.map((thing) => [thing.todo?.starter, thing.state])).toEqual([
      ["import", "watching"],
      ["brief", "watching"],
      ["connect-email", "done"],
      ["kept-words", "done"],
    ]);
    // the record is untouched: nothing was dropped, the parents and the rest are still in it
    expect(list.items.map((item) => item.starter)).toEqual(expect.arrayContaining(["connect", "setup", "autonomy", "connect-calendar", "named", "hatched"]));
  });

  test("a starter this release has no feature for, or one that is not in the four, is drawn as nothing, even if it is in the list", () => {
    const list = seed(FRESH_FACTS, true, true);
    expect(list.items.map((item) => item.starter)).toEqual(expect.arrayContaining(["card", "own-face", "feed"]));
    expect(starters(list, true)).toEqual(["connect-email", "import", "kept-words", "brief"]);
    expect(drawn({ id: "t-aaaaaaaaaa", starter: "a-newer-one", addedAt: 0, state: "todo" }, ["a-newer-one"], { wallet: true })).toBe(false);
  });

  test("the four stand in their own order, whatever order the list was written in", () => {
    const list = seed();
    const backwards = { ...list, items: [...list.items].reverse() };
    expect(starters(backwards)).toEqual(["connect-email", "import", "kept-words", "brief"]);
  });

  test('the activity ends where the task began: Added <title>, with a line of where it came from, and not "I added this for you"', () => {
    const list = seed(FRESH_FACTS, false);
    const own = { id: "t-bbbbbbbbbb", title: "Call the dentist", addedAt: 10, state: "todo" as const };
    const things = todoThings({ ...list, items: [...list.items, own], order: [...list.order, `t:${own.id}`] }, { wallet: false });
    const connect = things.find((thing) => thing.todo?.starter === "connect-email") as Thing;
    expect(connect.steps?.at(-1)).toMatchObject({ label: "Added “Connect your email”", detail: "A first step I suggested when you joined." });
    const mine = things.find((thing) => thing.id === own.id);
    expect(mine?.steps?.at(-1)?.label).toBe("Added “Call the dentist”");
    expect(mine?.steps?.at(-1)?.detail).toBeUndefined();
    expect(JSON.stringify(things)).not.toContain("I added this for you");
  });

  test("a done to-do is in the Done state with its time, and its activity says how, above where it began", () => {
    const things = todoThings(seed({ ...FRESH_FACTS, mail: true }), { wallet: false });
    const mail = things.find((thing) => thing.todo?.starter === "connect-email") as Thing;
    expect(mail).toMatchObject({ state: "done", closedAt: NOW });
    expect(mail.steps?.map((step) => step.label)).toEqual(["Done", "Added “Connect your email”"]);
    expect(things.find((thing) => thing.todo?.starter === "import")?.state).toBe("watching");
  });

  test("the person's own name replaces the title, and says it is theirs; the activity keeps what it was added as", () => {
    const list = seed();
    const id = idOf(list, "brief");
    const named = renameTodo(list, id, "  My morning note ")?.list as TodoList;
    const brief = todoThings(named, { wallet: false }).find((thing) => thing.id === id) as Thing;
    expect(brief.title).toBe("My morning note");
    expect(brief.todo?.renamed).toBe(true);
    expect(brief.steps?.at(-1)?.label).toBe("Added “Set up morning brief”");
    const back = renameTodo(named, id, undefined)?.list as TodoList;
    expect(todoThings(back, { wallet: false }).find((thing) => thing.id === id)).toMatchObject({ title: "Set up morning brief" });
    // a name that holds nothing takes it back; the same name again changes nothing
    expect(renameTodo(named, id, "   ")?.list.items.find((item) => item.id === id)?.name).toBeUndefined();
    expect(renameTodo(named, id, "My morning note")?.changed).toBe(false);
    expect(renameTodo(named, "t-zzzzzzzzzz", "x")).toBeUndefined();
  });

  test("every starter has words, and the buttons of the starters that are To Do-able name what they do", () => {
    for (const starter of STARTERS) expect(starterWords()[starter.id], starter.id).toBeDefined();
    const text = Object.values(starterWords())
      .flatMap((words) => [words.title, words.description, words.button ?? "", words.done ?? ""])
      .join(" ");
    expect(text).not.toMatch(/\b(AI|assistant|bot|agent)\b/i);
    expect(text).not.toContain("—");
  });

  test("the titles of the flat starters read as the protocol's, which the edge names them by", () => {
    for (const [id, title] of Object.entries(STARTER_TITLES)) expect(starterWords()[id]?.title, id).toBe(title);
  });

  test("a starter that is only coming has no button", () => {
    expect(starterWords()["connect-calendar"].button).toBeNull();
  });
});

describe("the To Do order", () => {
  const keys = ["t:a", "t:b", "t:c"];
  test("keys the order lacks go on top, in the order given; keys it names that are gone leave", () => {
    expect(mergeOrder(["t:b", "t:gone", "t:a"], keys)).toEqual(["t:c", "t:b", "t:a"]);
    expect(mergeOrder([], keys)).toEqual(keys);
  });

  test("things are placed by it, and the ones with no key follow in the order given", () => {
    const thing = (id: string, todo = false): Thing => ({
      id,
      title: id,
      state: "watching",
      ...(todo ? { todo: { addedAt: 0, description: "", cta: null } } : null),
    });
    const placed = placeByOrder([thing("sample"), thing("a", true), thing("c"), thing("b", true)], ["t:b", "t:a"]);
    expect(placed.map((each) => each.id)).toEqual(["b", "a", "sample", "c"]);
  });

  test("a move puts one key in a new place and clamps; nothing moved is the same array", () => {
    expect(moveKey(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);
    expect(moveKey(["a", "b", "c"], 2, -4)).toEqual(["c", "a", "b"]);
    const same = ["a", "b"];
    expect(moveKey(same, 1, 1)).toBe(same);
  });
});
