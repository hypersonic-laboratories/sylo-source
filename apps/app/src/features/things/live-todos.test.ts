// The signed-in build's to-do list (./live-todos.ts): the list as the connection says it, a tick shown at once and taken back when refused, ops
// sent one at a time and again after a pass, a wait or a lost connection.
import type { TodosFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";

import type { TodosEvent } from "@/core/chat/store";

import { LiveTodos, RETRY_MS, type TodosLink } from "./live-todos";

const A = "t-aaaaaaaaaa";
const B = "t-bbbbbbbbbb";
const KID = "t-cccccccccc";
const items = (): TodosFrame["items"] => [
  { id: A, starter: "connect", addedAt: 1, state: "todo" },
  { id: KID, starter: "connect-email", parent: A, addedAt: 2, state: "todo" },
  { id: B, starter: "import", addedAt: 3, state: "todo" },
];
const frame = (more: Partial<TodosFrame> = {}): TodosFrame => ({
  type: "todos",
  items: items(),
  order: [`t:${A}`, `t:${B}`],
  offered: ["connect", "connect-email", "import"],
  ...more,
});

type Sent = {
  opId: string;
  op: "set" | "order" | "rename" | "remove";
  id?: string;
  done?: boolean;
  via?: string;
  keys?: readonly string[];
  name?: string | undefined;
};

class FakeChat implements TodosLink {
  takesTodos = false;
  takesTodoNames = false;
  takesTaskCardOps = false;
  todos: TodosFrame | undefined;
  open = false;
  sent: Sent[] = [];
  readonly #subs = new Set<() => void>();
  readonly #heard = new Set<(event: TodosEvent) => void>();
  getSnapshot = () => ({ isOpen: this.open });
  subscribe = (listener: () => void) => {
    this.#subs.add(listener);
    return () => this.#subs.delete(listener);
  };
  onTodos = (listener: (event: TodosEvent) => void) => {
    this.#heard.add(listener);
    return () => this.#heard.delete(listener);
  };
  setTodo = (opId: string, id: string, done: boolean, via: "hand" | "chat") => {
    this.sent.push({ opId, op: "set", id, done, via });
    return true;
  };
  orderTodos = (opId: string, keys: readonly string[]) => {
    this.sent.push({ opId, op: "order", keys });
    return true;
  };
  renameTodo = (opId: string, id: string, name: string | undefined) => {
    this.sent.push({ opId, op: "rename", id, name });
    return true;
  };
  removeTodo = (opId: string, id: string) => {
    this.sent.push({ opId, op: "remove", id });
    return true;
  };
  welcome(minor: number, silent = false) {
    this.open = true;
    this.takesTaskCardOps = silent;
    this.takesTodos = minor >= 27;
    this.takesTodoNames = minor >= 46;
    for (const each of this.#subs) each();
  }
  close() {
    this.open = false;
    this.takesTodos = false;
    this.takesTodoNames = false;
    this.takesTaskCardOps = false;
    this.todos = undefined;
    for (const each of this.#subs) each();
    this.#say({ kind: "todos" });
  }
  list(next: TodosFrame) {
    this.todos = next;
    this.#say({ kind: "todos" });
  }
  answer(opId: string, outcome: "done" | "refused" | "offline" | "unsupported", code?: string) {
    this.#say({ kind: "todo_result", opId, outcome, ...(code === undefined ? {} : { code }) });
  }
  #say(event: TodosEvent) {
    for (const each of this.#heard) each(event);
  }
}

function world(silent = false, removed: (id: string) => void = () => {}) {
  let n = 0;
  const timers: { run: () => void; ms: number }[] = [];
  const live = new LiveTodos({
    newId: () => `op${++n}`,
    now: () => 1000,
    removed,
    setTimer: (run, ms) => {
      const timer = { run, ms };
      timers.push(timer);
      return timer;
    },
    clearTimer: (timer) => timers.splice(timers.indexOf(timer as never), 1),
  });
  const chat = new FakeChat();
  live.link(chat);
  chat.welcome(27, silent);
  chat.list(frame());
  return { live, chat, timers };
}

const stateOf = (live: LiveTodos, id: string) => live.read()?.items.find((item) => item.id === id)?.state;

describe("the list", () => {
  it("is none until the first list comes, and none from a Sylo older than the list", () => {
    const chat = new FakeChat();
    const live = new LiveTodos({ newId: () => "x", now: () => 0 });
    live.link(chat);
    chat.welcome(26);
    expect(live.read()).toBeNull();
    expect(live.set(A, true, "hand")).toBe(false);
    expect(chat.sent).toEqual([]);
    chat.welcome(27);
    chat.list(frame());
    expect(live.read()?.items).toHaveLength(3);
    expect(live.read()?.order).toEqual([`t:${A}`, `t:${B}`]);
  });

  it("is let go on unlink, so one account's list is never shown under another's", () => {
    const { live, chat } = world();
    live.unlink(chat);
    expect(live.read()).toBeNull();
  });

  it("keeps the list on screen while the connection comes back", () => {
    const { live, chat } = world();
    chat.close();
    expect(live.read()?.items).toHaveLength(3);
  });
});

describe("a tick", () => {
  it("shows at once, is sent as a set, and stays once your Sylo says so", () => {
    const { live, chat } = world();
    expect(live.set(B, true, "hand")).toBe(true);
    expect(stateOf(live, B)).toBe("done");
    expect(chat.sent).toEqual([{ opId: "op1", op: "set", id: B, done: true, via: "hand" }]);
    chat.list(frame({ items: items().map((item) => (item.id === B ? { ...item, state: "done" as const, doneAt: 5, by: "hand" as const } : item)) }));
    chat.answer("op1", "done");
    expect(stateOf(live, B)).toBe("done");
    expect(live.read()?.items.find((item) => item.id === B)?.doneAt).toBe(5);
  });

  it("is taken back when your Sylo refuses it", () => {
    const { live, chat } = world();
    live.set(B, true, "hand");
    chat.answer("op1", "refused", "unknown");
    expect(stateOf(live, B)).toBe("todo");
    expect(chat.sent).toHaveLength(1);
  });

  it("ticks a parent's subtasks with it at once, and sends only the parent, as your Sylo ticks them", () => {
    const { live, chat } = world();
    live.set(A, true, "hand");
    expect(stateOf(live, KID)).toBe("done");
    chat.answer("op1", "done");
    expect(chat.sent.map((each) => [each.id, each.done, each.via])).toEqual([[A, true, "hand"]]);
  });

  it("sends only the parent when it is ticked back, as your Sylo reopens the subtasks with it", () => {
    const { live, chat } = world();
    chat.list(
      frame({ items: items().map((item) => (item.id === A || item.id === KID ? { ...item, state: "done" as const, doneAt: 5, by: "hand" as const } : item)) }),
    );
    live.set(A, false, "hand");
    expect(stateOf(live, KID)).toBe("todo");
    chat.answer("op1", "done");
    expect(chat.sent.map((each) => each.id)).toEqual([A]);
  });

  it("is not sent when it changes nothing", () => {
    const { live, chat } = world();
    expect(live.set(B, false, "hand")).toBe(false);
    expect(chat.sent).toEqual([]);
  });

  it("goes one at a time, in the order made", () => {
    const { live, chat } = world();
    live.set(B, true, "hand");
    live.set(B, false, "hand");
    expect(chat.sent.map((each) => each.opId)).toEqual(["op1"]);
    expect(stateOf(live, B)).toBe("todo");
    chat.answer("op1", "done");
    expect(chat.sent.map((each) => [each.opId, each.done])).toEqual([
      ["op1", true],
      ["op2", false],
    ]);
  });

  it("is sent again under its id after a busy answer, once the wait is over, and the next waits behind it", () => {
    const { live, chat, timers } = world();
    live.set(B, true, "hand");
    live.set(A, true, "hand");
    chat.answer("op1", "refused", "busy");
    expect(timers.map((each) => each.ms)).toEqual([RETRY_MS]);
    expect(stateOf(live, B)).toBe("done");
    timers[0]?.run();
    expect(chat.sent.map((each) => each.opId)).toEqual(["op1", "op1"]);
    chat.answer("op1", "done");
    expect(chat.sent.map((each) => each.opId)).toEqual(["op1", "op1", "op2"]);
  });

  it("waits for the next connection when the first was lost, then is sent again", () => {
    const { live, chat } = world();
    live.set(B, true, "hand");
    chat.close();
    chat.answer("op1", "offline");
    expect(stateOf(live, B)).toBe("done");
    chat.welcome(27);
    chat.list(frame());
    expect(chat.sent.map((each) => each.opId)).toEqual(["op1", "op1"]);
  });

  it("made while the connection is down is sent when it opens", () => {
    const { live, chat } = world();
    chat.close();
    live.set(B, true, "hand");
    expect(chat.sent).toEqual([]);
    expect(stateOf(live, B)).toBe("done");
    chat.welcome(27);
    expect(chat.sent.map((each) => each.opId)).toEqual(["op1"]);
  });
});

describe("a move", () => {
  it("shows at once and is sent as the whole order", () => {
    const { live, chat } = world();
    live.order([`t:${B}`, `t:${A}`]);
    expect(live.read()?.order).toEqual([`t:${B}`, `t:${A}`]);
    expect(chat.sent).toEqual([{ opId: "op1", op: "order", keys: [`t:${B}`, `t:${A}`] }]);
    chat.answer("op1", "refused", "unavailable");
    expect(live.read()?.order).toEqual([`t:${A}`, `t:${B}`]);
  });
});

describe("a rename", () => {
  const nameOf = (live: LiveTodos, id: string) => live.read()?.items.find((item) => item.id === id)?.name;

  it("shows at once, is sent as a rename with its name, and is taken back when your Sylo refuses it", () => {
    const { live, chat } = world();
    chat.welcome(46);
    expect(live.canRename()).toBe(true);
    expect(live.rename(B, "My memory")).toBe(true);
    expect(nameOf(live, B)).toBe("My memory");
    expect(chat.sent).toEqual([{ opId: "op1", op: "rename", id: B, name: "My memory" }]);
    chat.answer("op1", "refused", "unavailable");
    expect(nameOf(live, B)).toBeUndefined();
  });

  it("stays once your Sylo's list says so, and taking the name back is its own op", () => {
    const { live, chat } = world();
    chat.welcome(46);
    live.rename(B, "My memory");
    chat.list(frame({ items: items().map((item) => (item.id === B ? { ...item, name: "My memory" } : item)) }));
    chat.answer("op1", "done");
    expect(nameOf(live, B)).toBe("My memory");
    expect(live.rename(B, undefined)).toBe(true);
    expect(nameOf(live, B)).toBeUndefined();
    expect(chat.sent.at(-1)).toEqual({ opId: "op2", op: "rename", id: B, name: undefined });
  });

  it("is not offered to a Sylo older than names, and does nothing there", () => {
    const { live, chat } = world();
    expect(live.canRename()).toBe(false);
    expect(live.rename(B, "x")).toBe(false);
    expect(chat.sent).toEqual([]);
  });

  it("changes nothing for the name it already has, or a to-do that is not there", () => {
    const { live, chat } = world();
    chat.welcome(46);
    expect(live.rename(B, undefined)).toBe(false);
    expect(live.rename("t-zzzzzzzzzz", "x")).toBe(false);
    expect(chat.sent).toEqual([]);
  });
});

describe("Undo on the card that added a to-do", () => {
  it("sends the remove op naming the item and no message, shows it gone at once, and tells the cards once your Sylo has taken it off", () => {
    const gone: string[] = [];
    const { live, chat } = world(true, (id) => gone.push(id));
    expect(live.remove(B)).toBe(true);
    expect(chat.sent).toEqual([{ opId: "op1", op: "remove", id: B }]);
    expect(live.read()?.items.map((item) => item.id)).toEqual([A, KID]);
    expect(live.read()?.order).toEqual([`t:${A}`]);
    expect(gone).toEqual([]);
    chat.answer("op1", "done");
    expect(gone).toEqual([B]);
  });

  it("does nothing on a connection that cannot do it silently: no op, nothing laid over the list, no card told", () => {
    const gone: string[] = [];
    const { live, chat } = world(false, (id) => gone.push(id));
    expect(live.canRemove()).toBe(false);
    expect(live.remove(B)).toBe(false);
    expect(chat.sent).toEqual([]);
    expect(live.read()?.items).toHaveLength(3);
    expect(gone).toEqual([]);
  });

  it("puts the item back and tells no card when your Sylo refuses it", () => {
    const gone: string[] = [];
    const { live, chat } = world(true, (id) => gone.push(id));
    live.remove(B);
    chat.answer("op1", "refused", "unknown");
    expect(live.read()?.items.map((item) => item.id)).toEqual([A, KID, B]);
    expect(gone).toEqual([]);
  });
});

describe("what your Sylo does by itself", () => {
  it("shows a to-do a fact finished, with the time and the way it came", () => {
    const { live, chat } = world();
    chat.list(frame({ items: items().map((item) => (item.id === B ? { ...item, state: "done" as const, doneAt: 9, by: "fact" as const } : item)) }));
    expect(live.read()?.items.find((item) => item.id === B)).toMatchObject({ state: "done", doneAt: 9, by: "fact" });
  });
});
