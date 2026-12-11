// The To Do the Tasks screen draws and the To Do function every other side calls (@sylo/protocol/client/to-do) are one list: the same rows, in the
// same order, under the same count, whatever the person's reminders, items, first steps and order are. This is the test that makes drift
// impossible: the screen is built the way the app builds it (the reminders and the to-dos joined to a source, then `taskSections`), over lists
// made by a seeded generator, and its To Do section is held to `toDoOf`.
import type { ListedReminder } from "@sylo/protocol/client/reminders";
import { STARTERS } from "@sylo/protocol/client/starters";
import { toDoOf } from "@sylo/protocol/client/to-do";
import { describe, expect, test, vi } from "vitest";

import { withReminders } from "./reminder-join";
import type { ThingAct, ThingsSource } from "./shape";
import { taskSections } from "./tasks";
import { withTodos } from "./todo-join";
import type { TodoItem, TodoList } from "./todos";
import type { Thing } from "./types";

const act: ThingAct = { id: "chat", label: "Open in Chat", hint: "", run: () => {} };
const base: ThingsSource = {
  things: [],
  loading: false,
  unavailable: null,
  words: { on: "On it", doneNote: null, emptyTitle: "", emptyLede: "", activityNote: null, footnote: () => null, pageNote: null },
  answer: () => act,
  openChat: () => act,
  acts: () => [act],
  said: () => "said",
  undo: null,
};
const todoDoes = { tick: vi.fn(), press: vi.fn(), move: vi.fn(), rename: vi.fn(), canRename: () => true, undo: vi.fn(), dismiss: vi.fn() };
const reminderDoes = { cancel: vi.fn(), canCancel: true };

/** A small seeded generator (mulberry32): the same seed, the same world. */
function rng(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const AT = 1_790_000_000_000;
const BASE32 = "abcdefghijklmnopqrstuvwxyz234567";
const tid = (n: number) => `t-${BASE32[n % 32]}${BASE32[Math.floor(n / 32) % 32]}aaaaaaaa`;
const mid = (n: number) => `m-${BASE32[n % 32]}${BASE32[Math.floor(n / 32) % 32]}aaaaaaaa`;

type World = { reminders: ListedReminder[]; gone: Set<string>; list: TodoList; wallet: boolean };

function world(random: () => number): World {
  const pick = (n: number) => Math.floor(random() * n);
  const reminders: ListedReminder[] = Array.from({ length: pick(5) }, (_, n) => ({
    id: mid(n),
    at: AT + pick(4) * 3_600_000,
    zone: "UTC",
    ...(random() < 0.2 ? null : { text: `reminder ${n}` }),
  }));
  const gone = new Set(reminders.filter(() => random() < 0.25).map((each) => each.id));
  const written: TodoItem[] = Array.from({ length: pick(7) }, (_, n) => {
    const done = random() < 0.3;
    return {
      id: tid(n),
      title: `item ${n}`,
      addedAt: AT + n,
      state: done ? "done" : "todo",
      ...(done ? { doneAt: AT + 1000 + pick(5), by: "hand" as const } : null),
      ...(random() < 0.15 ? { name: `renamed ${n}` } : null),
    };
  });
  const starters: TodoItem[] = STARTERS.filter(() => random() < 0.8).map((each, n) => {
    const done = random() < 0.3;
    return {
      id: tid(100 + n),
      starter: each.id,
      addedAt: AT - 1000 + n,
      state: done ? "done" : "todo",
      ...(done ? { doneAt: AT + 1000 + pick(5), by: "fact" as const } : null),
      ...(random() < 0.1 ? { name: `my ${each.id}` } : null),
    };
  });
  // list order is the order added: starters were seeded first, a person's items came after
  const items = [...starters, ...written];
  const keys = written.filter(() => random() < 0.6).map((each) => `t:${each.id}`);
  const order = [...keys.sort(() => random() - 0.5), ...(random() < 0.3 ? ["t:t-zzzzzzzzzz"] : [])];
  const offered = STARTERS.filter(() => random() < 0.7).map((each) => each.id);
  return { reminders, gone, list: { items, order, offered }, wallet: random() < 0.5 };
}

/** The Tasks screen's sections for a world, built the way the app builds them. */
function screen({ reminders, gone, list, wallet }: World, now: number) {
  const withR = withReminders(base, reminders, gone, now, "UTC", reminderDoes);
  const source = withTodos(withR, list, null, { wallet }, todoDoes);
  return taskSections(source.things, { order: source.order });
}

const ids = (things: readonly Thing[]) => things.map((thing) => thing.id);

describe("the To Do on the Tasks screen is toDoOf", () => {
  test("for 400 seeded worlds the screen's To Do rows are toDoOf's rows, in the same order, and Done holds the same to-dos", () => {
    for (let seed = 1; seed <= 400; seed++) {
      const w = world(rng(seed));
      const sections = screen(w, AT);
      const visible = w.reminders.filter((each) => !w.gone.has(each.id));
      const model = toDoOf({ reminders: visible, list: w.list, release: { wallet: w.wallet } });
      const shown = sections.find((section) => section.id === "todo")?.things ?? [];
      expect(ids(shown), `seed ${seed}`).toEqual(model.rows.map((row) => row.id));
      expect(
        shown.map((thing) => thing.title),
        `titles, seed ${seed}`,
      ).toEqual(model.rows.map((row) => row.title));
      expect(shown.length, `count, seed ${seed}`).toBe(model.count);
      const finished = (sections.find((section) => section.id === "done")?.things ?? []).filter((thing) => thing.todo);
      expect(ids(finished), `done, seed ${seed}`).toEqual(model.done.map((row) => row.id));
    }
  });

  test("the owner's world draws seven rows under To Do", () => {
    const w: World = {
      reminders: [0, 1, 2].map((n) => ({ id: mid(n), at: AT + n, zone: "UTC", text: `reminder ${n}` })),
      gone: new Set(),
      list: {
        items: [
          { id: tid(1), starter: "connect-email", addedAt: AT, state: "todo" },
          { id: tid(2), starter: "import", addedAt: AT, state: "todo" },
          { id: tid(3), starter: "kept-words", addedAt: AT, state: "todo" },
          { id: tid(4), title: "Buy oat milk", addedAt: AT, state: "todo" },
        ],
        order: [],
        offered: STARTERS.map((each) => each.id),
      },
      wallet: true,
    };
    const shown = screen(w, AT).find((section) => section.id === "todo")?.things ?? [];
    expect(shown.map((thing) => thing.title)).toEqual([
      "reminder 0",
      "reminder 1",
      "reminder 2",
      "Buy oat milk",
      "Connect your email",
      "Bring over your memory",
      "Save your Emergency Kit",
    ]);
    expect(toDoOf({ reminders: w.reminders, list: w.list }).count).toBe(7);
  });
});
