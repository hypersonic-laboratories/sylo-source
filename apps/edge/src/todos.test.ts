// The to-do desk (todos.ts): what a server offers, when a starter stands, how the list is seeded and completed from the real state of what
// each starter stands for, and how the desk behaves around keys and an unreadable list. Nothing is ever seeded done: a starter is done only
// by what is true of it, so the list stays right as onboarding changes with no change here.
import { PROVIDERS } from "@sylo/connectors/providers";
import { REQUEST_TITLE } from "@sylo/protocol/client/requests";
import { FLAT_STARTERS, STARTERS, STARTERS_CATALOG_VERSION } from "@sylo/protocol/client/starters";
import { toDoOf } from "@sylo/protocol/client/to-do";
import { MAX_TODO_ITEMS, setTodoState, TODO_UNDO_DAYS } from "@sylo/protocol/client/todos";
import { LEGACY_SOURCE } from "@sylo/protocol/client/work-source";
import { describe, expect, it, vi } from "vitest";
import { SealedStoreLocked } from "./sealed-store.ts";
import {
  emptyList,
  grown,
  type KeptTodo,
  MAX_REMOVED_KEPT,
  ownOpenTitles,
  REMOVED_KEPT_MS,
  type TodoList,
  type TodoStore,
  TodosRefused,
  type TodoUpdate,
} from "./todo-list.ts";
import { todosFrame } from "./todo-wire.ts";
import {
  completedBy,
  factOf,
  foundDone,
  hasStarterSource,
  newTodoId,
  offeredStarters,
  settledIn,
  stands,
  type TodoSources,
  type TodoStatus,
  Todos,
  type TodosHost,
  todoSources,
  withOrderKept,
  withStarters,
} from "./todos.ts";

const AT = 1_000_000;

const none: TodoStatus = {
  named: false,
  looked: false,
  wordsKept: false,
  autonomy: false,
  mail: false,
  calendar: false,
  imported: false,
  routine: false,
  image: false,
  feed: false,
  card: false,
};

let counter = 0;
const newId = () =>
  `t-${(counter++)
    .toString(8)
    .padStart(10, "0")
    .replace(/[0-7]/g, (digit) => "abcdefgh"[Number(digit)] ?? "a")}`;

const sources = todoSources();

function seeded(status: Partial<TodoStatus> = {}, at = AT): TodoList {
  return withStarters(emptyList(), { at, sources, status: { ...none, ...status }, newId });
}

function byStarter(list: TodoList, starter: string) {
  const found = list.items.find((item) => item.starter === starter);
  if (found === undefined) {
    throw new Error(`no ${starter}`);
  }
  return found;
}

describe("what a server offers", () => {
  it("offers every starter whose source it has, in the catalog's order, and leaves the rest dormant", () => {
    expect(offeredStarters(sources)).toEqual(["connect", "connect-email", "import", "setup", "kept-words", "autonomy", "brief", "named", "hatched"]);
    expect(offeredStarters({ ...sources, images: true, feed: true, wallet: true })).toEqual(
      STARTERS.filter((starter) => starter.id !== "connect-calendar").map((starter) => starter.id),
    );
  });

  it("has a provider serving mail and none serving calendar, until one does", () => {
    const calendar = STARTERS.find((starter) => starter.id === "connect-calendar");
    const mail = STARTERS.find((starter) => starter.id === "connect-email");
    expect(mail && hasStarterSource(mail, sources)).toBe(true);
    expect(calendar && hasStarterSource(calendar, sources)).toBe(false);
    expect(mail && hasStarterSource(mail, { ...sources, providers: [] })).toBe(false);
  });

  it("holds the calendar starter while no deployment can connect a calendar, though the table has native ones", () => {
    // Google Calendar and Outlook have native definitions (connectors spec, rules 102 and 103); production names every connector composio with no
    // calendar auth config, so offering the starter would send people to a connection that fails. Remove the hold with the first deployment that connects one.
    expect([...PROVIDERS.keys()]).toEqual(expect.arrayContaining(["google-calendar", "outlook"]));
    expect(sources.providers).not.toContain("google-calendar");
    expect(sources.providers).not.toContain("outlook");
    expect(sources.providers).toContain("gmail");
    expect(offeredStarters(sources)).not.toContain("connect-calendar");
  });

  it("has no source the server lacks today: images, a feed, a wallet", () => {
    expect(sources).toMatchObject({ images: false, feed: false, wallet: false });
  });
});

describe("when a starter stands", () => {
  it("is true for the real state of what it stands for, and a parent stands for nothing of its own", () => {
    const standing: Record<string, keyof TodoStatus> = {
      "connect-email": "mail",
      "connect-calendar": "calendar",
      import: "imported",
      "kept-words": "wordsKept",
      autonomy: "autonomy",
      "own-face": "image",
      feed: "feed",
      card: "card",
      brief: "routine",
      named: "named",
      hatched: "looked",
    };
    for (const starter of STARTERS) {
      const flag = standing[starter.id];
      if (flag === undefined) {
        expect(stands(starter, { ...none, named: true, looked: true, mail: true, calendar: true, imported: true })).toBe(false);
        continue;
      }
      expect(stands(starter, none)).toBe(false);
      expect(stands(starter, { ...none, [flag]: true })).toBe(true);
    }
  });
});

describe("the seed", () => {
  it("writes an item for each starter the server has, in the catalog's order, a child after its parent, and a calendar shown before it works", () => {
    const list = seeded();
    expect(list.items.map((item) => item.starter)).toEqual([
      "connect",
      "connect-email",
      "connect-calendar",
      "import",
      "setup",
      "kept-words",
      "autonomy",
      "brief",
      "named",
      "hatched",
    ]);
    expect(byStarter(list, "connect-email").parent).toBe(byStarter(list, "connect").id);
    expect(byStarter(list, "connect-calendar").parent).toBe(byStarter(list, "connect").id);
    expect(byStarter(list, "kept-words").parent).toBe(byStarter(list, "setup").id);
    expect(byStarter(list, "autonomy").parent).toBe(byStarter(list, "setup").id);
    expect(list.catalog).toBe(STARTERS_CATALOG_VERSION);
    expect(list.seededAt).toBe(AT);
    expect(list.order).toEqual(list.items.filter((item) => item.parent === undefined).map((item) => `t:${item.id}`));
    expect(grown(emptyList(), list)).toBeUndefined();
  });

  it("seeds nothing done for a new account that has done nothing", () => {
    expect(seeded().items.every((item) => item.state === "todo")).toBe(true);
  });

  it("writes done, by already, only what is true as it is written: a name and a look the profile already has", () => {
    const list = seeded({ named: true, looked: true });
    expect(byStarter(list, "named")).toMatchObject({ state: "done", doneAt: AT, by: "already" });
    expect(byStarter(list, "hatched")).toMatchObject({ state: "done", by: "already" });
    expect(list.items.filter((item) => item.state === "done").map((item) => item.starter)).toEqual(["named", "hatched"]);
  });

  it("derives a parent whose children that hold it back are all true: both settings done make the parent done", () => {
    const list = seeded({ wordsKept: true, autonomy: true });
    expect(byStarter(list, "setup")).toMatchObject({ state: "done", by: "derived" });
    const half = seeded({ wordsKept: true });
    expect(byStarter(half, "setup").state).toBe("todo");
  });

  it("does not hold a parent back for a child shown before its feature is there: a connected mail account makes `connect` done", () => {
    const list = seeded({ mail: true });
    expect(byStarter(list, "connect-email")).toMatchObject({ state: "done", by: "already" });
    expect(byStarter(list, "connect-calendar").state).toBe("todo");
    expect(byStarter(list, "connect")).toMatchObject({ state: "done", by: "derived" });
  });

  it("holds a parent back for a calendar child once the server offers calendar", () => {
    expect(offeredStarters(sources)).not.toContain("connect-calendar");
    const list = seeded({ mail: true });
    const derived = completedBy(
      list,
      { fact: "connected", namespaces: ["calendar"] },
      { at: AT + 1, offered: [...offeredStarters(sources), "connect-calendar"] },
    );
    expect(derived && byStarter(derived.list, "connect-calendar").state).toBe("done");
  });

  it("changes nothing when it is looked over again", () => {
    const list = seeded();
    expect(withStarters(list, { at: AT + 5, sources, status: none, newId })).toBe(list);
  });

  it("adds the starters a new source brings to a list seeded earlier, read the same way, and touches nothing it holds", () => {
    const list = seeded();
    const grownSources: TodoSources = { ...sources, images: true, wallet: true };
    const next = withStarters(list, { at: AT + 10, sources: grownSources, status: { ...none, image: true }, newId });
    expect(next.items.slice(0, list.items.length)).toEqual(list.items);
    expect(next.items.slice(list.items.length).map((item) => [item.starter, item.state])).toEqual([
      ["own-face", "done"],
      ["card", "todo"],
    ]);
    expect(next.order).toEqual(list.order);
    expect(next.seededAt).toBe(AT);
    expect(grown(list, next)).toBeUndefined();
  });

  it("keeps a starter of a newer catalog it doesn't know as it is", () => {
    const list = seeded();
    const withNewer: TodoList = { ...list, items: [...list.items, { id: "t-zzzzzzzzzz", starter: "from-the-future", addedAt: 5, state: "todo" }] };
    const next = withStarters({ ...withNewer, catalog: 0 }, { at: AT + 1, sources, status: none, newId });
    expect(next.items.find((item) => item.starter === "from-the-future")).toMatchObject({ addedAt: 5, state: "todo" });
    expect(next.catalog).toBe(STARTERS_CATALOG_VERSION);
  });

  it("writes no more than a list holds", () => {
    const full: TodoList = {
      ...seeded(),
      items: Array.from({ length: 200 }, (_, index) => ({
        id: `t-${"a".repeat(7)}${index
          .toString()
          .padStart(3, "0")
          .replace(/\d/g, (digit) => "abcdefghij"[Number(digit)] ?? "a")}`,
        title: `Item ${index}`,
        addedAt: 1,
        state: "todo" as const,
      })),
    };
    expect(withStarters({ ...full, catalog: 0 }, { at: AT, sources, status: none, newId }).items).toHaveLength(200);
  });
});

describe("a fact", () => {
  it("completes the starter it stands for, once, by fact, and derives its parent", () => {
    const list = seeded({ wordsKept: true });
    const made = completedBy(list, { fact: "autonomy_set" }, { at: AT + 1, offered: offeredStarters(sources) });
    expect(made?.completed).toBe(1);
    expect(byStarter(made?.list ?? list, "autonomy")).toMatchObject({ state: "done", doneAt: AT + 1, by: "fact" });
    expect(byStarter(made?.list ?? list, "setup")).toMatchObject({ state: "done", by: "derived", doneAt: AT + 1 });
    expect(made && completedBy(made.list, { fact: "autonomy_set" }, { at: AT + 2, offered: [] })).toBeUndefined();
  });

  it("completes a connection only for the namespace its provider serves", () => {
    const list = seeded();
    const offered = offeredStarters(sources);
    expect(completedBy(list, { fact: "connected", namespaces: [] }, { at: AT, offered })).toBeUndefined();
    const made = completedBy(list, { fact: "connected", namespaces: ["mail"] }, { at: AT, offered });
    expect(byStarter(made?.list ?? list, "connect-email")).toMatchObject({ state: "done", by: "fact" });
    expect(byStarter(made?.list ?? list, "connect-calendar").state).toBe("todo");
  });

  it("changes nothing for a starter already done, however it was done, and leaves a tick by hand for good", () => {
    const list = seeded({ named: true });
    expect(completedBy(list, { fact: "profile_named" }, { at: AT + 1, offered: [] })).toBeUndefined();
    const ticked: TodoList = {
      ...list,
      items: list.items.map((item) => (item.starter === "brief" ? { ...item, state: "done", doneAt: AT, by: "hand" } : item)),
    };
    expect(completedBy(ticked, { fact: "routine_signed" }, { at: AT + 1, offered: [] })).toBeUndefined();
  });

  it("is told by the stickers' facts: only the ones that complete a starter, with a claim only of the recovery words", () => {
    expect(factOf({ fact: "profile_named" })).toEqual({ fact: "profile_named" });
    expect(factOf({ fact: "imported", count: 0 })).toBeUndefined();
    expect(factOf({ fact: "imported", count: 3 })).toEqual({ fact: "imported" });
    expect(factOf({ fact: "claimed", id: "hello-kept-words" })).toEqual({ fact: "claimed" });
    expect(factOf({ fact: "claimed", id: "other" })).toBeUndefined();
    expect(factOf({ fact: "autonomy_set", level: "ask" })).toEqual({ fact: "autonomy_set" });
    expect(factOf({ fact: "connected", provider: "gmail", live: 1 })).toEqual({ fact: "connected", namespaces: ["mail"] });
    expect(factOf({ fact: "connected", provider: "", live: 1 })).toEqual({ fact: "connected", namespaces: [] });
    expect(factOf({ fact: "approved" })).toBeUndefined();
    expect(factOf({ count: "notes", by: "you" })).toBeUndefined();
  });
});

describe("what is found true later", () => {
  it("marks done, by already, what is true now that nothing told: a fact that came while no keys were held", () => {
    const list = seeded();
    const found = foundDone(list, { at: AT + 9, status: { ...none, imported: true, routine: true }, offered: offeredStarters(sources) });
    expect(found?.items.filter((item) => item.state === "done").map((item) => [item.starter, item.by])).toEqual([
      ["import", "already"],
      ["brief", "already"],
    ]);
    expect(foundDone(list, { at: AT, status: none, offered: [] })).toBeUndefined();
  });
});

describe("settling in", () => {
  it("is when every starter the server offers is done; a dormant one and a calendar not yet offered count for nothing", () => {
    const offered = offeredStarters(sources);
    const all: TodoStatus = { ...none, named: true, looked: true, wordsKept: true, autonomy: true, mail: true, imported: true, routine: true };
    expect(settledIn(seeded(all), offered)).toBe(true);
    expect(settledIn(seeded({ ...all, routine: false }), offered)).toBe(false);
    expect(settledIn(emptyList(), offered)).toBe(false);
  });
});

describe("the order", () => {
  it("drops the keys of items that aren't there, and of routines it holds none of, and keeps the rest", () => {
    const list = seeded();
    const top = list.order[0] as string;
    const messy: TodoList = { ...list, order: [top, "t:t-aaaaaaaaaa", "r:keep", "r:gone"] };
    expect(withOrderKept(messy, ["keep"]).order).toEqual([top, "r:keep"]);
    expect(withOrderKept(messy, undefined).order).toEqual([top, "r:keep", "r:gone"]);
    expect(withOrderKept(list, []).order).toEqual(list.order);
  });
});

describe("an id", () => {
  it("is t- and ten base32 characters, and is not repeated", () => {
    const ids = new Set(Array.from({ length: 200 }, newTodoId));
    expect(ids.size).toBe(200);
    for (const id of ids) {
      expect(id).toMatch(/^t-[a-z2-7]{10}$/);
    }
  });
});

/** A store in memory, with the sealed store's rules: one step per change, the change checked against `grown`, and keys that may be gone. */
interface MemoryTodos extends TodoStore {
  held: TodoList | undefined;
  locked: boolean;
  unreadable: boolean;
  writes: number;
}

function memoryStore(): MemoryTodos {
  const store: MemoryTodos = {
    held: undefined,
    locked: false,
    unreadable: false,
    writes: 0,
    get() {
      if (store.locked) {
        throw new SealedStoreLocked();
      }
      if (store.unreadable) {
        return Promise.resolve({ state: "unavailable" as const, version: 1 });
      }
      return Promise.resolve(store.held === undefined ? { state: "default" as const } : { state: "set" as const, list: store.held });
    },
    update(apply: (list: TodoList) => TodoList | undefined): TodoUpdate {
      if (store.locked) {
        throw new SealedStoreLocked();
      }
      if (store.unreadable) {
        return { outcome: "unavailable", version: 1 };
      }
      const before = store.held ?? emptyList();
      const after = apply(before);
      if (after === undefined) {
        return { outcome: "done", list: before, changed: false };
      }
      const refusal = grown(before, after);
      if (refusal !== undefined) {
        throw new TodosRefused(refusal);
      }
      store.held = { ...after, version: before.version + 1 };
      store.writes++;
      return { outcome: "done", list: store.held, changed: true };
    },
  };
  return store;
}

function desk(status: Partial<TodoStatus> = {}, more: Partial<TodosHost> = {}) {
  const store = memoryStore();
  const state = { status: { ...none, ...status }, ready: true };
  const events = { changed: [] as TodoList[], completed: [] as number[], settled: 0, failed: [] as unknown[], logs: [] as string[] };
  const host: TodosHost = {
    todos: store,
    now: () => AT,
    ready: () => state.ready,
    serialize: (task) => task(),
    sources,
    status: () => Promise.resolve(state.status),
    newId,
    changed: (list) => events.changed.push(list),
    completed: (count) => events.completed.push(count),
    settled: () => {
      events.settled++;
    },
    failed: (error) => events.failed.push(error),
    log: (event, fields) => events.logs.push(`${event} ${JSON.stringify(fields)}`),
    ...more,
  };
  return { todos: new Todos(host), store, state, events };
}

describe("the desk", () => {
  it("seeds on the first sweep with keys, once, and logs no id", async () => {
    const { todos, store, events } = desk({ named: true });
    todos.sweep();
    await todos.settled();
    expect(store.held?.items).toHaveLength(10);
    expect(byStarter(store.held as TodoList, "named").by).toBe("already");
    expect(events.changed).toHaveLength(1);
    expect(events.logs).toEqual([]);
    todos.sweep();
    await todos.settled();
    expect(store.writes).toBe(1);
    expect(events.logs.join()).not.toMatch(/t-[a-z2-7]{10}|named|connect/);
  });

  it("seeds nothing and reads nothing without keys, and does it at the next sweep with them", async () => {
    const { todos, store, state } = desk();
    state.ready = false;
    todos.sweep();
    await todos.settled();
    expect(store.held).toBeUndefined();
    state.ready = true;
    todos.sweep();
    await todos.settled();
    expect(store.held?.items.length).toBeGreaterThan(0);
  });

  it("treats the keys going between the check and the write as nothing to report", async () => {
    const { todos, store, events } = desk();
    store.locked = true;
    todos.sweep();
    await todos.settled();
    expect(events.failed).toEqual([]);
    expect(events.logs).toEqual(['todos.unwritten {"code":"no_keys"}']);
  });

  it("keeps a fact that found no keys for an item the person reopened, and completes it at the next sweep with keys", async () => {
    let now = AT;
    const { todos, store, state } = desk({ autonomy: true }, { now: () => now });
    todos.sweep();
    await todos.settled();
    const id = byStarter(store.held as TodoList, "autonomy").id;
    now += 5;
    await todos.change((list) => ({ ...list, items: (setTodoState(list.items, id, false, "hand", now)?.items ?? list.items) as KeptTodo[] }));
    expect(byStarter(store.held as TodoList, "autonomy")).toMatchObject({ state: "todo", reopenedAt: AT + 5 });
    todos.sweep();
    await todos.settled();
    expect(byStarter(store.held as TodoList, "autonomy").state).toBe("todo");
    state.ready = false;
    now += 5;
    todos.saw({ fact: "autonomy_set" });
    await todos.settled();
    state.ready = true;
    now += 5;
    expect(byStarter(store.held as TodoList, "autonomy").state).toBe("todo");
    todos.sweep();
    await todos.settled();
    expect(byStarter(store.held as TodoList, "autonomy")).toMatchObject({ state: "done", by: "fact" });
    expect(byStarter(store.held as TodoList, "autonomy").reopenedAt).toBeUndefined();
  });

  it("does not complete at the sweep an item the person reopened after the fact it kept was seen", async () => {
    let now = AT;
    const { todos, store, state } = desk({ autonomy: true }, { now: () => now });
    todos.sweep();
    await todos.settled();
    const id = byStarter(store.held as TodoList, "autonomy").id;
    state.ready = false;
    now += 5;
    todos.saw({ fact: "autonomy_set" });
    await todos.settled();
    state.ready = true;
    now += 5;
    await todos.change((list) => ({ ...list, items: (setTodoState(list.items, id, false, "hand", now)?.items ?? list.items) as KeptTodo[] }));
    now += 5;
    todos.sweep();
    await todos.settled();
    expect(byStarter(store.held as TodoList, "autonomy")).toMatchObject({ state: "todo", reopenedAt: AT + 10 });
  });

  it("never writes over a list it can't read: nothing is seeded or completed until it can be", async () => {
    const { todos, store, events } = desk();
    store.unreadable = true;
    todos.sweep();
    todos.saw({ fact: "profile_named" });
    await todos.settled();
    expect(store.held).toBeUndefined();
    expect(events.changed).toEqual([]);
    expect(events.failed).toEqual([]);
  });

  it("completes a starter by a fact seen live, tells the host once with how many, and is `fact` not `already`", async () => {
    const { todos, store, events } = desk();
    todos.sweep();
    await todos.settled();
    todos.saw({ fact: "routine_signed" });
    await todos.settled();
    expect(byStarter(store.held as TodoList, "brief")).toMatchObject({ state: "done", by: "fact" });
    expect(events.completed).toEqual([1]);
    todos.saw({ fact: "routine_signed" });
    await todos.settled();
    expect(events.completed).toEqual([1]);
    expect(store.writes).toBe(2);
  });

  it("finds what a fact missed while no keys were held, by already, and announces nothing", async () => {
    const { todos, store, state, events } = desk();
    todos.sweep();
    await todos.settled();
    state.ready = false;
    todos.saw({ fact: "profile_named" });
    await todos.settled();
    expect(byStarter(store.held as TodoList, "named").state).toBe("todo");
    state.ready = true;
    state.status = { ...none, named: true };
    todos.sweep();
    await todos.settled();
    expect(byStarter(store.held as TodoList, "named")).toMatchObject({ state: "done", by: "already" });
    expect(events.completed).toEqual([]);
  });

  it("says once, when the last starter is done, that the person has settled in", async () => {
    const all: TodoStatus = { ...none, named: true, looked: true, wordsKept: true, autonomy: true, mail: true, imported: true };
    const { todos, events, state } = desk(all);
    todos.sweep();
    await todos.settled();
    expect(events.settled).toBe(0);
    state.status = all;
    todos.saw({ fact: "routine_signed" });
    await todos.settled();
    expect(events.settled).toBe(1);
    todos.saw({ fact: "routine_signed" });
    await todos.settled();
    expect(events.settled).toBe(1);
  });

  it("reports a failure it can't name to the error tracker, and goes on", async () => {
    const failing = vi.fn(() => Promise.reject(new Error("boom")));
    const { todos, events } = desk({}, { status: failing });
    todos.sweep();
    await todos.settled();
    expect(events.failed).toHaveLength(1);
    expect(events.logs).toEqual(['todos.unwritten {"code":"failed"}']);
  });

  it("prunes the order of routines it holds none of as it writes", async () => {
    const { todos, store } = desk({}, { routines: () => ["keep"] });
    todos.sweep();
    await todos.settled();
    const first = store.held as TodoList;
    store.held = { ...first, order: [...first.order, "r:keep", "r:gone"] };
    todos.saw({ fact: "profile_named" });
    await todos.settled();
    expect((store.held as TodoList).order).toContain("r:keep");
    expect((store.held as TodoList).order).not.toContain("r:gone");
  });
});

describe("an item made from a contact's card", () => {
  const Card = "AAAAAAAAAAAAAAAAAAAAAA";
  const Other = "BBBBBBBBBBBBBBBBBBBBBB";
  const cards = (store: MemoryTodos) => (store.held?.items ?? []).filter((item) => item.title === REQUEST_TITLE);
  const place = (todos: Todos, request: string): string => {
    const placed = todos.placeRequest(request, LEGACY_SOURCE);
    placed.tell();
    return placed.outcome;
  };

  it("tells nobody before its caller says it is kept, and nothing at all where it was there already", () => {
    const { todos, store, events } = desk();
    const placed = todos.placeRequest(Card, LEGACY_SOURCE);
    expect(cards(store)).toHaveLength(1);
    expect(events.changed).toEqual([]);
    placed.tell();
    expect(events.changed).toHaveLength(1);
    todos.placeRequest(Card, LEGACY_SOURCE).tell();
    expect(events.changed).toHaveLength(1);
  });

  it("is written with the fixed words and the record's id, once for a card while it is to do, and no log line holds the id", async () => {
    const { todos, store, events } = desk();
    expect(place(todos, Card)).toBe("made");
    expect(place(todos, Card)).toBe("made");
    expect(place(todos, Other)).toBe("made");
    expect(cards(store)).toMatchObject([
      { title: REQUEST_TITLE, state: "todo", addedAt: AT, request: Card },
      { title: REQUEST_TITLE, state: "todo", request: Other },
    ]);
    expect(todos.requests()).toEqual(new Set([Card, Other]));
    expect(events.logs.join()).not.toContain(Card);
    expect(events.failed).toEqual([]);
  });

  it("is never the match of a title given to an add, under the fixed words or the person's own name for it", async () => {
    const { todos, store } = desk();
    place(todos, Card);
    const held = store.held as TodoList;
    store.held = { ...held, items: held.items.map((item) => (item.request === Card ? { ...item, name: "Call back" } : item)) };
    for (const title of [REQUEST_TITLE, "Call back"]) {
      expect(await todos.standing(title)).toBe("open");
      expect(await todos.addTitled(title, LEGACY_SOURCE)).toBe("added");
      expect(await todos.addTitled(title, LEGACY_SOURCE)).toBe("present");
    }
    // An ordinary item of the same words is not the card's either.
    expect(place(todos, Other)).toBe("made");
    expect(cards(store).map((item) => item.request)).toEqual([Card, undefined, Other]);
  });

  it("gives an ordinary item new words as the person's name for it, which the store takes, and its own title back takes the name off", async () => {
    const { todos, store } = desk();
    await todos.addTitled("Call the plumber", LEGACY_SOURCE);
    const item = () => (store.held as TodoList).items.find((each) => each.title === "Call the plumber");
    const id = item()?.id as string;
    expect(await todos.retitle(id, "Ring the plumber first thing")).toBe("done");
    expect(item()).toMatchObject({ id, name: "Ring the plumber first thing" });
    // It is those words from now on: what the feed reads, and what an add finds there already. The old ones are free to be added.
    expect(ownOpenTitles((store.held as TodoList).items)).toEqual(["Ring the plumber first thing"]);
    expect(await todos.standing("Ring the plumber first thing")).toBe("present");
    expect(await todos.standing("Call the plumber")).toBe("open");
    expect(await todos.retitle(id, "Ring the plumber first thing")).toBe("already");
    expect(await todos.retitle(id, "Call the plumber")).toBe("done");
    expect(item()).not.toHaveProperty("name");
    expect(await todos.retitle(id, "Call the plumber")).toBe("already");
    expect(await todos.retitle("none", "Call back")).toBe("unknown");
  });

  it("keeps the id when the chat names it anew, which gives it the person's own name", async () => {
    const { todos, store } = desk();
    place(todos, Card);
    const id = cards(store)[0]?.id as string;
    expect(await todos.retitle(id, "Call back")).toBe("done");
    expect(await todos.retitle(id, "Call back")).toBe("already");
    expect(cards(store)).toMatchObject([{ id, name: "Call back", request: Card }]);
  });

  it("lets the id go when its record does, one taken off the list too, and keeps its words and the other cards", async () => {
    const { todos, store } = desk();
    place(todos, Card);
    place(todos, Other);
    expect(await todos.remove(cards(store)[0]?.id as string, { checked: () => Promise.resolve(true) })).toBe("done");
    expect(await todos.removed()).toMatchObject([{ title: REQUEST_TITLE, fromRequest: true }]);
    expect(JSON.stringify(await todos.removed())).not.toContain(Card);
    expect(await todos.dropRequests((request) => request === Card)).toBe(true);
    expect(cards(store).map((item) => item.request)).toEqual([undefined, Other]);
    expect((await todos.removed())[0]).not.toHaveProperty("fromRequest");
    const writes = store.writes;
    expect(await todos.dropRequests((request) => request === Card)).toBe(true);
    expect(store.writes).toBe(writes);
  });

  it("says the drop was not made without keys or for a list it can't read, so it is made again later", async () => {
    const { todos, store, state } = desk();
    place(todos, Card);
    state.ready = false;
    expect(await todos.dropRequests(() => true)).toBe(false);
    expect(place(todos, Other)).toBe("unavailable");
    state.ready = true;
    store.unreadable = true;
    expect(await todos.dropRequests(() => true)).toBe(false);
    store.unreadable = false;
    expect(cards(store)[0]?.request).toBe(Card);
  });

  it("stops at a full list", async () => {
    const { todos } = desk();
    for (let index = 0; index < MAX_TODO_ITEMS; index += 1) {
      await todos.addTitled(`Item ${index}`, LEGACY_SOURCE);
    }
    expect(place(todos, Card)).toBe("full");
  });
});

describe("a title the model was asked to add", () => {
  it("is written to the list as an item to do, on top, and told to the connections", async () => {
    const { todos, store, events } = desk({ named: true });
    todos.sweep();
    await todos.settled();
    expect(await todos.addTitled("Renew passport", LEGACY_SOURCE)).toBe("added");
    const item = store.held?.items.at(-1);
    expect(item).toMatchObject({ title: "Renew passport", state: "todo", addedAt: AT });
    expect(item?.starter).toBeUndefined();
    expect(store.held?.order.includes(`t:${item?.id}`)).toBe(false);
    expect(events.changed).toHaveLength(2);
    expect(events.logs.join()).not.toContain("Renew");
  });

  it("leaves an item still to do with that title alone, and writes it again once it is done", async () => {
    const { todos, store } = desk();
    expect(await todos.addTitled("Call mum", LEGACY_SOURCE)).toBe("added");
    expect(await todos.addTitled("Call mum", LEGACY_SOURCE)).toBe("present");
    expect(store.held?.items.filter((item) => item.title === "Call mum")).toHaveLength(1);
    const id = store.held?.items.find((item) => item.title === "Call mum")?.id as string;
    store.held = {
      ...(store.held as TodoList),
      items: (store.held as TodoList).items.map((item) => (item.id === id ? { ...item, state: "done" as const, doneAt: AT, by: "hand" as const } : item)),
    };
    expect(await todos.addTitled("Call mum", LEGACY_SOURCE)).toBe("added");
  });

  it("stops at a full list", async () => {
    const { todos, store } = desk();
    for (let index = 0; index < 200; index += 1) {
      expect(await todos.addTitled(`Item ${index}`, LEGACY_SOURCE)).toBe("added");
    }
    expect(await todos.addTitled("One more", LEGACY_SOURCE)).toBe("full");
    expect(store.held?.items).toHaveLength(200);
  });

  it("tells the items taken off the list with the app that added one, and none for one the person gave a name of their own", async () => {
    const { todos, store } = desk();
    const app = { app: "a-meeting-notes", by: "app", action: "summarize" } as const;
    expect(await todos.addTitled("Wire money", app)).toBe("added");
    expect(await todos.addTitled("Call Ana", app)).toBe("added");
    expect(await todos.addTitled("Buy milk", LEGACY_SOURCE)).toBe("added");
    const held = store.held as TodoList;
    const id = (title: string) => held.items.find((item) => item.title === title)?.id as string;
    // the person gave the second a name of their own: the words are theirs now
    store.held = { ...held, items: held.items.map((item) => (item.title === "Call Ana" ? { ...item, name: "Ring Ana" } : item)) };
    const yes = { checked: () => Promise.resolve(true) };
    for (const title of ["Wire money", "Call Ana", "Buy milk"]) {
      expect(await todos.remove(id(title), yes)).toBe("done");
    }
    const removed = await todos.removed();
    expect(removed.find((row) => row.title === "Wire money")).toMatchObject({ addedBy: "a-meeting-notes" });
    expect(removed.find((row) => row.title === "Ring Ana")?.addedBy).toBeUndefined();
    expect(removed.find((row) => row.title === "Buy milk")?.addedBy).toBeUndefined();
  });

  it("says what an add would find without writing: open, present while an item to do has the title, full at the most, unavailable when it can't be read", async () => {
    const { todos, store, state } = desk();
    expect(await todos.standing("Call mum")).toBe("open");
    expect(await todos.addTitled("Call mum", LEGACY_SOURCE)).toBe("added");
    expect(await todos.standing("Call mum")).toBe("present");
    expect(await todos.standing("Call dad")).toBe("open");
    for (let index = 0; index < 199; index += 1) {
      await todos.addTitled(`Item ${index}`, LEGACY_SOURCE);
    }
    expect(await todos.standing("One more")).toBe("full");
    const before = store.held?.items.length;
    await todos.standing("Another");
    expect(store.held?.items.length).toBe(before);
    state.ready = false;
    expect(await todos.standing("x")).toBe("unavailable");
    state.ready = true;
    store.unreadable = true;
    expect(await todos.standing("x")).toBe("unavailable");
  });

  it("says unavailable, and writes nothing, without keys or for a list it can't read", async () => {
    const { todos, store, state, events } = desk();
    state.ready = false;
    expect(await todos.addTitled("x", LEGACY_SOURCE)).toBe("unavailable");
    state.ready = true;
    store.unreadable = true;
    expect(await todos.addTitled("x", LEGACY_SOURCE)).toBe("unavailable");
    store.unreadable = false;
    store.locked = true;
    expect(await todos.addTitled("x", LEGACY_SOURCE)).toBe("unavailable");
    expect(store.held).toBeUndefined();
    expect(events.failed).toEqual([]);
  });

  it("reads their To Do as their Tasks shows it: the same function over the same list and the starters offered, first steps named", async () => {
    const { todos, store } = desk({ named: true });
    todos.sweep();
    await todos.settled();
    await todos.addTitled("First", LEGACY_SOURCE);
    await todos.addTitled("Second", LEGACY_SOURCE);
    await todos.addTitled("Third", LEGACY_SOURCE);
    const first = store.held?.items.find((item) => item.title === "First")?.id;
    store.held = {
      ...(store.held as TodoList),
      items: (store.held as TodoList).items.map((item) => (item.id === first ? { ...item, state: "done" as const, doneAt: AT, by: "hand" as const } : item)),
    };
    const reminder = { id: "m-abcdefg234", at: AT, zone: "UTC", text: "Drink water" };
    const read = await todos.toDo([reminder]);
    if (read === "unavailable") {
      throw new Error("the list was read");
    }
    // the very function the screen draws with, over the list as the device is sent it
    const held = store.held as TodoList;
    expect(read).toEqual(toDoOf({ reminders: [reminder], list: { items: held.items, order: held.order, offered: offeredStarters(sources) } }));
    // the reminder leads, then the items they wrote, then the first steps Tasks draws, each by name; a done item is in Done and out of the count
    const kinds = read.rows.map((row) => row.kind);
    expect(kinds[0]).toBe("reminder");
    expect(read.rows.filter((row) => row.kind === "item").map((row) => row.title)).toEqual(["Second", "Third"]);
    expect(kinds.lastIndexOf("item")).toBeLessThan(kinds.indexOf("first-step"));
    expect(read.done.map((row) => row.title)).toEqual(["First"]);
    expect(read.count).toBe(read.rows.length);
    // only the first steps Tasks draws: the flat four that are offered and still open, never the catalog's parents a list keeps and Tasks does not show
    const open = held.items.filter((item) => item.starter !== undefined && FLAT_STARTERS.includes(item.starter) && item.state !== "done").length;
    expect(held.items.some((item) => item.starter !== undefined && !FLAT_STARTERS.includes(item.starter) && item.state !== "done")).toBe(true);
    const steps = read.rows.filter((row) => row.kind === "first-step");
    expect(steps.length).toBeGreaterThan(0);
    expect(steps.length).toBeLessThanOrEqual(open);
    for (const row of steps) {
      expect(row.title).not.toBe("");
    }
    // with every first step done, none is left to tell of, and each is in Done
    store.held = {
      ...(store.held as TodoList),
      items: (store.held as TodoList).items.map((item) =>
        item.starter === undefined ? item : { ...item, state: "done" as const, doneAt: AT, by: "hand" as const },
      ),
    };
    const after = await todos.toDo([]);
    expect(after === "unavailable" ? [] : after.rows.map((row) => row.kind)).toEqual(["item", "item"]);
  });

  it("says unavailable for a To Do it can't read, as it does for a list it can't", async () => {
    const { todos, store, state } = desk();
    state.ready = false;
    expect(await todos.toDo([])).toBe("unavailable");
    state.ready = true;
    store.unreadable = true;
    expect(await todos.toDo([])).toBe("unavailable");
  });
});

describe("a tick from the chat", () => {
  it("writes nothing for a no, asks about the item it read, and ticks with the source chat for a yes", async () => {
    const { todos, store } = desk();
    expect(await todos.addTitled("Pay tax", LEGACY_SOURCE)).toBe("added");
    const id = store.held?.items.find((item) => item.title === "Pay tax")?.id ?? "";
    const before = JSON.stringify(store.held);
    const asked: string[] = [];
    const answering = (answer: boolean) => ({
      checked: (title: string) => {
        asked.push(title);
        return Promise.resolve(answer);
      },
    });
    expect(await todos.tick(id, true, answering(false))).toBe("not_asked");
    expect(asked).toEqual(["Pay tax"]);
    expect(JSON.stringify(store.held)).toBe(before);
    // A first step's id is one the person ticks on their Tasks: it never reaches the check, and is told as what it is.
    const starter = store.held?.items.find((item) => item.title === undefined)?.id;
    if (starter !== undefined) {
      expect(await todos.tick(starter, true, answering(true))).toBe("first_step");
    }
    expect(await todos.tick("t-zzzzzzzzzz", true, answering(true))).toBe("unknown");
    expect(asked).toEqual(["Pay tax"]);
    expect(await todos.tick(id, true, answering(true))).toBe("done");
    expect(store.held?.items.find((item) => item.id === id)).toMatchObject({ state: "done", by: "chat" });
    // In the state asked for already: nothing to check, nothing written.
    expect(await todos.tick(id, true, answering(false))).toBe("already");
    expect(asked).toEqual(["Pay tax", "Pay tax"]);
    expect(await todos.tick(id, false, answering(false))).toBe("not_asked");
    expect(store.held?.items.find((item) => item.id === id)).toMatchObject({ state: "done" });
  });

  // owner-asks-9: "Undo that, oat milk is not done yet" was refused once in five. Whatever the model asked, the list must take an item back to do that was
  // ticked off from the chat, by id, with the count of To Do following it, and again after being put back and ticked a second time.
  it("puts back to do an item ticked off from the chat, as many times as it is asked, and To Do counts it again", async () => {
    const { todos, store } = desk();
    expect(await todos.addTitled("Buy oat milk", LEGACY_SOURCE)).toBe("added");
    expect(await todos.addTitled("Call the plumber", LEGACY_SOURCE)).toBe("added");
    const id = store.held?.items.find((item) => item.title === "Buy oat milk")?.id ?? "";
    const yes = { checked: () => Promise.resolve(true) };
    const count = async () => {
      const read = await todos.toDo([]);
      return read === "unavailable" ? -1 : read.rows.filter((row) => row.kind === "item").length;
    };
    expect(await count()).toBe(2);
    for (let round = 0; round < 2; round += 1) {
      expect(await todos.tick(id, true, yes)).toBe("done");
      expect(await count()).toBe(1);
      expect(await todos.tick(id, false, yes)).toBe("done");
      expect(store.held?.items.find((item) => item.id === id)).toMatchObject({ state: "todo" });
      expect(await count()).toBe(2);
    }
    // and an undo of an item nothing ticked changes nothing
    expect(await todos.tick(id, false, yes)).toBe("already");
  });
});

describe("an item taken off the list from the chat", () => {
  it("leaves To Do and Done and every device's list, stays in the sealed list, and comes back with an undo, done or not", async () => {
    const { todos, store } = desk();
    expect(await todos.addTitled("Pick up the dry cleaning", LEGACY_SOURCE)).toBe("added");
    expect(await todos.addTitled("Buy oat milk", LEGACY_SOURCE)).toBe("added");
    const id = store.held?.items.find((item) => item.title === "Pick up the dry cleaning")?.id ?? "";
    const asked: string[] = [];
    const answering = (answer: boolean) => ({
      checked: (title: string) => {
        asked.push(title);
        return Promise.resolve(answer);
      },
    });
    const before = JSON.stringify(store.held);
    expect(await todos.remove(id, answering(false))).toBe("not_asked");
    expect(JSON.stringify(store.held)).toBe(before);
    const committed: unknown[] = [];
    expect(await todos.remove(id, { ...answering(true), committed: (item) => committed.push(item) })).toBe("done");
    expect(committed).toEqual([{ id, title: "Pick up the dry cleaning" }]);
    // kept in the list (an item is never dropped), but not read as On the list
    expect(store.held?.items.find((item) => item.id === id)).toMatchObject({ title: "Pick up the dry cleaning", removedAt: expect.any(Number) });
    const read = await todos.toDo([]);
    expect(read === "unavailable" ? [] : [...read.rows, ...read.done].map((row) => row.title)).toEqual(
      expect.not.arrayContaining(["Pick up the dry cleaning"]),
    );
    expect(read === "unavailable" ? 0 : read.rows.filter((row) => row.kind === "item").length).toBe(1);
    expect(await todos.removed()).toEqual([{ id, title: "Pick up the dry cleaning" }]);
    // off the list already, and no item to tick
    expect(await todos.remove(id, answering(true))).toBe("already");
    expect(await todos.tick(id, true, answering(true))).toBe("unknown");
    // the same words can be added again while it is off
    expect(await todos.addTitled("Pick up the dry cleaning", LEGACY_SOURCE)).toBe("added");
    // an undo puts it back, with the check of who asked first
    expect(await todos.tick(id, false, answering(false))).toBe("not_asked");
    expect(store.held?.items.find((item) => item.id === id)?.removedAt).toBeDefined();
    expect(await todos.tick(id, false, answering(true))).toBe("done");
    expect(store.held?.items.find((item) => item.id === id)?.removedAt).toBeUndefined();
    expect(await todos.removed()).toEqual([]);
    // never an app's own first step, and nothing for an id no item has
    const starter = store.held?.items.find((item) => item.title === undefined)?.id;
    if (starter !== undefined) {
      expect(await todos.remove(starter, answering(true))).toBe("first_step");
    }
    expect(await todos.remove("t-zzzzzzzzzz", answering(true))).toBe("unknown");
  });

  it("is put back for 30 days only, and erased by the next write after that", async () => {
    const clock = { now: AT };
    const { todos, store } = desk({}, { now: () => clock.now });
    const yes = { checked: () => Promise.resolve(true) };
    expect(REMOVED_KEPT_MS).toBe(TODO_UNDO_DAYS * 24 * 60 * 60_000);
    expect(TODO_UNDO_DAYS).toBe(30);
    expect(await todos.addTitled("Pick up the dry cleaning", LEGACY_SOURCE)).toBe("added");
    const id = store.held?.items.find((item) => item.title === "Pick up the dry cleaning")?.id ?? "";
    expect(await todos.remove(id, yes)).toBe("done");
    // the day before the window ends it can still be put back
    clock.now = AT + REMOVED_KEPT_MS - 1;
    expect(await todos.removed()).toEqual([{ id, title: "Pick up the dry cleaning" }]);
    // once the window is over it is found by nothing, though it waits in the sealed list for a write to erase it
    clock.now = AT + REMOVED_KEPT_MS;
    expect(await todos.removed()).toEqual([]);
    expect(await todos.tick(id, false, yes)).toBe("unknown");
    expect(store.held?.items.some((item) => item.id === id)).toBe(true);
    // the next write erases it, and the store's rule that an item is never dropped lets that one through
    expect(await todos.addTitled("Buy oat milk", LEGACY_SOURCE)).toBe("added");
    expect(store.held?.items.some((item) => item.id === id)).toBe(false);
    expect(store.held?.order).not.toContain(`t:${id}`);
    expect(JSON.stringify(store.held)).not.toContain("dry cleaning");
  });

  it("is not counted toward the 200 items a list holds, and no other item can be dropped by the same rule", async () => {
    const { todos, store } = desk();
    const yes = { checked: () => Promise.resolve(true) };
    const made: KeptTodo[] = Array.from({ length: MAX_TODO_ITEMS }, (_, at) => ({
      id: `t-${at
        .toString(8)
        .padStart(10, "0")
        .replace(/[0-7]/g, (digit) => "abcdefgh"[Number(digit)] ?? "a")}`,
      title: `Item ${at}`,
      addedAt: AT,
      state: "todo",
    }));
    store.held = { ...emptyList(), version: 1, items: made };
    expect(await todos.addTitled("One too many", LEGACY_SOURCE)).toBe("full");
    const first = made[0]?.id ?? "";
    expect(await todos.remove(first, yes)).toBe("done");
    // 199 are counted now, so there is room again, though 201 sealed items are held
    expect(await todos.addTitled("One more", LEGACY_SOURCE)).toBe("added");
    expect(store.held?.items).toHaveLength(MAX_TODO_ITEMS + 1);
    expect(await todos.addTitled("And another", LEGACY_SOURCE)).toBe("full");
    // a change that drops an item that was not taken off, or one taken off a moment ago before its window is over, is refused as before
    const held = store.held as TodoList;
    expect(grown(held, { ...held, items: held.items.filter((item) => item.id !== made[1]?.id) })).toBe("revoked");
    expect(
      grown(held, {
        ...held,
        items: [
          ...held.items,
          ...Array.from({ length: MAX_REMOVED_KEPT + 1 }, (_, at) => ({ id: `t-zzzzzzzz${at}`, title: "x", addedAt: AT, state: "todo" as const })),
        ],
      }),
    ).toBe("too_many");
  });

  it("keeps the newest 200 taken off, the oldest erased first", async () => {
    const clock = { now: AT };
    const { todos, store } = desk({}, { now: () => clock.now });
    const yes = { checked: () => Promise.resolve(true) };
    const items: KeptTodo[] = Array.from({ length: MAX_REMOVED_KEPT + 2 }, (_, at) => ({
      id: `t-${at
        .toString(8)
        .padStart(10, "0")
        .replace(/[0-7]/g, (digit) => "abcdefgh"[Number(digit)] ?? "a")}`,
      title: `Gone ${at}`,
      addedAt: AT,
      state: "todo",
      removedAt: AT + at,
    }));
    store.held = { ...emptyList(), version: 1, items };
    clock.now = AT + 1000;
    expect(await todos.addTitled("Trigger", LEGACY_SOURCE)).toBe("added");
    const kept = (store.held as TodoList).items.filter((item) => item.removedAt !== undefined);
    expect(kept).toHaveLength(MAX_REMOVED_KEPT);
    expect(kept.some((item) => item.title === "Gone 0" || item.title === "Gone 1")).toBe(false);
    expect(kept.some((item) => item.title === `Gone ${MAX_REMOVED_KEPT + 1}`)).toBe(true);
    void yes;
  });

  it("is not told to a device: the todos frame leaves it, and its key in the order, out", async () => {
    const { todos, store } = desk();
    expect(await todos.addTitled("Pick up the dry cleaning", LEGACY_SOURCE)).toBe("added");
    const id = store.held?.items.find((item) => item.title === "Pick up the dry cleaning")?.id ?? "";
    await todos.remove(id, { checked: () => Promise.resolve(true) });
    const held = store.held as TodoList;
    const frame = todosFrame({ ...held, order: [`t:${id}`, ...held.order] }, []);
    expect(frame.items.map((item) => item.id)).not.toContain(id);
    expect(frame.order).not.toContain(`t:${id}`);
    expect(JSON.stringify(frame)).not.toContain("removedAt");
  });
});

describe("the titles the planner and Lately read as the person's own", () => {
  const at = (over: Partial<KeptTodo> & { id: string }): KeptTodo => ({ title: over.id, addedAt: 1, state: "todo", ...over }) as KeptTodo;

  it("leave out a Hub app's to-do, a starter, a sub-item, a done item and one taken off the list, and keep the person's own", () => {
    const titles = ownOpenTitles([
      at({ id: "mine", source: { app: "chat", by: "person" } }),
      at({ id: "legacy" }),
      at({ id: "apps", source: { app: "a-meeting-notes", by: "app", action: "summarize" } }),
      at({ id: "child", parent: "mine" }),
      at({ id: "done", state: "done" }),
      at({ id: "gone", removedAt: 5 }),
      { id: "starter", starter: "connect-email", addedAt: 1, state: "todo" },
    ]);
    expect(titles).toEqual(["mine", "legacy"]);
  });
});
