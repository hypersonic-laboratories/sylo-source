// Where a task came from, kept by the run book from its start to its ended record and said on its row (./work-from.ts).
import type { Run } from "@sylo/protocol/client/session";
import type { WorkSource } from "@sylo/protocol/client/work-source";
import { describe, expect, test } from "vitest";
import { HUB_RETRY_MS, hubAppNames, mayAskHub } from "./app-name-words";
import { liveThings } from "./live-model";
import { EMPTY_BOOK, heard, restored, seen } from "./runs";
import { todoThings } from "./todo-model";
import type { TodoList } from "./todos";
import { fromWords } from "./work-from";

const AT = 1_760_000_000_000;
const REMOTE: WorkSource = { app: "remote", by: "app", computer: "c1", session: "s1" };
const run = (more: Partial<Run> = {}): Run => ({ runId: "r1", title: "Fix the build", state: "running", startedAt: AT - 60_000, ...more });
const chats = { names: new Map(), listed: new Set<string>() } as unknown as Parameters<typeof liveThings>[1];

describe("where a task came from", () => {
  test("the book keeps a run's source from its start to its ended record", () => {
    const started = seen(EMPTY_BOOK, [run({ source: REMOTE })], { isOpen: true, isSynced: true }, AT);
    expect(started.going[0]?.source).toEqual(REMOTE);
    const ended = heard(started, { kind: "run_end", run: run({ source: REMOTE }), outcome: "done", at: AT }, AT);
    expect(ended.ended[0]?.source).toEqual(REMOTE);
  });

  test("a run read back from the record keeps its source", () => {
    const book = restored(EMPTY_BOOK, [{ runId: "old", title: "Old", startedAt: 1, outcome: "done", endedAt: 2, source: REMOTE }]);
    expect(book.ended[0]?.source).toEqual(REMOTE);
  });

  test("a task from Code says so, one from the chat or with no source says nothing", () => {
    expect(fromWords({ source: REMOTE })).toBe("from Code");
    expect(fromWords({ source: { app: "routine", by: "sylo", routine: "x" } })).toBe("from a routine");
    expect(fromWords({ source: { app: "chat", by: "person" } })).toBeUndefined();
    expect(fromWords({})).toBeUndefined();
  });

  test("a run's task carries the source onto its row", () => {
    const book = seen(EMPTY_BOOK, [run({ source: REMOTE })], { isOpen: true, isSynced: true }, AT);
    expect(liveThings(book, chats, "Sylo")[0]?.source).toEqual(REMOTE);
    const plain = seen(EMPTY_BOOK, [run()], { isOpen: true, isSynced: true }, AT);
    expect(liveThings(plain, chats, "Sylo")[0]).not.toHaveProperty("source");
  });

  test("a to-do item carries its source; a first step has none", () => {
    const list: TodoList = {
      items: [
        { id: "t1", title: "Call the plumber", addedAt: AT, state: "todo", source: REMOTE },
        { id: "t2", title: "Buy milk", addedAt: AT, state: "todo" },
      ],
      order: ["t:t1", "t:t2"],
      offered: [],
    };
    const things = todoThings(list, { wallet: false });
    expect(things.find((t) => t.id === "t1")?.source).toEqual(REMOTE);
    expect(things.find((t) => t.id === "t2")).not.toHaveProperty("source");
  });
});

describe("a hub app's task says the app's name", () => {
  const FROM_APP: WorkSource = { app: "a-expenses", by: "app", action: "send" };

  test("by its name when the catalogue knows it, as an app when it does not", () => {
    expect(fromWords({ source: FROM_APP }, "Expenses")).toBe("from Expenses");
    expect(fromWords({ source: FROM_APP })).toBe("from an app");
    expect(fromWords({ source: FROM_APP }, "  ")).toBe("from an app");
  });

  test("the names are the catalogue's, under the id a source holds", () => {
    const names = hubAppNames({ apps: [{ app: "meeting-notes", title: "Meeting notes" }] } as unknown as Parameters<typeof hubAppNames>[0]);
    expect(names.get("a-meeting-notes")).toBe("Meeting notes");
    expect(names.get("meeting-notes")).toBeUndefined();
  });

  test("an app the catalogue does not hold has no name, whatever a sample build calls it, so its row says an app", () => {
    const names = hubAppNames({ apps: [{ app: "meeting-notes", title: "Meeting notes" }] } as unknown as Parameters<typeof hubAppNames>[0]);
    expect(names.get("a-expenses")).toBeUndefined();
    expect(names.size).toBe(1);
    expect(hubAppNames(undefined).size).toBe(0);
    expect(fromWords({ source: FROM_APP }, names.get("a-expenses"))).toBe("from an app");
  });

  test("a screen of rows asks the Hub once while it is unavailable, and again only after the pause; never once it has answered", () => {
    const fresh = { loaded: false, asking: false, failedAt: undefined };
    expect(mayAskHub(fresh, 1000)).toBe(true);
    expect(mayAskHub({ ...fresh, asking: true }, 1000)).toBe(false);
    const failed = { ...fresh, failedAt: 1000 };
    expect(mayAskHub(failed, 1000 + HUB_RETRY_MS - 1)).toBe(false);
    expect(mayAskHub(failed, 1000 + HUB_RETRY_MS)).toBe(true);
    expect(mayAskHub({ ...fresh, loaded: true }, 1_000_000)).toBe(false);
  });
});
