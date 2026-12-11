// The to-do rules every side shares: a tick is a set, a parent is done when the children that hold it back are, and a child ticked back
// reopens a parent its children had closed. The starters catalog is pinned here: a list keeps a starter's id for good.
import { describe, expect, it } from "vitest";
import type { TodoItem } from "./frames.ts";
import { MAX_STARTER_ID, STARTER_ID, STARTERS, STARTERS_CATALOG_VERSION, starterFacts, starterFor } from "./starters.ts";
import { cleanTodoName, deriveParents, MAX_TODO_TITLE, setTodoName, setTodoState, TODO_ID, TODO_ORDER_KEY, todoItemsProblem, todoOrderKey } from "./todos.ts";

/** Every starter id ever shipped, in catalog order. Add new ones; never edit or remove one (a person's list may hold it). */
const PINNED_IDS = [
  "connect",
  "connect-email",
  "connect-calendar",
  "import",
  "setup",
  "kept-words",
  "autonomy",
  "own-face",
  "feed",
  "card",
  "brief",
  "named",
  "hatched",
];

const AT = 1_790_000_000_000;
const item = (id: string, more: Partial<TodoItem> = {}): TodoItem => ({ id: `t-${id.repeat(10)}`, starter: "import", addedAt: AT, state: "todo", ...more });
const parent = item("a", { starter: "connect" });
const email = item("b", { starter: "connect-email", parent: parent.id });
const calendar = item("c", { starter: "connect-calendar", parent: parent.id });
const ticked = (each: TodoItem, by: "hand" | "fact" = "fact"): TodoItem => ({ ...each, state: "done", doneAt: AT + 1, by });

describe("the starters catalog", () => {
  it("pins every id ever shipped, in order", () => {
    expect(STARTERS.map((each) => each.id)).toEqual(PINNED_IDS);
    expect(STARTERS_CATALOG_VERSION).toBe(1);
  });

  it("spells every id as an id, keeps priorities strictly rising and sits a child under a parent that has none", () => {
    for (const each of STARTERS) {
      expect(each.id).toMatch(STARTER_ID);
      expect(each.id.length).toBeLessThanOrEqual(MAX_STARTER_ID);
      if (each.parent !== undefined) {
        expect(starterFor(each.parent)?.parent).toBeUndefined();
        expect(starterFor(each.parent)?.priority).toBeLessThan(each.priority);
      }
    }
    const priorities = STARTERS.map((each) => each.priority);
    expect(priorities).toEqual([...priorities].sort((left, right) => left - right));
    expect(new Set(priorities).size).toBe(priorities.length);
  });

  it("completes a starter by a fact the catalog names, and a parent by its children alone", () => {
    for (const each of STARTERS) {
      const children = STARTERS.filter((other) => other.parent === each.id);
      if (children.length > 0) {
        expect(each.completedBy).toBeUndefined();
      } else {
        expect(starterFacts).toContain(each.completedBy?.fact);
      }
    }
  });

  it("shows only a child before its feature is there", () => {
    expect(STARTERS.filter((each) => each.soon).map((each) => each.id)).toEqual(["connect-calendar"]);
  });
});

describe("the spellings", () => {
  it("reads an item id as t- and ten base32 characters, and a key as t: and an item id or r: and a routine id", () => {
    expect(TODO_ID.test("t-abcdefg234")).toBe(true);
    for (const wrong of ["t-abcdefg1", "t-ABCDEFG234", "x-abcdefg234", "t-abcdefg2345"]) {
      expect(TODO_ID.test(wrong)).toBe(false);
    }
    expect(TODO_ORDER_KEY.test(todoOrderKey({ id: "t-abcdefg234" }))).toBe(true);
    expect(TODO_ORDER_KEY.test("r:routine_1-A")).toBe(true);
    for (const wrong of ["t:routine-1", "r:", `r:${"x".repeat(65)}`, "t:t-abcdefg234x", "abcdefg234"]) {
      expect(TODO_ORDER_KEY.test(wrong)).toBe(false);
    }
  });
});

describe("a list's shape", () => {
  it("refuses an id twice, a parent that names nothing, and a child that has a child", () => {
    expect(todoItemsProblem([parent, email, calendar])).toBeUndefined();
    expect(todoItemsProblem([parent, parent])).toBeDefined();
    expect(todoItemsProblem([email])).toBeDefined();
    expect(todoItemsProblem([parent, email, item("d", { parent: email.id })])).toBeDefined();
    expect(todoItemsProblem([{ ...parent, parent: parent.id }])).toBeDefined();
  });
});

describe("setTodoState", () => {
  it("sets an item done with when and how, and not done with neither", () => {
    const done = setTodoState([item("a")], item("a").id, true, "hand", AT + 5);
    expect(done).toEqual({ items: [{ ...item("a"), state: "done", doneAt: AT + 5, by: "hand" }], changed: true });
    const back = setTodoState(done?.items ?? [], item("a").id, false, "hand", AT + 6);
    expect(back).toEqual({ items: [item("a")], changed: true });
  });

  it("is a set, not a toggle: an item already in the state asked for stays exactly as it was", () => {
    const first = [ticked(item("a"), "hand")];
    expect(setTodoState(first, item("a").id, true, "chat", AT + 9)).toEqual({ items: first, changed: false });
    expect(setTodoState([item("a")], item("a").id, false, "hand", AT + 9)).toEqual({ items: [item("a")], changed: false });
  });

  it("says nothing of an item the list doesn't hold", () => {
    expect(setTodoState([item("a")], item("z").id, true, "hand", AT)).toBeUndefined();
  });

  it("reopens the done children of a parent ticked back, so it never waits in To Do with nothing left to tick", () => {
    const closed = [ticked(parent, "hand"), ticked(email), calendar];
    const reopened = setTodoState(closed, parent.id, false, "hand", AT + 3);
    expect(reopened?.items.map((each) => each.state)).toEqual(["todo", "todo", "todo"]);
    expect(reopened?.items.every((each) => each.doneAt === undefined && each.by === undefined)).toBe(true);
  });

  it("reopens a parent when one of its children is ticked back, however the parent came to be done", () => {
    const derived = [{ ...ticked(parent), by: "derived" as const }, ticked(email), calendar];
    const reopened = setTodoState(derived, email.id, false, "hand", AT + 3);
    expect(reopened?.items.map((each) => each.state)).toEqual(["todo", "todo", "todo"]);
    expect(reopened?.items[0]).toEqual(parent);
    const byHand = [ticked(parent, "hand"), ticked(email), calendar];
    expect(setTodoState(byHand, email.id, false, "hand", AT + 3)?.items.map((each) => each.state)).toEqual(["todo", "todo", "todo"]);
  });

  it("ticks the children still to do with a parent ticked, by the same way, and leaves the done ones as they were", () => {
    const open = [parent, ticked(email), calendar];
    const done = setTodoState(open, parent.id, true, "chat", AT + 4);
    expect(done?.items).toEqual([
      { ...parent, state: "done", doneAt: AT + 4, by: "chat" },
      ticked(email),
      { ...calendar, state: "done", doneAt: AT + 4, by: "chat" },
    ]);
  });

  it("leaves a parent done when the child ticked back holds it back from nothing: a calendar the server does not offer yet", () => {
    const done = [ticked(parent, "hand"), ticked(email), ticked(calendar)];
    expect(setTodoState(done, calendar.id, false, "hand", AT + 3, ["connect", "connect-email"])?.items.map((each) => each.state)).toEqual([
      "done",
      "done",
      "todo",
    ]);
    expect(setTodoState(done, calendar.id, false, "hand", AT + 3, ["connect", "connect-email", "connect-calendar"])?.items.map((each) => each.state)).toEqual([
      "todo",
      "done",
      "todo",
    ]);
  });

  it("leaves a parent alone when a child is ticked, and reopens nothing when a child already to do is ticked back", () => {
    const open = [parent, email, calendar];
    expect(setTodoState(open, email.id, true, "hand", AT + 4)?.items.map((each) => each.state)).toEqual(["todo", "done", "todo"]);
    const byHand = [ticked(parent, "hand"), email, calendar];
    expect(setTodoState(byHand, email.id, false, "hand", AT + 4)).toEqual({ items: byHand, changed: false });
  });
});

describe("deriveParents", () => {
  it("closes a parent whose every child that holds it back is done, by derived", () => {
    const closed = deriveParents([parent, ticked(email), calendar], ["connect", "connect-email"], AT + 7);
    expect(closed[0]).toEqual({ ...parent, state: "done", doneAt: AT + 7, by: "derived" });
  });

  it("lets a child shown before its feature is there hold nothing back, and holds the parent once the feature is offered", () => {
    expect(deriveParents([parent, ticked(email), calendar], ["connect", "connect-email", "connect-calendar"], AT)[0]).toEqual(parent);
    expect(deriveParents([parent, ticked(email), ticked(calendar)], ["connect", "connect-email", "connect-calendar"], AT)[0]?.state).toBe("done");
  });

  it("leaves a parent that is done as it is, and the same array when nothing closes", () => {
    const hand = [ticked(parent, "hand"), ticked(email), ticked(calendar)];
    expect(deriveParents(hand, [], AT + 7)).toBe(hand);
    const open = [parent, email, calendar];
    expect(deriveParents(open, [], AT)).toBe(open);
  });

  it("closes nothing for a parent with no child that holds it back, nor for an item with no children", () => {
    const soon = [parent, calendar];
    expect(deriveParents(soon, ["connect"], AT)).toBe(soon);
    expect(deriveParents([item("a")], [], AT)).toEqual([item("a")]);
  });

  it("keeps a parent done when the feature comes and its child is still to do", () => {
    const closed = deriveParents([parent, ticked(email), calendar], ["connect", "connect-email"], AT + 7);
    expect(deriveParents(closed, ["connect", "connect-email", "connect-calendar"], AT + 9)[0]?.state).toBe("done");
  });
});

describe("setTodoName", () => {
  const items = [parent, email, calendar];

  it("gives an item the person's name, whatever it is, and moves nothing else", () => {
    const named = setTodoName(items, email.id, "Email for Dana");
    expect(named?.changed).toBe(true);
    expect(named?.items.map((each) => each.name)).toEqual([undefined, "Email for Dana", undefined]);
    expect(named?.items[1]).toEqual({ ...email, name: "Email for Dana" });
    expect(named?.items[0]).toBe(parent);
    const { starter: _starter, ...bare } = item("d", { title: "Water the plants" });
    expect(setTodoName([bare], bare.id, "Plants")?.items[0]).toEqual({ ...bare, name: "Plants" });
  });

  it("changes a name, takes it back with none or an empty one, and leaves a state alone", () => {
    const first = setTodoName([ticked(email)], email.id, "One");
    const second = setTodoName(first?.items ?? [], email.id, "Two");
    expect(second?.items[0]).toEqual({ ...ticked(email), name: "Two" });
    expect(setTodoName(second?.items ?? [], email.id, undefined)?.items[0]).toEqual(ticked(email));
    expect(setTodoName(second?.items ?? [], email.id, "")?.items[0]).toEqual(ticked(email));
  });

  it("is no change for the name it already has, and none for taking back a name it hasn't", () => {
    const named = setTodoName(items, email.id, "Mine")?.items ?? [];
    expect(setTodoName(named, email.id, "Mine")).toEqual({ items: named, changed: false });
    expect(setTodoName(items, email.id, undefined)).toEqual({ items, changed: false });
  });

  it("is undefined for an item the list doesn't hold", () => {
    expect(setTodoName(items, "t-zzzzzzzzzz", "Nope")).toBeUndefined();
  });
});

describe("cleanTodoName", () => {
  it("trims, says empty for nothing left, and refuses what no name may be", () => {
    expect(cleanTodoName("  Call the bank ")).toBe("Call the bank");
    expect(cleanTodoName("   ")).toBe("");
    expect(cleanTodoName("x".repeat(MAX_TODO_TITLE))).toBe("x".repeat(MAX_TODO_TITLE));
    expect(cleanTodoName("x".repeat(MAX_TODO_TITLE + 1))).toBeUndefined();
    expect(cleanTodoName("a\nb")).toBeUndefined();
    expect(cleanTodoName("a\ud800")).toBeUndefined();
    // Nothing to see, or a bidi override that makes it read other than it is.
    expect(cleanTodoName("\u200b\u200b")).toBeUndefined();
    expect(cleanTodoName("a\u202eb")).toBeUndefined();
    expect(cleanTodoName("a\u2066b\u2069")).toBeUndefined();
    // biome-ignore lint/security/noSecrets: an accent and a joined emoji, which a name keeps.
    expect(cleanTodoName("Caf\u00e9 \u{1f469}\u200d\u{1f4bb}")).toBe("Caf\u00e9 \u{1f469}\u200d\u{1f4bb}");
  });
});
