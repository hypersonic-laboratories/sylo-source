/**
 * The to-do list this device holds, and what a tick does to it. The one place the list is read and changed from: the screens, the starters'
 * buttons and a message that completes one all go through `set`.
 *
 * The sample-data build holds a list of its own (./todo-mock.ts), and a tick applies at once. A signed-in build holds none until your Sylo
 * sends its list (./live-todos.ts); then a tick shows at once and goes to your Sylo, which says what became of it, and the list is its.
 */
import { create } from "zustand";

import { MOCK } from "@/api";
import { notifyTaskDone } from "@/features/notify/banner-store";
import { useConnectors } from "@/features/onboarding/connect/connectors";
import { keepTodos } from "./cached";
import { liveTodos } from "./live-todos-link";
import { starterFor } from "./starter-catalog";
import { wordsOf } from "./starter-words";
import { clockNow } from "./time";
import { FRESH_FACTS, type MockFacts, seedTodos } from "./todo-mock";
import { FLAT_STARTERS } from "./todo-model";
import { renameTodo, setTodo, type TodoList } from "./todos";

/** The last tick by hand, which can be taken back. */
export type TodoUndo = { id: number; todoId: string };

type TodoStore = {
  /** The list, or null where this build has none (the list is unavailable, never empty). */
  list: TodoList | null;
  undoable: TodoUndo | null;
  /** Ticks or un-ticks. `via`: the person's hand, or the message a button sent. True when the list changed (false: it was already so, or the tick was refused). */
  set: (id: string, done: boolean, via: "hand" | "chat") => boolean;
  /** The To Do section's whole top-level order. */
  reorder: (keys: readonly string[]) => void;
  /** Gives a to-do the person's own name, or (`undefined`) takes it back. */
  rename: (id: string, name: string | undefined) => void;
  /** Whether this build keeps a to-do's name: the sample build does; a signed-in one only where its Sylo does (client protocol 1.46). */
  canRename: () => boolean;
  undo: () => void;
  dismissUndo: () => void;
  /** The sample build only: stand the facts in, as your Sylo would see them, and (with `all`) offer every starter. */
  load: (facts?: Partial<MockFacts>, all?: boolean) => void;
  /** The sample build only: a fact becomes true, as your Sylo would see it (it completes its starter). */
  see: (fact: keyof MockFacts) => void;
};

let seq = 1;
let facts: MockFacts = FRESH_FACTS;
let showAll = false;

export const useTodos = create<TodoStore>()((set, get) => ({
  list: MOCK ? seedTodos(facts, clockNow(), true) : liveTodos.read(),
  undoable: null,

  set: (id, done, via) => {
    const list = get().list;
    if (!list) return false;
    const next = setTodo(list, id, done, via, clockNow());
    if (!next || !next.changed) return false;
    if (!MOCK) {
      // your Sylo keeps the list: the tick shows at once through the live list, and is taken back there if it is refused
      if (!liveTodos.set(id, done, via)) return false;
      const kept = get().undoable?.todoId === id && !done ? null : get().undoable;
      set({ undoable: via === "hand" && done ? { id: seq++, todoId: id } : kept });
      return true;
    }
    // taking a tick back by any way leaves no Undo for it behind
    const kept = get().undoable?.todoId === id && !done ? null : get().undoable;
    set({ list: next.list, undoable: via === "hand" && done ? { id: seq++, todoId: id } : kept });
    return true;
  },

  reorder: (keys) => {
    const list = get().list;
    if (!list) return;
    if (MOCK) set({ list: { ...list, order: keys } });
    else liveTodos.order(keys);
  },

  rename: (id, name) => {
    const list = get().list;
    if (!list) return;
    if (!MOCK) {
      liveTodos.rename(id, name);
      return;
    }
    const next = renameTodo(list, id, name);
    if (next?.changed) set({ list: next.list });
  },

  canRename: () => (MOCK ? true : liveTodos.canRename()),

  undo: () => {
    const u = get().undoable;
    if (!u) return;
    get().set(u.todoId, false, "hand");
    // taking a tick back is not itself something to take back
    set({ undoable: null });
  },

  dismissUndo: () => set({ undoable: null }),

  load: (more, all = false) => {
    if (!MOCK) return;
    facts = { ...FRESH_FACTS, ...more };
    showAll = all;
    set({ list: seedTodos(facts, clockNow(), true, showAll), undoable: null });
  },

  see: (fact) => {
    if (!MOCK) return;
    facts = { ...facts, [fact]: true };
    const before = get().list;
    const seeded = seedTodos(facts, clockNow(), true, showAll);
    if (!before) return set({ list: seeded });
    // what is already so stays as it was (its time and the way it came), and a fact makes only the starters that wait for it done
    const done = new Map(seeded.items.filter((item) => item.state === "done").map((item) => [item.starter, item]));
    let list = before;
    for (const item of before.items) {
      const fresh = item.starter === undefined ? undefined : done.get(item.starter);
      if (item.state === "todo" && fresh && starterFor(item.starter ?? "")?.completedBy) {
        list = setTodo(list, item.id, true, "fact", clockNow())?.list ?? list;
        // a fact finished it while the app is open: the top banner tells it (a hand tick celebrates in its row instead)
        if (FLAT_STARTERS.includes(item.starter ?? ""))
          notifyTaskDone({
            kind: "todo_done",
            id: item.id,
            parent: item.parent,
            starter: item.starter,
            title: wordsOf(item.starter ?? "")?.title ?? "",
            by: "server",
            at: Date.now(),
          });
      }
    }
    set({ list });
  },
}));

/**
 * A signed-in build: the live list is the store's list. A to-do your Sylo finishes while the app is open, because what it stands for came true
 * (a connected account, a chosen level), is told by the top banner; one the person ticked, or that was already true when the list was written,
 * is not news. The first list read is never a tick.
 */
if (!MOCK) {
  // what the list was when the app last ran (core/cache) is what shows until the real one lands: the same list, so it is no news when that lands
  let shownKept = false;
  liveTodos.subscribe(() => {
    const before = useTodos.getState().list;
    const list = liveTodos.read();
    const wasKept = shownKept;
    shownKept = liveTodos.isSeed();
    // a tick your Sylo refused is taken back, and so is the Undo that stood for it
    const undoable = useTodos.getState().undoable;
    const stands = undoable === null || list?.items.some((item) => item.id === undoable.todoId && item.state === "done");
    useTodos.setState({ list, ...(stands ? null : { undoable: null }) });
    // the kept list is how things stood at the last launch: a to-do your Sylo finished since then is not finished "just now"
    if (!before || !list || wasKept) return;
    const was = new Map(before.items.map((item) => [item.id, item.state]));
    for (const item of list.items) {
      const title = item.starter === undefined ? undefined : wordsOf(item.starter)?.title;
      // only a task the list draws is news: a starter it doesn't (the naming and hatching of onboarding, a parent) has no row to point at
      if (title === undefined || !FLAT_STARTERS.includes(item.starter ?? "") || item.state !== "done" || item.by !== "fact" || was.get(item.id) !== "todo")
        continue;
      notifyTaskDone({ kind: "todo_done", id: item.id, parent: item.parent, starter: item.starter, title, by: "server", at: Date.now() });
    }
  });
}

/**
 * A signed-in build keeps the list in the device's sealed cache (./cached.ts): the Tasks tab draws it at once when the app opens, before the
 * connection does, and the list your Sylo sends replaces it. It never goes in the cache from the sample build.
 */
if (!MOCK) {
  keepTodos(useTodos, (list) => {
    liveTodos.seed(list);
    useTodos.setState({ list });
  });
}

/**
 * The sample build only: an email account standing in on the connect sheet is the fact "connected, mail" coming true, as your Sylo would see it
 * (it completes "Connect email" and, with it, the parent). A signed-in build has no sample store; there your Sylo's own record says it. Only a
 * connection made while the app is open counts: the sample store waking up with one is not news.
 */
if (MOCK) {
  let connected = false;
  useConnectors.subscribe((state) => {
    const now = Object.keys(state.connections).length > 0;
    const hydrated = useConnectors.persist.hasHydrated();
    if (hydrated && now && !connected) useTodos.getState().see("mail");
    connected = now;
  });
}
