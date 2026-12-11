import { type ToDoReminder, toDoOf } from "@sylo/protocol/client/to-do";
import { LEGACY_SOURCE, remoteSource, type WorkSource } from "@sylo/protocol/client/work-source";
import { describe, expect, test } from "vitest";
import { type TaskTodoParts, taskTodoBook, todoBook } from "./todo-book.ts";

function desk(
  results: readonly ("added" | "present" | "full" | "unavailable")[] = [],
  ends: readonly ("done" | "already")[] = [],
  standings: readonly ("present" | "full" | "open" | "unavailable")[] = [],
) {
  const written: string[] = [];
  let stood = 0;
  const sources: WorkSource[] = [];
  let at = 0;
  let ticks = 0;
  return {
    written,
    sources,
    standing: async () => standings[stood++] ?? ("open" as const),
    addTitled: async (title: string, source: WorkSource, committed?: (item: { readonly id: string; readonly title: string }) => void) => {
      written.push(title);
      sources.push(source);
      const result = results[at++] ?? "added";
      if (result === "added") {
        committed?.({ id: `t-${String.fromCharCode(97 + (written.length % 16))}aaaaaaaaa`, title });
      }
      return result;
    },
    toDo: async (reminders: readonly ToDoReminder[]) =>
      toDoOf({ reminders, list: { items: [{ id: "t-abcdefg234", title: "Renew passport", addedAt: 0, state: "todo" }], order: [], offered: [] } }),
    ticked: [] as [string, boolean][],
    removedIds: [] as string[],
    removed: async () => [] as readonly { readonly id: string; readonly title: string }[],
    remove: async function (
      this: { removedIds: string[] },
      id: string,
      gate: {
        readonly checked: (title: string) => Promise<boolean | "unchecked">;
        readonly committed?: (item: { readonly id: string; readonly title: string }) => void;
      },
    ) {
      const asked = await gate.checked("Renew passport");
      if (asked === "unchecked") {
        return "unchecked" as const;
      }
      if (!asked) {
        return "not_asked" as const;
      }
      this.removedIds.push(id);
      gate.committed?.({ id, title: "Renew passport" });
      return "done" as const;
    },
    tick: async function (
      this: { ticked: [string, boolean][] },
      id: string,
      done: boolean,
      gate: {
        readonly checked: (title: string) => Promise<boolean | "unchecked">;
        readonly committed?: (item: { readonly id: string; readonly title: string }) => void;
      },
    ) {
      const end = ends[ticks++] ?? "done";
      if (end === "already") {
        return "already" as const;
      }
      const asked = await gate.checked("Renew passport");
      if (asked === "unchecked") {
        return "unchecked" as const;
      }
      if (!asked) {
        return "not_asked" as const;
      }
      this.ticked.push([id, done]);
      gate.committed?.({ id, title: "Renew passport" });
      return "done" as const;
    },
  };
}

describe("the to-do book of a turn", () => {
  test("every item it adds is written with the source the host reads as it writes, and a command's words cannot change it", async () => {
    const todos = desk();
    const where = remoteSource("mac-1", "r0000000000000001");
    const book = todoBook({
      todos,
      source: () => where,
      ownersTurn: () => true,
    });
    expect(await book.add("Buy oat milk")).toBe("added");
    expect(todos.sources).toEqual([where]);
  });

  test("tells the host of the card for each item a committed add wrote, once, for the new id, and for none that was not written", async () => {
    const cards: unknown[] = [];
    const todos = desk(["added", "present", "full", "unavailable"]);
    const book = todoBook({
      todos,
      source: () => LEGACY_SOURCE,
      ownersTurn: () => true,
      changed: async (change) => void cards.push(change),
    });
    expect(await book.add("Buy oat milk")).toBe("added");
    expect(cards).toEqual([{ change: "added", item: { id: expect.stringMatching(/^t-[a-z]aaaaaaaaa$/u), title: "Buy oat milk" } }]);
    for (const outcome of ["present", "full", "unavailable"]) {
      expect(await book.add(`Not written: ${outcome}`)).toBe(outcome);
    }
    expect(cards).toHaveLength(1);
  });

  test("never fails the change when the card cannot be told: the write stands, and it is counted", async () => {
    const logs: string[] = [];
    const todos = desk();
    const book = todoBook({
      todos,
      source: () => LEGACY_SOURCE,
      ownersTurn: () => true,
      changed: async () => {
        throw new Error("no connection");
      },
      log: (event, fields) => logs.push(`${event} ${JSON.stringify(fields)}`),
    });
    expect(await book.add("Buy oat milk")).toBe("added");
    expect(todos.written).toEqual(["Buy oat milk"]);
    expect(logs).toContain('todos.card_failed {"change":"added"}');
  });

  test("tells the host of the list read, once in a turn however often the model reads it", async () => {
    const cards: { change: string }[] = [];
    const book = todoBook({
      todos: desk(),
      source: () => LEGACY_SOURCE,
      ownersTurn: () => true,
      changed: async (change) => void cards.push(change),
    });
    const read = await book.toDo([]);
    if (read === "unavailable") {
      throw new Error("unreadable");
    }
    await book.listed?.(read);
    await book.listed?.(read);
    expect(cards.map((card) => card.change)).toEqual(["listed"]);
  });
});

describe("the to-do book of any work", () => {
  test("the model's add, tick and remove go whichever work it is in and whatever the words check says", async () => {
    const book = todoBook({
      todos: desk(),
      source: () => LEGACY_SOURCE,
      ownersTurn: () => false,
    });
    expect(await book.add("Plan the week")).toBe("added");
    expect(await book.tick("t-abcdefg234", true)).toBe("done");
    expect(await book.remove("t-abcdefg234")).toBe("done");
  });
});

describe("the to-do book of a task the person's own message started", () => {
  const partsOf = (todos: ReturnType<typeof desk>, extra: Partial<TaskTodoParts> = {}): TaskTodoParts => ({
    todos,
    source: () => LEGACY_SOURCE,
    ...extra,
  });

  test("every task has a list, and an add is read against no words: the model's own goes, whoever started the task", async () => {
    const todos = desk();
    const book = taskTodoBook(partsOf(todos));
    expect(await book.add("Plan the week")).toBe("added");
    expect(todos.written).toEqual(["Plan the week"]);
  });

  test("a task ticks and removes too, with no reading of words, a task nothing of the person's started included", async () => {
    const todos = desk();
    const book = taskTodoBook(partsOf(todos));
    expect(await book.tick("t-abcdefg234", true)).toBe("done");
    expect(await book.remove("t-abcdefg234")).toBe("done");
    expect(todos.ticked).toHaveLength(1);
    expect(todos.removedIds).toEqual(["t-abcdefg234"]);
  });
});
