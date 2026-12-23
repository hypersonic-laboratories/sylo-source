// What the Tasks tab keeps for its next launch (./cached.ts): the runs' list and the to-do list, through the real cache on an in-memory shelf.
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { closeCache, openCache } from "../../core/cache/cache.ts";
import type { CacheSealer, CacheShelf } from "../../core/cache/sealed-cache.ts";
import { isKeptTodos, keepTodos, TODOS_SLOT } from "./cached";
import { LiveTodos, type TodosLink } from "./live-todos";
import type { TodoList } from "./todos";

// the cache's own shelf (MMKV) is a native module; these tests hand it an in-memory one
vi.mock("react-native-mmkv", () => ({ createMMKV: () => ({}) }));

function shelf(): CacheShelf {
  const bytes = new Map<string, Uint8Array>();
  const texts = new Map<string, string>();
  return {
    getBytes: (key) => bytes.get(key),
    setBytes: (key, value) => void bytes.set(key, value),
    getText: (key) => texts.get(key),
    setText: (key, value) => void texts.set(key, value),
    remove: (key) => void (bytes.delete(key), texts.delete(key)),
    clear: () => (bytes.clear(), texts.clear()),
  };
}

const sealer: CacheSealer = { owner: "a.d1", seal: (_slot, plain) => plain, open: (_slot, envelope) => envelope };

const AT = 1_760_000_000_000;
const todos = (...ids: string[]): TodoList => ({
  items: ids.map((id) => ({ id, addedAt: AT, state: "todo" as const, title: `Todo ${id}` })),
  order: ids.map((id) => `t:${id}`),
  offered: [],
});

/** Writes the slot the way the last launch would have, then starts the next one: a new cache over the same shelf. */
function lastLaunch(where: CacheShelf, write: (cache: () => void) => void): void {
  openCache(sealer, where);
  write(() => vi.advanceTimersByTime(1_000));
  closeCache({ wipe: false });
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  closeCache({ wipe: false });
  vi.useRealTimers();
});

describe("the to-do list kept for the next launch", () => {
  const store = (initial: TodoList | null) => {
    let state = { list: initial };
    const listeners = new Set<(s: typeof state, p: typeof state) => void>();
    return {
      getState: () => state,
      subscribe: (listener: (s: typeof state, p: typeof state) => void) => (listeners.add(listener), () => listeners.delete(listener)),
      set(list: TodoList | null) {
        const previous = state;
        state = { list };
        for (const listener of listeners) listener(state, previous);
      },
    };
  };

  test("is restored before the live list, and handed to the live list as what shows", () => {
    const where = shelf();
    const first = store(null);
    const stop1 = keepTodos(first, () => {});
    lastLaunch(where, (settle) => {
      first.set(todos("a", "b"));
      settle();
    });
    stop1();
    const next = store(null);
    const seen: TodoList[] = [];
    const stop2 = keepTodos(next, (list) => seen.push(list));
    openCache(sealer, where);
    expect(seen).toHaveLength(1);
    expect(seen[0].items.map((i) => i.id)).toEqual(["a", "b"]);
    stop2();
  });

  test("brings back the record a to-do made from a contact's card stands for", () => {
    const where = shelf();
    const first = store(null);
    const made: TodoList = { ...todos("a"), items: [{ id: "a", addedAt: AT, state: "todo", title: "A contact's request", request: "A".repeat(22) }] };
    const stop1 = keepTodos(first, () => {});
    lastLaunch(where, (settle) => {
      first.set(made);
      settle();
    });
    stop1();
    const seen: TodoList[] = [];
    const stop2 = keepTodos(store(null), (list) => seen.push(list));
    openCache(sealer, where);
    expect(seen).toEqual([made]);
    stop2();
    expect(isKeptTodos({ v: 1, list: { ...made, items: [{ ...made.items[0], request: 7 }] } })).toBe(false);
  });

  test("is not restored when the live list is here first", () => {
    const where = shelf();
    const first = store(null);
    const stop1 = keepTodos(first, () => {});
    lastLaunch(where, (settle) => {
      first.set(todos("old"));
      settle();
    });
    stop1();
    const next = store(todos("live"));
    const seen: TodoList[] = [];
    const stop2 = keepTodos(next, (list) => seen.push(list));
    openCache(sealer, where);
    expect(seen).toEqual([]);
    stop2();
  });

  test("drops a bad shape, and never writes 'no list' over a kept one", () => {
    expect(isKeptTodos({ v: 1, list: { items: [{ id: "a", addedAt: 1, state: "maybe" }], order: [], offered: [] } })).toBe(false);
    expect(isKeptTodos({ v: 1, list: { items: [], order: [1], offered: [] } })).toBe(false);
    expect(isKeptTodos({ v: 2, list: todos("a") })).toBe(false);
    expect(isKeptTodos({ v: 1, list: todos("a") })).toBe(true);
    const where = shelf();
    const first = store(null);
    const stop1 = keepTodos(first, () => {});
    lastLaunch(where, (settle) => {
      first.set(todos("a"));
      settle();
    });
    // a session that starts and ends with no list (signing in, signing out)
    const second = store(null);
    const stop2 = keepTodos(second, () => {});
    openCache(sealer, where);
    second.set(todos("b"));
    second.set(null);
    vi.advanceTimersByTime(1_000);
    closeCache({ wipe: false });
    stop1();
    stop2();
    const cache = shelf();
    void cache;
    const third = store(null);
    const seen: TodoList[] = [];
    const stop3 = keepTodos(third, (list) => seen.push(list));
    openCache(sealer, where);
    // the last thing written was a real list; the null after it did not erase it
    expect(seen[0].items.map((i) => i.id)).toEqual(["b"]);
    stop3();
  });

  test("slots are named for their kind only", () => {
    expect([TODOS_SLOT]).toEqual(["todos"]);
  });
});

describe("the kept to-do list as the live list shows it", () => {
  const AT2 = 1000;
  function chat() {
    const subs = new Set<() => void>();
    const heard = new Set<(event: { kind: "todos" }) => void>();
    const sent: string[] = [];
    const link = {
      takesTodos: false,
      takesTodoNames: false,
      todos: undefined as unknown,
      open: false,
      getSnapshot: () => ({ isOpen: link.open }),
      subscribe: (listener: () => void) => (subs.add(listener), () => subs.delete(listener)),
      onTodos: (listener: (event: { kind: "todos" }) => void) => (heard.add(listener), () => heard.delete(listener)),
      setTodo: (_op: string, id: string, done: boolean) => (sent.push(`${id}:${done}`), true),
      orderTodos: () => true,
      renameTodo: () => true,
    };
    return {
      link: link as unknown as TodosLink,
      sent,
      welcome(takes = true) {
        link.open = true;
        link.takesTodos = takes;
        for (const each of subs) each();
      },
      say(frame: { items: TodoList["items"]; order: string[]; offered: string[] }) {
        link.todos = { type: "todos", ...frame };
        for (const each of heard) each({ kind: "todos" });
      },
    };
  }
  const live = () =>
    new LiveTodos({
      newId: (() => {
        let n = 0;
        return () => `op${++n}`;
      })(),
      now: () => AT2,
    });

  test("shows until your Sylo's list lands, and is then gone", () => {
    const l = live();
    const c = chat();
    l.seed(todos("a"));
    expect(l.read()?.items.map((i) => i.id)).toEqual(["a"]);
    expect(l.isSeed()).toBe(true);
    l.link(c.link);
    expect(l.read()?.items.map((i) => i.id)).toEqual(["a"]);
    c.say({ items: todos("b").items, order: [], offered: [] });
    expect(l.read()?.items.map((i) => i.id)).toEqual(["b"]);
    expect(l.isSeed()).toBe(false);
    // a seed after the real list is ignored
    l.seed(todos("a"));
    expect(l.read()?.items.map((i) => i.id)).toEqual(["b"]);
  });

  test("a tick made on it before the link is sent once the connection takes it", () => {
    const l = live();
    const c = chat();
    l.seed(todos("a"));
    expect(l.set("a", true, "hand")).toBe(true);
    l.link(c.link);
    expect(c.sent).toEqual([]);
    c.welcome();
    expect(c.sent).toEqual(["a:true"]);
  });

  test("is let go with the session, and by a Sylo that keeps no list", () => {
    const l = live();
    const c = chat();
    l.seed(todos("a"));
    l.link(c.link);
    l.unlink(c.link);
    expect(l.read()).toBeNull();
    const old = live();
    const c2 = chat();
    old.seed(todos("a"));
    old.link(c2.link);
    c2.welcome(false);
    // opened, and it doesn't take to-dos: there is no list, and the kept one does not stand in for it
    expect(old.read()).toBeNull();
  });
});
