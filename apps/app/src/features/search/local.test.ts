import { describe, expect, it } from "vitest";

import { type PageSource, recentConversations, searchConversations, searchMepedia, searchTasks } from "./local";

const chats = [
  { id: null, title: "Main chat", at: 0 },
  { id: "a", title: "Plan the Lisbon weekend", at: 300, pinned: false },
  { id: "b", title: "Lisbon", at: 100 },
  { id: "c", title: "Café ideas", at: 200 },
  { id: "d", title: "Old lisbon trip", at: 50, archived: true },
];

describe("searchConversations", () => {
  it("finds chats whose name holds every word, the closest name first, then the newest", () => {
    expect(searchConversations("lisbon", chats).map((c) => c.id)).toEqual(["b", "a", "d"]);
  });
  it("ignores case and accents, and finds nothing for an unmatched word", () => {
    expect(searchConversations("CAFE", chats).map((c) => c.id)).toEqual(["c"]);
    expect(searchConversations("lisbon porto", chats)).toEqual([]);
  });
  it("marks an archived chat", () => {
    expect(searchConversations("old", chats)[0]?.archived).toBe(true);
  });
});

describe("recentConversations", () => {
  it("is the main chat, then pinned and newest, without archived", () => {
    const ids = recentConversations([...chats, { id: "e", title: "Pinned", at: 1, pinned: true }]).map((c) => c.id);
    expect(ids).toEqual([null, "e", "a", "c", "b"]);
  });
});

const page = (id: string, name: string, lines: PageSource["lines"], at = 1): PageSource => ({ id, kind: "person", name, at, second: "", lines });

describe("searchMepedia", () => {
  const pages = [
    page("maya", "Maya", [
      { id: "1", text: "Maya likes Guinness on a cold night", at: 10 },
      { id: "2", text: "Maya is allergic to nuts", at: 20, sensitive: true },
    ]),
    page("casa", "Casa Lume", [{ id: "3", text: "Maya booked the table for Saturday", at: 30 }]),
    page("jack", "Jack", [{ id: "4", text: "Jack signed up for Sylo", at: 5 }]),
  ];
  it("lists the pages named by the words first, then the facts that hold them, newest first", () => {
    const hits = searchMepedia("maya", pages);
    expect(hits.map((h) => h.key)).toEqual(["p:maya", "f:casa:3", "f:maya:1"]);
  });
  it("never searches a sensitive fact", () => {
    expect(searchMepedia("allergic", pages)).toEqual([]);
  });
  it("needs every word in the same fact", () => {
    expect(searchMepedia("guinness cold", pages).map((h) => h.key)).toEqual(["f:maya:1"]);
    expect(searchMepedia("guinness table", pages)).toEqual([]);
  });
  it("shows a few facts from one page at most", () => {
    const lines = Array.from({ length: 9 }, (_, i) => ({ id: `l${i}`, text: `beer number ${i}`, at: i }));
    expect(searchMepedia("beer", [page("p", "Pub", lines)])).toHaveLength(3);
  });
});

describe("searchTasks", () => {
  const tasks = [
    { id: "1", title: "Renew passport", state: "on" },
    { id: "2", title: "Book dentist", line: "Waiting for a passport photo", state: "needs" },
    { id: "3", title: "Pay rent", state: "done" },
  ];
  it("lists title matches before matches in the line or brief", () => {
    expect(searchTasks("passport", tasks).map((t) => t.task.id)).toEqual(["1", "2"]);
  });
  it("finds nothing for an unrelated word", () => {
    expect(searchTasks("zebra", tasks)).toEqual([]);
  });
});
