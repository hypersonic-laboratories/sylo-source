// How lists a history holds are brought together (`withLists`): what a list already holds is kept, a tick found in another copy is not lost,
// and nothing is added that would break the list's shape.
import { REQUEST_TITLE } from "@sylo/protocol/client/requests";
import { UNREADABLE_SOURCE } from "@sylo/protocol/client/work-source";
import { describe, expect, it } from "vitest";
import {
  emptyList,
  grown,
  type KeptTodo,
  ownOpenTitles,
  readList,
  type TodoList,
  todosPayload,
  withLists,
  withoutRemoved,
  withReopenMarks,
} from "./todo-list.ts";

const titled = (id: string, more: Partial<KeptTodo> = {}): KeptTodo => ({ id, title: "Buy milk", addedAt: 1, state: "todo", ...more });
const listOf = (items: KeptTodo[]): TodoList => ({
  ...emptyList(),
  seededAt: 1,
  items,
  order: items.filter((each) => each.parent === undefined).map((each) => `t:${each.id}`),
});

describe("withLists", () => {
  it("takes a tick of a titled item found in another copy", () => {
    const kept = listOf([titled("t-aaaaaaaaaa")]);
    const other = listOf([titled("t-aaaaaaaaaa", { state: "done", doneAt: 9, by: "hand" })]);
    const united = withLists(kept, [other]);
    expect(united?.items[0]).toMatchObject({ id: "t-aaaaaaaaaa", state: "done", doneAt: 9, by: "hand" });
    expect(united?.items).toHaveLength(1);
  });

  it("adds no child under a parent that is itself a child", () => {
    const kept = listOf([titled("t-aaaaaaaaaa"), titled("t-bbbbbbbbbb", { parent: "t-aaaaaaaaaa" })]);
    const other = listOf([titled("t-cccccccccc", { parent: "t-bbbbbbbbbb" })]);
    expect(withLists(kept, [other])).toBeUndefined();
  });

  it("changes nothing when the others add nothing", () => {
    const kept = listOf([titled("t-aaaaaaaaaa")]);
    expect(withLists(kept, [kept])).toBeUndefined();
  });
});

describe("a reopened item", () => {
  it("is marked when a change takes it from done to to do, and unmarked when it is done again", () => {
    const done = listOf([titled("t-aaaaaaaaaa", { state: "done", doneAt: 5, by: "hand" }), titled("t-bbbbbbbbbb")]);
    const reopened = withReopenMarks(done, listOf([titled("t-aaaaaaaaaa"), titled("t-bbbbbbbbbb")]), 9);
    expect(reopened.items.map((item) => item.reopenedAt)).toEqual([9, undefined]);
    const again = withReopenMarks(
      reopened,
      listOf([titled("t-aaaaaaaaaa", { state: "done", doneAt: 12, by: "fact", reopenedAt: 9 }), titled("t-bbbbbbbbbb")]),
      12,
    );
    expect(again.items[0]).toEqual({ id: "t-aaaaaaaaaa", title: "Buy milk", addedAt: 1, state: "done", doneAt: 12, by: "fact" });
    const same = listOf([titled("t-aaaaaaaaaa")]);
    expect(withReopenMarks(same, same, 9)).toBe(same);
  });

  it("is kept sealed with the item and read back", () => {
    const list = { ...listOf([titled("t-aaaaaaaaaa", { reopenedAt: 9 })]), version: 4 };
    expect(readList(todosPayload(list), 4)?.items[0]).toMatchObject({ id: "t-aaaaaaaaaa", state: "todo", reopenedAt: 9 });
    const broken = todosPayload(list);
    (broken.items as Record<string, unknown>[])[0] = { ...(broken.items as Record<string, unknown>[])[0], reopenedAt: "yesterday" };
    expect(readList(broken, 4)).toBeUndefined();
  });

  it("keeps an item the chat took off the list sealed with it, reads it back, refuses a mark that is no time, and keeps it in a union", () => {
    const list = { ...listOf([titled("t-aaaaaaaaaa", { removedAt: 9 })]), version: 4 };
    expect(readList(todosPayload(list), 4)?.items[0]).toMatchObject({ id: "t-aaaaaaaaaa", removedAt: 9 });
    const broken = todosPayload(list);
    (broken.items as Record<string, unknown>[])[0] = { ...(broken.items as Record<string, unknown>[])[0], removedAt: "yesterday" };
    expect(readList(broken, 4)).toBeUndefined();
    // another copy that still holds it adds nothing: the item is not brought back
    expect(withLists(list, [listOf([titled("t-aaaaaaaaaa")])])).toBeUndefined();
    expect(withoutRemoved(listOf([titled("t-aaaaaaaaaa", { removedAt: 9 }), titled("t-bbbbbbbbbb")])).items.map((item) => item.id)).toEqual(["t-bbbbbbbbbb"]);
    const same = listOf([titled("t-aaaaaaaaaa")]);
    expect(withoutRemoved(same)).toBe(same);
  });

  it("does not take a completion from another copy that came before the reopen, and takes one that came after", () => {
    const kept = listOf([titled("t-aaaaaaaaaa", { reopenedAt: 10 })]);
    expect(withLists(kept, [listOf([titled("t-aaaaaaaaaa", { state: "done", doneAt: 9, by: "already" })])])).toBeUndefined();
    const united = withLists(kept, [listOf([titled("t-aaaaaaaaaa", { state: "done", doneAt: 11, by: "fact" })])]);
    expect(united?.items[0]).toEqual({ id: "t-aaaaaaaaaa", title: "Buy milk", addedAt: 1, state: "done", doneAt: 11, by: "fact" });
  });
});

describe("the person's name for an item", () => {
  it("is kept sealed with the item, on a starter or a title, and read back beside a member a newer version wrote", () => {
    const list = {
      ...listOf([
        titled("t-aaaaaaaaaa", { name: "Milk, the oat one" }),
        { id: "t-bbbbbbbbbb", starter: "connect", name: "Email", addedAt: 1, state: "todo", rest: { future: 1 } },
      ]),
      version: 4,
    };
    const payload = todosPayload(list);
    expect(payload.items).toEqual([
      { id: "t-aaaaaaaaaa", title: "Buy milk", name: "Milk, the oat one", addedAt: 1, state: "todo" },
      { id: "t-bbbbbbbbbb", future: 1, starter: "connect", name: "Email", addedAt: 1, state: "todo" },
    ]);
    expect(readList(payload, 4)?.items).toEqual(list.items);
  });

  it("is not taken for a member a newer version wrote: a list that holds no name reads back with none", () => {
    const read = readList(todosPayload({ ...listOf([titled("t-aaaaaaaaaa")]), version: 2 }), 2);
    expect(read?.items[0]).toEqual(titled("t-aaaaaaaaaa"));
    expect(read?.items[0]?.rest).toBeUndefined();
  });

  it("makes a list that can't be read of a name no name may be", () => {
    const list = { ...listOf([titled("t-aaaaaaaaaa")]), version: 4 };
    for (const name of ["", " padded", "two\nlines", "x".repeat(121), 7]) {
      const payload = todosPayload(list);
      (payload.items as Record<string, unknown>[])[0] = { ...(payload.items as Record<string, unknown>[])[0], name };
      expect(readList(payload, 4), String(name)).toBeUndefined();
    }
  });

  it("comes across from another copy of the same item where this one holds none, and never over a name it holds", () => {
    const kept = listOf([titled("t-aaaaaaaaaa"), titled("t-bbbbbbbbbb", { name: "Mine" })]);
    const other = listOf([titled("t-aaaaaaaaaa", { name: "Theirs" }), titled("t-bbbbbbbbbb", { name: "Other" })]);
    const united = withLists(kept, [other]);
    expect(united?.items.map((item) => item.name)).toEqual(["Theirs", "Mine"]);
    expect(withLists(united ?? kept, [other])).toBeUndefined();
  });
});

describe("readList", () => {
  it("reads an item's source member as it is kept: none for none, and your Sylo's conversation for one this version cannot read", () => {
    const kept = { app: "a-notes", by: "app", action: "save" } as const;
    const payload = todosPayload(listOf([titled("t-aaaaaaaaaa"), titled("t-bbbbbbbbbb", { source: kept }), titled("t-cccccccccc")]));
    const items = payload.items as Record<string, unknown>[];
    items[2] = { ...items[2], source: { app: "chat", by: "person", future: 1 } };
    const list = readList(payload, 0);
    expect(list?.items.map((item) => item.source)).toEqual([undefined, kept, UNREADABLE_SOURCE]);
  });
});

describe("an item made from a contact's card", () => {
  const Card = "AAAAAAAAAAAAAAAAAAAAAA";
  const made = (more: Partial<KeptTodo> = {}): KeptTodo => titled("t-aaaaaaaaaa", { title: REQUEST_TITLE, request: Card, ...more });

  it("is kept with the record's id and read back, and a list kept before the member existed reads as it did", () => {
    const list = { ...listOf([made({ name: "Call back" }), titled("t-bbbbbbbbbb")]), version: 4 };
    const payload = JSON.parse(JSON.stringify(todosPayload(list)));
    expect(readList(payload, 4)?.items).toEqual(list.items);
    expect(payload.items[1]).not.toHaveProperty("request");
  });

  it("holds the fixed words alone: other words beside a record's id, or an id that is none, are never written", () => {
    for (const wrong of [made({ title: "Bring the blue folder" }), made({ request: "short" })]) {
      expect(grown(emptyList(), listOf([wrong]))).toBe("unreadable");
      expect(readList(todosPayload({ ...listOf([wrong]), version: 4 }), 4)).toBeUndefined();
    }
  });

  it("may lose the id, its words kept, and is never given one or another's", () => {
    const { request: _request, ...plain } = made();
    expect(grown(listOf([made()]), listOf([plain]))).toBeUndefined();
    expect(grown(listOf([plain]), listOf([made()]))).toBe("rewritten");
    expect(grown(listOf([made()]), listOf([made({ request: "BBBBBBBBBBBBBBBBBBBBBB" })]))).toBe("rewritten");
  });

  it("is not read as the person's own words", () => {
    expect(ownOpenTitles([made(), titled("t-bbbbbbbbbb")])).toEqual(["Buy milk"]);
  });
});
