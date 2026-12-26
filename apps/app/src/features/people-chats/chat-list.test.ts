/** The Chats page's rows: your Sylo first, then people, then side chats; what is hidden; what a search finds; and what stands where there is no list. */
import { describe, expect, it } from "vitest";

import { EXAMPLES, ExampleChats } from "@/core/chats/example-chats";
import type { ChatsView } from "@/core/chats/face";
import { finds, type ListRow, listRows, type SideRow } from "./chat-list";
import { chatPeople } from "./chat-people";

const { talking, mineLast, hidden, empty, muted } = EXAMPLES;
const people = chatPeople(
  Object.entries(EXAMPLES).map(([key, each]) => ({ id: `c-${key}`, account: each.account, name: each.name })),
  true,
);
const sylo = { name: "Sylo", unread: false, last: { words: "Moved to 8", at: 1 } };
const side: SideRow[] = [{ id: "s1", title: "Lisbon trip", at: 1, unread: false }];
const viewOf = (...of: { account: string }[]): ChatsView => new ExampleChats({ of: of as never }).view;
const rowsOf = (view: ChatsView, more: { search?: string; showsHidden?: boolean; side?: SideRow[]; blocked?: ReadonlySet<string> } = {}) =>
  listRows({
    view,
    people,
    sylo,
    side: more.side ?? side,
    search: more.search ?? "",
    showsHidden: more.showsHidden ?? false,
    ...(more.blocked === undefined ? {} : { blocked: more.blocked }),
  });
/** The rows as they read down the page. */
const read = (rows: readonly ListRow[]) =>
  rows.map((row) => {
    if (row.is === "chat") return row.person?.name ?? "Someone";
    if (row.is === "person") return `new: ${row.person.name}`;
    if (row.is === "side") return row.side.title;
    return row.is === "sylo" ? "Sylo" : `${row.is}: ${row.of}`;
  });

describe("the rows", () => {
  it("are your Sylo, the people by who wrote last, then the side chats", () => {
    expect(read(rowsOf(viewOf(mineLast, talking, muted)))).toEqual([
      "Sylo",
      "label: people",
      talking.name,
      muted.name,
      mineLast.name,
      "label: side",
      "Lisbon trip",
    ]);
  });

  it("have no side chats' name over nothing", () => {
    expect(read(rowsOf(viewOf(talking), { side: [] }))).toEqual(["Sylo", "label: people", talking.name]);
  });

  it("say how to begin where nobody has written, and never before the list was read", () => {
    const view = viewOf(empty);
    expect(read(rowsOf(view, { side: [] }))).toEqual(["Sylo", "label: people", "note: none"]);
    expect(read(rowsOf({ ...view, isRead: false }, { side: [] }))).toEqual(["Sylo"]);
  });

  it("say why there is no list, and are your Sylo and the side chats alone where there are no chats", () => {
    for (const stand of ["shut", "update"] as const) {
      expect(read(rowsOf(new ExampleChats({ stand }).view))).toEqual(["Sylo", "label: people", `note: ${stand}`, "label: side", "Lisbon trip"]);
    }
    for (const stand of ["starting", "closed"] as const) {
      expect(read(rowsOf(new ExampleChats({ stand }).view))).toEqual(["Sylo", "label: side", "Lisbon trip"]);
    }
  });

  it("show the hidden chats in the others' place, and the others again once none is hidden", () => {
    const view = viewOf(talking, hidden);
    const shown = rowsOf(view);
    expect(read(shown)).toEqual(["Sylo", "label: people", talking.name, "label: side", "Lisbon trip"]);
    expect(shown.find((row) => row.is === "label")).toMatchObject({ hidden: 1 });
    expect(read(rowsOf(view, { showsHidden: true }))).toEqual(["Sylo", "label: hidden", hidden.name, "label: side", "Lisbon trip"]);
    expect(read(rowsOf(viewOf(talking), { showsHidden: true, side: [] }))).toEqual(["Sylo", "label: people", talking.name]);
  });

  it("show a blocked person's chat nowhere: not among the hidden ones, not counted, and not found by a search", () => {
    const view = viewOf(talking, hidden);
    const blocked = new Set([hidden.account]);
    expect(rowsOf(view, { blocked }).find((row) => row.is === "label")).toMatchObject({ hidden: 0 });
    expect(read(rowsOf(view, { blocked, showsHidden: true }))).toEqual(["Sylo", "label: people", talking.name, "label: side", "Lisbon trip"]);
    // a blocked person is no contact any more either, so a search finds no chat of theirs
    expect(rowsOf(view, { blocked, search: hidden.name }).some((row) => row.is === "chat")).toBe(false);
    expect(rowsOf(view, { search: hidden.name }).some((row) => row.is === "chat")).toBe(true);
    // one still on the list, as before the own object heard of the block or with nobody answering, leaves it at once
    expect(read(rowsOf(view, { blocked: new Set([talking.account]) }))).toEqual(["Sylo", "label: people", "note: none", "label: side", "Lisbon trip"]);
    expect(rowsOf(view, { blocked: new Set([talking.account]) }).some((row) => row.is === "chat")).toBe(false);
  });

  it("have a key each", () => {
    const rows = rowsOf(new ExampleChats().view);
    expect(new Set(rows.map((row) => row.key)).size).toBe(rows.length);
  });
});

describe("a search", () => {
  const view = viewOf(talking, mineLast, hidden, empty);

  it("finds a name, a last line, a hidden chat and a side chat", () => {
    expect(read(rowsOf(view, { search: "sam le" }))).toEqual(["label: people", talking.name]);
    expect(read(rowsOf(view, { search: "6:40" }))).toEqual(["label: people", mineLast.name]);
    expect(read(rowsOf(view, { search: "ivy" }))).toEqual(["label: people", hidden.name]);
    expect(read(rowsOf(view, { search: "lisbon" }))).toEqual(["label: side", "Lisbon trip"]);
    expect(read(rowsOf(view, { search: "moved" }))).toEqual(["Sylo"]);
  });

  it("finds a contact with no chat yet, to begin one, and never one twice", () => {
    expect(read(rowsOf(view, { search: "jo tan" }))).toEqual(["label: people", `new: ${empty.name}`]);
    // where the chats can't be opened, no new one is offered, as ✎ isn't
    for (const stand of ["shut", "update"] as const) expect(read(rowsOf(new ExampleChats({ stand }).view, { search: "jo tan" }))).toEqual(["note: nothing"]);
    expect(read(rowsOf(view, { search: talking.name }))).toEqual(["label: people", talking.name]);
  });

  it("says so when it finds nothing, and is no search at all for a few spaces", () => {
    expect(read(rowsOf(view, { search: "zzz" }))).toEqual(["note: nothing"]);
    expect(read(rowsOf(view, { search: "  " }))[0]).toBe("Sylo");
  });

  it("reads past case, accents and the order of the words", () => {
    expect(finds("garcia jose", "José García")).toBe(true);
    expect(finds("JOSÉ", "jose")).toBe(true);
    expect(finds("jose maria", "José García")).toBe(false);
  });
});
