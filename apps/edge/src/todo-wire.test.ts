// The person's to-do list on the wire (client protocol, rules 347 to 358): the frame and the op's own logic, then end to end in workerd on a
// dev user's own Durable Object. A device of minor 27 gets `todos` in its sync, already seeded, and after each change; it ticks an item or
// puts the section in an order, each answered on its own connection; a device of minor 26 gets none of it; a list that can't be read is
// never sent and refuses the op; and what your Sylo sees done completes its starter with no device asking.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { encodeServerFrame, OWN_SPEECH } from "@sylo/protocol/client/codec";
import { PROTOCOL_MINOR, type ServerFrame, TODO_NAME_MINOR, TODOS_MINOR, type TodoOpFrame, type TodosFrame } from "@sylo/protocol/client/frames";
import { MAX_TODO_ORDER, MAX_TODO_TITLE } from "@sylo/protocol/client/todos";
import { describe, expect, it, vi } from "vitest";
import { Allowance, NOTE_OPS_A_MINUTE } from "./notes.ts";
import { PlainStore } from "./plain-store.ts";
import { SealedStoreLocked } from "./sealed-store.ts";
import { SERVER_VERSION, syloStub } from "./sylo.ts";
import { connect, type Device } from "./test-device.ts";
import { emptyList, grown, type TodoList, type TodoStore, type TodoUpdate } from "./todo-list.ts";
import { type TodoHandChange, TodoWire, type TodoWireHost, todosFrame } from "./todo-wire.ts";
import { offeredStarters, Todos, todoSources } from "./todos.ts";

const AT = Date.UTC(2026, 10, 1, 12, 0, 0);
const offered = offeredStarters(todoSources());

function todosIn(frames: readonly ServerFrame[]): TodosFrame[] {
  return frames.flatMap((frame) => (frame.type === "todos" ? [frame] : []));
}

function resultOf(frames: readonly ServerFrame[], opId: string): ServerFrame | undefined {
  return frames.find((frame) => frame.type === "todo_result" && frame.opId === opId);
}

function itemOf(frame: TodosFrame | undefined, starter: string) {
  const found = frame?.items.find((item) => item.starter === starter);
  if (found === undefined) {
    throw new Error(`no ${starter} in the list`);
  }
  return found;
}

describe("the frame and the op's logic", () => {
  it("carries the record's id of an item made from a contact's card, which only a connection that speaks `requests` is told, and a rename keeps it", async () => {
    const card = "AAAAAAAAAAAAAAAAAAAAAA";
    const store = memory();
    store.held = { ...listOf(), items: [{ id: "t-dddddddddd", title: "A contact's request", addedAt: AT, state: "todo", request: card }], order: [] };
    expect(todosFrame(store.held, offered).items).toEqual([{ id: "t-dddddddddd", title: "A contact's request", addedAt: AT, state: "todo", request: card }]);
    const wire = new TodoWire(hostOf(store));
    await wire.op({} as WebSocket, { type: "todo_op", opId: "op-1", op: "rename", id: "t-dddddddddd", name: "Call back" } as unknown as TodoOpFrame);
    expect(store.held?.items).toMatchObject([{ title: "A contact's request", name: "Call back", request: card }]);
    const wireFor = (caps: ReadonlySet<string>) => encodeServerFrame(todosFrame(store.held as TodoList, offered), { minor: PROTOCOL_MINOR, caps });
    expect(wireFor(OWN_SPEECH.caps)).toContain(card);
    expect(wireFor(new Set([...OWN_SPEECH.caps].filter((cap) => cap !== "requests")))).not.toContain(card);
  });

  it("goes without the names when the records' ids beside them pass the frame's size, so a connection that reads both still syncs", () => {
    const long = "\u3042".repeat(MAX_TODO_TITLE);
    const id = (n: number) => `t-${[...n.toString(8).padStart(10, "0")].map((digit) => "abcdefgh"[Number(digit)]).join("")}`;
    const order = Array.from({ length: MAX_TODO_ORDER }, (_, n) => `r:${"r".repeat(60)}${String(n).padStart(4, "0")}`);
    const list = (named: number): TodoList => ({
      ...emptyList(),
      items: Array.from({ length: 200 }, (_, n) => ({
        id: id(n),
        ...(n % 2 === 0 ? { title: long } : { title: "A contact's request", request: "A".repeat(22) }),
        addedAt: AT,
        state: "todo" as const,
        ...(n < named ? { name: long } : {}),
      })),
      order,
    });
    for (let named = 0; named <= 200; named += 1) {
      expect(() => encodeServerFrame(todosFrame(list(named), offered), OWN_SPEECH), `${named} named`).not.toThrow();
    }
  });

  it("says every item in the order added without anything a newer version wrote, the order, and what is offered", () => {
    const list: TodoList = {
      version: 3,
      seededAt: AT,
      catalog: 1,
      items: [
        { id: "t-aaaaaaaaaa", starter: "connect", addedAt: AT, state: "todo", rest: { glitter: 1 } },
        { id: "t-bbbbbbbbbb", starter: "connect-email", parent: "t-aaaaaaaaaa", addedAt: AT, state: "done", doneAt: AT + 1, by: "fact" },
      ],
      order: ["t:t-aaaaaaaaaa", "r:keep"],
      rest: { future: 1 },
    };
    expect(todosFrame(list, offered)).toEqual({
      type: "todos",
      items: [
        { id: "t-aaaaaaaaaa", starter: "connect", addedAt: AT, state: "todo" },
        { id: "t-bbbbbbbbbb", starter: "connect-email", parent: "t-aaaaaaaaaa", addedAt: AT, state: "done", doneAt: AT + 1, by: "fact" },
      ],
      order: ["t:t-aaaaaaaaaa", "r:keep"],
      offered,
    });
  });

  it("carries the person's name for an item, on a starter or a title, and keeps it out of nothing", () => {
    const list: TodoList = {
      ...emptyList(),
      items: [
        { id: "t-aaaaaaaaaa", starter: "connect", name: "Email", addedAt: AT, state: "todo" },
        { id: "t-bbbbbbbbbb", title: "Water", name: "Plants", addedAt: AT, state: "todo", reopenedAt: 5, rest: { glitter: 1 } },
      ],
    };
    expect(todosFrame(list, offered).items).toEqual([
      { id: "t-aaaaaaaaaa", starter: "connect", name: "Email", addedAt: AT, state: "todo" },
      { id: "t-bbbbbbbbbb", title: "Water", name: "Plants", addedAt: AT, state: "todo" },
    ]);
  });

  it("tells every connection a change once, and nothing of a change they wouldn't read", () => {
    const told: ServerFrame[] = [];
    const wire = new TodoWire(hostOf(memory(), { broadcast: (frame) => told.push(frame) }));
    const list: TodoList = { ...emptyList(), items: [{ id: "t-aaaaaaaaaa", starter: "named", addedAt: AT, state: "todo" }] };
    wire.told(list);
    wire.told({ ...list, version: 9, seededAt: AT, rest: { more: 1 } });
    wire.told({ ...list, order: ["t:t-aaaaaaaaaa"] });
    expect(told.map((frame) => frame.type === "todos" && frame.order.length)).toEqual([0, 1]);
  });
});

function memory(): TodoStore & { held: TodoList | undefined; mode: "kept" | "unreadable" | "locked" | "broken" } {
  const store = {
    held: undefined as TodoList | undefined,
    mode: "kept" as "kept" | "unreadable" | "locked" | "broken",
    get() {
      return store.held === undefined ? Promise.resolve({ state: "default" as const }) : Promise.resolve({ state: "set" as const, list: store.held });
    },
    update(apply: (list: TodoList) => TodoList | undefined): TodoUpdate {
      switch (store.mode) {
        case "unreadable":
          return { outcome: "unavailable", version: 1 };
        case "locked":
          throw new SealedStoreLocked();
        case "broken":
          throw new TypeError("expected a blob column");
        case "kept": {
          const before = store.held ?? emptyList();
          const after = apply(before);
          if (after !== undefined && grown(before, after) === undefined) {
            store.held = { ...after, version: before.version + 1 };
          }
          return { outcome: "done", list: store.held ?? before, changed: after !== undefined };
        }
      }
    },
  };
  return store;
}

function hostOf(store: TodoStore, more: Partial<TodoWireHost> = {}): TodoWireHost {
  const desk = new Todos({
    todos: store,
    now: () => AT,
    ready: () => true,
    serialize: (task) => task(),
    sources: todoSources(),
    status: () => Promise.reject(new Error("unused")),
    newId: () => "t-unusedunus",
    changed: () => undefined,
    failed: (error) => {
      throw error;
    },
    log: () => undefined,
  });
  return {
    todos: store,
    desk,
    sources: todoSources(),
    now: () => AT,
    ready: () => true,
    ops: new Allowance(NOTE_OPS_A_MINUTE),
    broadcast: () => undefined,
    sendTo: () => undefined,
    rekey: () => undefined,
    failed: (error) => {
      throw error;
    },
    log: () => undefined,
    ...more,
  };
}

const listOf = (): TodoList => ({
  version: 1,
  seededAt: AT,
  catalog: 1,
  items: [
    { id: "t-aaaaaaaaaa", starter: "connect", addedAt: AT, state: "todo" },
    { id: "t-bbbbbbbbbb", starter: "connect-email", parent: "t-aaaaaaaaaa", addedAt: AT, state: "todo" },
    { id: "t-cccccccccc", starter: "named", addedAt: AT, state: "todo" },
  ],
  order: ["t:t-aaaaaaaaaa", "t:t-cccccccccc"],
  rest: {},
});

describe("the op, answered", () => {
  it("answers each code in rule 353's order, and says no id in a log line, an answer or a failure", async () => {
    const lines: string[] = [];
    const answers: ServerFrame[] = [];
    const failures: unknown[] = [];
    const store = memory();
    store.held = listOf();
    let ready = true;
    const wire = new TodoWire(
      hostOf(store, {
        ready: () => ready,
        sendTo: (_socket, frame) => answers.push(frame),
        failed: (error) => failures.push(error),
        log: (event, fields) => lines.push(JSON.stringify({ event, ...fields })),
      }),
    );
    const socket = {} as WebSocket;
    const set = (opId: string, id: string, done = true) => wire.op(socket, { type: "todo_op", opId, op: "set", id, done, via: "hand" });
    await set("op-1", "t-cccccccccc");
    await set("op-2", "t-cccccccccc");
    await set("op-3", "t-zzzzzzzzzz");
    await wire.op(socket, { type: "todo_op", opId: "op-4", op: "order", keys: ["t:t-cccccccccc", "t:t-aaaaaaaaaa", "t:t-gone222222", "t:t-bbbbbbbbbb"] });
    for (const mode of ["unreadable", "locked", "broken"] as const) {
      store.mode = mode;
      await set(`op-${mode}`, "t-cccccccccc");
    }
    store.mode = "kept";
    ready = false;
    await set("op-no-keys", "t-cccccccccc");
    ready = true;
    expect(store.held?.items.find((item) => item.id === "t-cccccccccc")).toMatchObject({ state: "done", doneAt: AT, by: "hand" });
    // The order keeps only the keys of top-level items, in the order the person put them.
    expect(store.held?.order).toEqual(["t:t-cccccccccc", "t:t-aaaaaaaaaa"]);
    const codes = answers.map((frame) => (frame.type === "todo_result" ? (frame.code ?? frame.outcome) : "?"));
    expect(codes).toEqual(["done", "done", "unknown", "done", "unavailable", "no_keys", "refused", "no_keys"]);
    expect(failures).toHaveLength(1);
    for (const line of [...lines, ...answers.map((frame) => JSON.stringify(frame)), ...failures.map((error) => String(error))]) {
      expect(line).not.toMatch(/t-[a-z2-7]{10}|connect|named/);
    }
  });

  it("renames an item, takes the name back, and does neither twice (rules 612 and 614)", async () => {
    const store = memory();
    store.held = listOf();
    const told: ServerFrame[] = [];
    const answers: ServerFrame[] = [];
    const wire = new TodoWire(hostOf(store, { broadcast: (frame) => told.push(frame), sendTo: (_socket, frame) => answers.push(frame) }));
    const socket = {} as WebSocket;
    const rename = (opId: string, id: string, name?: string) =>
      wire.op(socket, { type: "todo_op", opId, op: "rename", id, ...(name === undefined ? {} : { name }) });
    const nameOf = () => store.held?.items.find((item) => item.id === "t-cccccccccc")?.name;
    await rename("op-1", "t-cccccccccc", "Say my name");
    expect(nameOf()).toBe("Say my name");
    expect(store.held?.items.find((item) => item.id === "t-cccccccccc")).toMatchObject({ starter: "named", state: "todo" });
    expect(told.map((frame) => frame.type === "todos" && frame.items.find((item) => item.id === "t-cccccccccc")?.name)).toEqual(["Say my name"]);
    // The same name again changes nothing, and tells nobody.
    const version = store.held?.version;
    await rename("op-2", "t-cccccccccc", "Say my name");
    expect(store.held?.version).toBe(version);
    expect(told).toHaveLength(1);
    await rename("op-3", "t-cccccccccc", "Another");
    expect(nameOf()).toBe("Another");
    await rename("op-4", "t-cccccccccc");
    expect(nameOf()).toBeUndefined();
    expect(Object.hasOwn(store.held?.items.find((item) => item.id === "t-cccccccccc") ?? {}, "name")).toBe(false);
    // Taking back what is not there changes nothing; an item the list doesn't hold is unknown.
    const before = store.held?.version;
    await rename("op-5", "t-cccccccccc");
    expect(store.held?.version).toBe(before);
    await rename("op-6", "t-zzzzzzzzzz", "Nope");
    expect(answers.map((frame) => (frame.type === "todo_result" ? (frame.code ?? frame.outcome) : "?"))).toEqual([
      "done",
      "done",
      "done",
      "done",
      "done",
      "unknown",
    ]);
    expect(told).toHaveLength(3);
  });

  it("removes a to-do a card added: kept sealed and told to nobody, answered done again, unknown for a starter or an item the list doesn't hold", async () => {
    const store = memory();
    store.held = {
      ...listOf(),
      items: [...listOf().items, { id: "t-dddddddddd", title: "Buy oat milk", addedAt: AT, state: "todo" }],
    };
    const told: ServerFrame[] = [];
    const answers: ServerFrame[] = [];
    const wire = new TodoWire(hostOf(store, { broadcast: (frame) => told.push(frame), sendTo: (_socket, frame) => answers.push(frame) }));
    const socket = {} as WebSocket;
    const remove = (opId: string, id: string) => wire.op(socket, { type: "todo_op", opId, op: "remove", id });
    await remove("op-1", "t-dddddddddd");
    expect(store.held?.items.find((item) => item.id === "t-dddddddddd")?.removedAt).toBe(AT);
    expect(told.flatMap((frame) => (frame.type === "todos" ? frame.items.map((item) => item.id) : []))).not.toContain("t-dddddddddd");
    const version = store.held?.version;
    await remove("op-2", "t-dddddddddd");
    expect(store.held?.version).toBe(version);
    await remove("op-3", "t-aaaaaaaaaa");
    await remove("op-4", "t-zzzzzzzzzz");
    expect(answers.map((frame) => (frame.type === "todo_result" ? (frame.code ?? frame.outcome) : "?"))).toEqual(["done", "done", "unknown", "unknown"]);
    expect(store.held?.items.find((item) => item.id === "t-aaaaaaaaaa")?.removedAt).toBeUndefined();
  });

  it("renames a title the person wrote and a child, and moves no tick", async () => {
    const store = memory();
    store.held = {
      ...listOf(),
      items: [...listOf().items, { id: "t-dddddddddd", title: "Water the plants", addedAt: AT, state: "done", doneAt: AT, by: "hand" }],
    };
    const wire = new TodoWire(hostOf(store));
    const socket = {} as WebSocket;
    await wire.op(socket, { type: "todo_op", opId: "op-1", op: "rename", id: "t-dddddddddd", name: "Plants" });
    await wire.op(socket, { type: "todo_op", opId: "op-2", op: "rename", id: "t-bbbbbbbbbb", name: "Email" });
    expect(store.held?.items.map((item) => [item.name, item.state])).toEqual([
      [undefined, "todo"],
      ["Email", "todo"],
      [undefined, "todo"],
      ["Plants", "done"],
    ]);
    expect(store.held?.items[3]).toMatchObject({ title: "Water the plants", doneAt: AT, by: "hand" });
  });

  it("counts a rename against the minute's ops, and logs only its kind, outcome and code, never the name or the id", async () => {
    const store = memory();
    store.held = listOf();
    const lines: string[] = [];
    const answers: ServerFrame[] = [];
    const wire = new TodoWire(
      hostOf(store, {
        ops: new Allowance(1),
        sendTo: (_socket, frame) => answers.push(frame),
        log: (event, fields) => lines.push(JSON.stringify({ event, ...fields })),
      }),
    );
    const socket = {} as WebSocket;
    await wire.op(socket, { type: "todo_op", opId: "op-1", op: "rename", id: "t-cccccccccc", name: "Zebra-crossing secret" });
    await wire.op(socket, { type: "todo_op", opId: "op-2", op: "rename", id: "t-cccccccccc", name: "Zebra-crossing secret two" });
    expect(answers.map((frame) => (frame.type === "todo_result" ? (frame.code ?? frame.outcome) : "?"))).toEqual(["done", "busy"]);
    expect(lines).toEqual(['{"event":"todos.op","op":"rename","outcome":"done"}', '{"event":"todos.op","op":"rename","outcome":"refused","code":"busy"}']);
    expect(lines.join()).not.toMatch(/Zebra|t-[a-z2-7]{10}/);
  });

  it("refuses a rename that would pass the todos frame's size, and writes nothing", async () => {
    const store = memory();
    const long = "\u3042".repeat(120);
    // Titled items of the longest titles fill the frame without a name; the name that doesn't fit is refused.
    const base32 = (n: number) => `t-${[...n.toString(8).padStart(10, "0")].map((digit) => "abcdefgh"[Number(digit)]).join("")}`;
    store.held = {
      ...emptyList(),
      version: 1,
      items: Array.from({ length: 200 }, (_, n) => ({ id: base32(n), title: long, addedAt: AT, state: "todo" as const })),
      order: [],
    };
    const answers: ServerFrame[] = [];
    const wire = new TodoWire(hostOf(store, { ops: new Allowance(1000), sendTo: (_socket, frame) => answers.push(frame) }));
    const socket = {} as WebSocket;
    for (let n = 0; n < 200; n += 1) {
      await wire.op(socket, { type: "todo_op", opId: `op-${n}`, op: "rename", id: base32(n), name: long });
    }
    const codes = answers.map((frame) => (frame.type === "todo_result" ? (frame.code ?? frame.outcome) : "?"));
    expect(codes[0]).toBe("done");
    expect(codes.at(-1)).toBe("refused");
    expect(store.held?.items.filter((item) => item.name !== undefined).length).toBe(codes.filter((code) => code === "done").length);
    expect(() => encodeServerFrame(todosFrame(store.held ?? emptyList(), offered))).not.toThrow();
  });

  it("tells a list that grew past the frame's size without its names, so a sync never fails", async () => {
    const long = "\u3042".repeat(120);
    const base32 = (n: number) => `t-${[...n.toString(8).padStart(10, "0")].map((digit) => "abcdefgh"[Number(digit)]).join("")}`;
    const items = Array.from({ length: 200 }, (_, n) => ({
      id: base32(n),
      title: long,
      name: n < 100 ? long : undefined,
      addedAt: AT,
      state: "todo" as const,
    }));
    const named = items.map(({ name, ...item }) => (name === undefined ? item : { ...item, name }));
    // 400 order keys on top: the frame passes the size with the names and a frame without them still fits.
    const order = Array.from({ length: 400 }, (_, n) => `r:${"r".repeat(60)}${String(n).padStart(4, "0")}`);
    const list = { ...emptyList(), version: 1, items: named, order };
    const frame = todosFrame(list, offered);
    expect(() => encodeServerFrame({ ...frame, items: list.items })).toThrow();
    expect(() => encodeServerFrame(frame)).not.toThrow();
    expect(frame.items.some((item) => item.name !== undefined)).toBe(false);
    // The same list with room left keeps its names.
    const room = todosFrame({ ...list, items: named.slice(0, 20), order: [] }, offered);
    expect(room.items.filter((item) => item.name !== undefined)).toHaveLength(20);
  });

  it("derives a parent on the same write, and reopens a derived one when a child is ticked back", async () => {
    const store = memory();
    store.held = listOf();
    const wire = new TodoWire(hostOf(store));
    const socket = {} as WebSocket;
    await wire.op(socket, { type: "todo_op", opId: "op-1", op: "set", id: "t-bbbbbbbbbb", done: true, via: "chat" });
    expect(store.held?.items.map((item) => [item.state, item.by])).toEqual([
      ["done", "derived"],
      ["done", "chat"],
      ["todo", undefined],
    ]);
    await wire.op(socket, { type: "todo_op", opId: "op-2", op: "set", id: "t-bbbbbbbbbb", done: false, via: "hand" });
    expect(store.held?.items.map((item) => item.state)).toEqual(["todo", "todo", "todo"]);
  });

  it("moves a parent and its children together: ticking the parent ticks them, ticking one back reopens the parent", async () => {
    const store = memory();
    store.held = listOf();
    const wire = new TodoWire(hostOf(store));
    const socket = {} as WebSocket;
    await wire.op(socket, { type: "todo_op", opId: "op-1", op: "set", id: "t-aaaaaaaaaa", done: true, via: "hand" });
    expect(store.held?.items.map((item) => [item.state, item.by])).toEqual([
      ["done", "hand"],
      ["done", "hand"],
      ["todo", undefined],
    ]);
    await wire.op(socket, { type: "todo_op", opId: "op-2", op: "set", id: "t-bbbbbbbbbb", done: false, via: "hand" });
    expect(store.held?.items.map((item) => item.state)).toEqual(["todo", "todo", "todo"]);
  });

  it("leaves a starter the person reopened to do at every later wake, and completes it again by a fact that comes after", async () => {
    const store = memory();
    const told: ServerFrame[] = [];
    const status = {
      named: false,
      looked: false,
      wordsKept: false,
      autonomy: true,
      mail: false,
      calendar: false,
      imported: false,
      routine: false,
      image: false,
      feed: false,
      card: false,
    };
    let now = AT;
    let counter = 0;
    const desk = new Todos({
      todos: store,
      now: () => now,
      ready: () => true,
      serialize: (task) => task(),
      sources: todoSources(),
      status: () => Promise.resolve(status),
      newId: () =>
        `t-${(counter++)
          .toString()
          .padStart(10, "0")
          .replace(/\d/g, (digit) => "abcdefghij"[Number(digit)] ?? "a")}`,
      changed: () => undefined,
      failed: (error) => {
        throw error;
      },
      log: () => undefined,
    });
    const wire = new TodoWire(hostOf(store, { desk, now: () => now, broadcast: (frame) => told.push(frame) }));
    const socket = {} as WebSocket;
    const starter = (name: string) => store.held?.items.find((item) => item.starter === name);
    desk.sweep();
    await desk.settled();
    expect(starter("autonomy")).toMatchObject({ state: "done", by: "already" });
    // Tick the parent by hand, then take it back: the settings it holds are reopened with it.
    now += 10;
    const setup = starter("setup")?.id ?? "";
    await wire.op(socket, { type: "todo_op", opId: "op-1", op: "set", id: setup, done: true, via: "hand" });
    expect(starter("kept-words")).toMatchObject({ state: "done", by: "hand" });
    now += 10;
    await wire.op(socket, { type: "todo_op", opId: "op-2", op: "set", id: setup, done: false, via: "hand" });
    expect(starter("autonomy")).toMatchObject({ state: "todo", reopenedAt: now });
    // Later wakes find the level still chosen: it stays open.
    for (const _wake of [1, 2]) {
      now += 10;
      desk.sweep();
      await desk.settled();
    }
    expect(starter("autonomy")?.state).toBe("todo");
    expect(starter("setup")?.state).toBe("todo");
    // A device is never told of the mark.
    expect(JSON.stringify(told)).not.toContain("reopenedAt");
    // The person chooses a level again: a fact after the reopen completes it, and the mark goes.
    now += 10;
    desk.saw({ fact: "autonomy_set" });
    await desk.settled();
    expect(starter("autonomy")).toEqual({
      id: starter("autonomy")?.id,
      starter: "autonomy",
      parent: setup,
      addedAt: AT,
      state: "done",
      doneAt: now,
      by: "fact",
    });
  });

  it("leaves a parent done when the child ticked back is one shown before its feature is there", async () => {
    const store = memory();
    store.held = {
      ...listOf(),
      items: [
        { id: "t-aaaaaaaaaa", starter: "connect", addedAt: AT, state: "todo" },
        { id: "t-bbbbbbbbbb", starter: "connect-email", parent: "t-aaaaaaaaaa", addedAt: AT, state: "todo" },
        { id: "t-cccccccccc", starter: "connect-calendar", parent: "t-aaaaaaaaaa", addedAt: AT, state: "todo" },
      ],
      order: ["t:t-aaaaaaaaaa"],
    };
    const wire = new TodoWire(hostOf(store));
    const socket = {} as WebSocket;
    await wire.op(socket, { type: "todo_op", opId: "op-1", op: "set", id: "t-aaaaaaaaaa", done: true, via: "hand" });
    await wire.op(socket, { type: "todo_op", opId: "op-2", op: "set", id: "t-cccccccccc", done: false, via: "hand" });
    expect(store.held?.items.map((item) => [item.state, item.by])).toEqual([
      ["done", "hand"],
      ["done", "hand"],
      ["todo", undefined],
    ]);
    await wire.op(socket, { type: "todo_op", opId: "op-3", op: "set", id: "t-bbbbbbbbbb", done: false, via: "hand" });
    expect(store.held?.items.map((item) => item.state)).toEqual(["todo", "todo", "todo"]);
  });

  it("counts every op against the minute's ops", async () => {
    const answers: ServerFrame[] = [];
    const store = memory();
    store.held = listOf();
    const wire = new TodoWire(hostOf(store, { sendTo: (_socket, frame) => answers.push(frame) }));
    for (let index = 0; index <= NOTE_OPS_A_MINUTE; index += 1) {
      await wire.op({} as WebSocket, { type: "todo_op", opId: `op-${index}`, op: "order", keys: [] });
    }
    expect(answers.at(-1)).toEqual({ type: "todo_result", opId: `op-${NOTE_OPS_A_MINUTE}`, outcome: "refused", code: "busy" });
  });
});

describe("what the Journal is told of a change by hand", () => {
  const chatList = (): TodoList => ({
    ...listOf(),
    items: [
      ...listOf().items,
      { id: "t-dddddddddd", title: "Water the plants", addedAt: AT, state: "todo", source: { app: "chat", by: "person", seq: 3 } },
      { id: "t-eeeeeeeeee", title: "Book the ferry", addedAt: AT, state: "todo", source: { app: "chat", by: "person", seq: 5 } },
    ],
  });

  async function carried(ops: readonly TodoOpFrame[], more: Partial<TodoWireHost> = {}) {
    const store = memory();
    store.held = chatList();
    const told: TodoHandChange[] = [];
    const answers: ServerFrame[] = [];
    const wire = new TodoWire(hostOf(store, { sendTo: (_socket, frame) => answers.push(frame), handChanged: (change) => told.push(change), ...more }));
    for (const op of ops) {
      await wire.op({} as WebSocket, op);
    }
    return { told, answers, store };
  }

  it("tells a tick, a put-back and a rename of the one item the frame names, and nothing of a repeat", async () => {
    const { told } = await carried([
      { type: "todo_op", opId: "a", op: "set", id: "t-dddddddddd", done: true, via: "hand" },
      { type: "todo_op", opId: "b", op: "set", id: "t-dddddddddd", done: true, via: "hand" },
      { type: "todo_op", opId: "c", op: "set", id: "t-dddddddddd", done: false, via: "hand" },
      { type: "todo_op", opId: "d", op: "rename", id: "t-eeeeeeeeee", name: "Ferry tickets" },
      { type: "todo_op", opId: "e", op: "rename", id: "t-eeeeeeeeee", name: "Ferry tickets" },
      { type: "todo_op", opId: "f", op: "rename", id: "t-eeeeeeeeee" },
    ]);
    expect(told.map((change) => change.act)).toEqual(["done", "undone", "renamed", "renamed"]);
    expect(told[0]).toMatchObject({ before: { state: "todo" }, after: { id: "t-dddddddddd", state: "done" }, at: AT });
    expect(told[2]).toMatchObject({ before: { title: "Book the ferry" }, after: { name: "Ferry tickets" } });
    expect(told[3]).toMatchObject({ before: { name: "Ferry tickets" }, after: { title: "Book the ferry" } });
  });

  it("tells nothing of an order, of a starter, or of an op that was refused", async () => {
    const { told, answers } = await carried([
      { type: "todo_op", opId: "a", op: "order", keys: ["t:t-dddddddddd"] },
      { type: "todo_op", opId: "b", op: "set", id: "t-cccccccccc", done: true, via: "hand" },
      { type: "todo_op", opId: "c", op: "rename", id: "t-cccccccccc", name: "Say my name" },
      { type: "todo_op", opId: "d", op: "set", id: "t-zzzzzzzzzz", done: true, via: "hand" },
    ]);
    expect(told).toEqual([]);
    expect(answers.map((frame) => (frame.type === "todo_result" ? (frame.code ?? frame.outcome) : "?"))).toEqual(["done", "done", "done", "unknown"]);
  });

  it("tells it after the answer's own write, and a journal that throws changes nothing the device is answered", async () => {
    const failures: unknown[] = [];
    const order: string[] = [];
    const { store } = await carried([{ type: "todo_op", opId: "a", op: "set", id: "t-dddddddddd", done: true, via: "hand" }], {
      sendTo: (_socket, frame) => order.push(frame.type),
      failed: (error) => failures.push(error),
      handChanged: () => {
        order.push("journal");
        throw new Error("the journal is down");
      },
    });
    // The list was written and the answer sent as for any tick; the journal's failure is for the error tracker alone.
    expect(order).toEqual(["journal", "todo_result"]);
    expect(failures).toHaveLength(1);
    expect(store.held?.items.find((item) => item.id === "t-dddddddddd")).toMatchObject({ state: "done", by: "hand" });
  });
});

describe("on the wire", () => {
  /** A device of `minor`, connected and synced, with what its sync held. */
  async function joined(userId: string, minor = TODOS_MINOR): Promise<{ readonly device: Device; readonly sync: ServerFrame[] }> {
    const device = await connect(userId);
    device.send({ type: "hello", minor, afterSeq: 0, client: "test/1.0" });
    return { device, sync: await device.drain() };
  }

  async function listIn(userId: string): Promise<TodoList | undefined> {
    return runInDurableObject(syloStub(env, userId), async (_instance, state) => {
      const read = await new PlainStore(state.storage, "local").todos.get();
      return read.state === "set" ? read.list : undefined;
    });
  }

  it("syncs the seeded list to a device of minor 27, nothing done, after the devices, and none to a device of 26", async () => {
    const userId = `todos-sync-${crypto.randomUUID()}`;
    const first = await joined(userId);
    const [seen] = todosIn(first.sync);
    // The seed is written as the object wakes: the first sync may hold it empty, in which case it follows.
    const list = seen !== undefined && seen.items.length > 0 ? seen : todosIn(await first.device.drain()).at(-1);
    expect(list?.offered).toEqual(offered);
    expect(list?.items.map((item) => item.starter)).toEqual([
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
    expect(list?.items.every((item) => item.state === "todo")).toBe(true);
    const types = first.sync.map((frame) => frame.type);
    if (seen !== undefined) {
      expect(types.indexOf("todos")).toBeGreaterThan(types.indexOf("stickers"));
    }
    const older = await joined(userId, TODOS_MINOR - 1);
    expect(todosIn(older.sync)).toEqual([]);
  });

  it("ticks an item, tells every device of minor 27 before answering, and does it once however often it is sent", async () => {
    const userId = `todos-tick-${crypto.randomUUID()}`;
    const { device } = await joined(userId);
    await device.drain();
    const other = await joined(userId);
    const older = await joined(userId, TODOS_MINOR - 1);
    const named = itemOf(todosIn(other.sync).at(-1), "named");
    device.send({ type: "todo_op", opId: "op-1", op: "set", id: named.id, done: true, via: "hand" });
    const ticked = await device.drain();
    expect(ticked.map((frame) => frame.type)).toEqual(["todos", "todo_result"]);
    expect(itemOf(todosIn(ticked)[0], "named")).toMatchObject({ state: "done", by: "hand" });
    expect(resultOf(ticked, "op-1")).toEqual({ type: "todo_result", opId: "op-1", outcome: "done" });
    expect(todosIn(await other.device.drain())).toHaveLength(1);
    expect(await older.device.drain()).toEqual([]);
    const firstAt = (await listIn(userId))?.items.find((item) => item.id === named.id)?.doneAt;
    device.send({ type: "todo_op", opId: "op-1", op: "set", id: named.id, done: true, via: "chat" });
    expect(await device.drain()).toEqual([{ type: "todo_result", opId: "op-1", outcome: "done" }]);
    expect((await listIn(userId))?.items.find((item) => item.id === named.id)).toMatchObject({ doneAt: firstAt, by: "hand" });
    device.send({ type: "todo_op", opId: "op-2", op: "set", id: "t-zzzzzzzzzz", done: true, via: "hand" });
    expect(await device.drain()).toEqual([{ type: "todo_result", opId: "op-2", outcome: "refused", code: "unknown" }]);
  });

  it("puts the section in an order, dropping keys that match nothing, and tells every device", async () => {
    const userId = `todos-order-${crypto.randomUUID()}`;
    const { device, sync } = await joined(userId);
    const list = todosIn(sync).at(-1) ?? todosIn(await device.drain()).at(-1);
    const tops = list?.items.filter((item) => item.parent === undefined).map((item) => `t:${item.id}`) ?? [];
    const wanted = [...tops].reverse();
    device.send({ type: "todo_op", opId: "op-1", op: "order", keys: [...wanted, "t:t-zzzzzzzzzz", "r:some-routine"] });
    const answered = await device.drain();
    expect(todosIn(answered)[0]?.order).toEqual([...wanted, "r:some-routine"]);
    expect(resultOf(answered, "op-1")).toEqual({ type: "todo_result", opId: "op-1", outcome: "done" });
  });

  it("completes a starter when your Sylo sees the outcome, tells every device, and never marks it as asked for", async () => {
    const userId = `todos-fact-${crypto.randomUUID()}`;
    const { device } = await joined(userId);
    await device.drain();
    device.send({ type: "profile", name: "Pip", character: "hedgehog" });
    const told = await device.drain();
    await vi.waitFor(async () => {
      const list = await listIn(userId);
      expect(list?.items.find((item) => item.starter === "named")).toMatchObject({ state: "done" });
    });
    const list = await listIn(userId);
    expect(list?.items.find((item) => item.starter === "named")?.by).toMatch(/^(fact|already)$/);
    expect(list?.items.find((item) => item.starter === "hatched")?.state).toBe("done");
    expect(list?.items.find((item) => item.starter === "brief")?.state).toBe("todo");
    expect(told.length).toBeGreaterThan(0);
  });

  it("leaves a name the person reopened to do when the profile is saved again as it was, and completes it when the name changes", async () => {
    const userId = `todos-reopen-${crypto.randomUUID()}`;
    const { device } = await joined(userId);
    await device.drain();
    device.send({ type: "profile", name: "Pip", character: "hedgehog" });
    await device.drain();
    const state = async (starter: string) => (await listIn(userId))?.items.find((item) => item.starter === starter)?.state;
    await vi.waitFor(async () => expect(await state("named")).toBe("done"));
    const named = (await listIn(userId))?.items.find((item) => item.starter === "named");
    device.send({ type: "todo_op", opId: "op-1", op: "set", id: named?.id ?? "", done: false, via: "hand" });
    await device.drain();
    expect(await state("named")).toBe("todo");
    device.send({ type: "profile", name: "Pip", character: "hedgehog" });
    await device.drain();
    // The op is behind the profile's completion in the object's one order, so its answer says that has run.
    device.send({ type: "todo_op", opId: "op-2", op: "order", keys: [] });
    await device.drain();
    expect(await state("named")).toBe("todo");
    expect(await state("hatched")).toBe("done");
    device.send({ type: "profile", name: "Pop", character: "hedgehog" });
    await device.drain();
    await vi.waitFor(async () => expect(await state("named")).toBe("done"));
  });

  it("renames an item, tells every device of minor 46 the name and a device of 45 the list without it, and survives the object's waking again (rules 611 to 614)", async () => {
    const userId = `todos-rename-${crypto.randomUUID()}`;
    const { device } = await joined(userId, TODO_NAME_MINOR);
    await device.drain();
    const other = await joined(userId, TODO_NAME_MINOR);
    const older = await joined(userId, TODO_NAME_MINOR - 1);
    const named = itemOf(todosIn(other.sync).at(-1), "named");
    device.send({ type: "todo_op", opId: "op-1", op: "rename", id: named.id, name: "My own words" });
    const renamed = await device.drain();
    expect(renamed.map((frame) => frame.type)).toEqual(["todos", "todo_result"]);
    expect(itemOf(todosIn(renamed)[0], "named")).toMatchObject({ name: "My own words", state: "todo" });
    expect(resultOf(renamed, "op-1")).toEqual({ type: "todo_result", opId: "op-1", outcome: "done" });
    expect(itemOf(todosIn(await other.device.drain()).at(-1), "named").name).toBe("My own words");
    // A connection of minor 45 is told a list that is the same as before, so nothing is sent it or the list it reads has no name.
    const told = todosIn(await older.device.drain());
    for (const list of told) {
      expect(list.items.every((item) => item.name === undefined)).toBe(true);
    }
    expect((await listIn(userId))?.items.find((item) => item.id === named.id)?.name).toBe("My own words");
    const later = await joined(userId, TODO_NAME_MINOR);
    expect(itemOf(todosIn(later.sync).at(-1) ?? todosIn(await later.device.drain()).at(-1), "named").name).toBe("My own words");
    const sync45 = await joined(userId, TODO_NAME_MINOR - 1);
    const seen45 = todosIn(sync45.sync).at(-1) ?? todosIn(await sync45.device.drain()).at(-1);
    expect(seen45?.items.length).toBeGreaterThan(0);
    expect(seen45?.items.every((item) => item.name === undefined)).toBe(true);
    // Taking it back.
    device.send({ type: "todo_op", opId: "op-2", op: "rename", id: named.id });
    const cleared = await device.drain();
    expect(itemOf(todosIn(cleared)[0], "named").name).toBeUndefined();
    expect(resultOf(cleared, "op-2")).toEqual({ type: "todo_result", opId: "op-2", outcome: "done" });
    expect((await listIn(userId))?.items.find((item) => item.id === named.id)?.name).toBeUndefined();
  });

  it("refuses a rename from a device of minor 45 as a member its minor lacks, and writes nothing", async () => {
    const userId = `todos-rename-old-${crypto.randomUUID()}`;
    const { device, sync } = await joined(userId, TODO_NAME_MINOR - 1);
    const list = todosIn(sync).at(-1) ?? todosIn(await device.drain()).at(-1);
    const named = itemOf(list, "named");
    device.send({ type: "todo_op", opId: "op-1", op: "rename", id: named.id, name: "Nope" });
    expect(await device.drain()).toEqual([{ type: "error", code: "invalid_frame", version: SERVER_VERSION }]);
    expect((await listIn(userId))?.items.find((item) => item.id === named.id)?.name).toBeUndefined();
    // A tick still goes.
    device.send({ type: "todo_op", opId: "op-2", op: "set", id: named.id, done: true, via: "hand" });
    expect(resultOf(await device.drain(), "op-2")).toEqual({ type: "todo_result", opId: "op-2", outcome: "done" });
  });

  it("refuses the op from a device of minor 26 as an unknown frame", async () => {
    const { device } = await joined(`todos-older-${crypto.randomUUID()}`, TODOS_MINOR - 1);
    device.send({ type: "todo_op", opId: "op-1", op: "order", keys: [] });
    expect(await device.drain()).toEqual([{ type: "error", code: "unknown_frame", version: SERVER_VERSION }]);
  });

  it("sends no list it can't read, refuses the op as unavailable, and writes nothing over it", async () => {
    const userId = `todos-unread-${crypto.randomUUID()}`;
    await joined(userId);
    const logged: string[] = [];
    const log = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => void logged.push(args.map(String).join(" ")));
    await runInDurableObject(syloStub(env, userId), (_instance, state) => {
      state.storage.sql.exec("INSERT OR REPLACE INTO todos (id, version, payload) VALUES (1, 3, ?)", JSON.stringify({ v: 9, rev: 3 }));
    });
    const { device, sync } = await joined(userId);
    expect(todosIn(sync)).toEqual([]);
    device.send({ type: "todo_op", opId: "op-1", op: "order", keys: [] });
    expect(await device.drain()).toEqual([{ type: "todo_result", opId: "op-1", outcome: "refused", code: "unavailable" }]);
    await runInDurableObject(syloStub(env, userId), (_instance, state) => {
      expect(state.storage.sql.exec("SELECT version, payload FROM todos WHERE id = 1").one()).toEqual({
        version: 3,
        payload: JSON.stringify({ v: 9, rev: 3 }),
      });
    });
    log.mockRestore();
    expect(logged.filter((line) => line.includes('"event":"todos.op"'))).toHaveLength(1);
    expect(logged.some((line) => /t-[a-z2-7]{10}/.test(line))).toBe(false);
  });
});
