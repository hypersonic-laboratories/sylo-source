// The main chat's reads of its side chats: the threads that hold a message, newest first, and one read by its id or its title.
import { describe, expect, it } from "vitest";
import { LAST_MESSAGE_CHARS, sideChats } from "./side-chats.ts";
import type { Committed } from "./store.ts";

const person = (seq: number, text: string, at: number): Committed => ({ from: "person", text, clientMessageId: `c${seq}`, seq, at }) as Committed;
const sylo = (seq: number, text: string, at: number): Committed => ({ from: "sylo", text, messageId: `m${seq}`, seq, at }) as Committed;

const MESSAGES: Record<string, Committed[]> = {
  lisbon: [person(1, "find a hotel in Lisbon", 100), sylo(2, "On it.", 200), person(3, "x".repeat(300), 300)],
  knee: [person(4, "a knee doctor", 50)],
};

function rig() {
  return sideChats({
    threads: async () => [
      { thread: "lisbon", title: "Trip to Lisbon", at: 1, pinned: false, archived: false },
      { thread: "knee", title: "Knee", at: 1, pinned: false, archived: false },
      { thread: "empty", title: "Never written", at: 1, pinned: false, archived: false },
    ],
    newest: async (thread, count) => {
      const all = MESSAGES[thread] ?? [];
      return { held: all.length > 0, messages: all.slice(-count), moreBefore: all.length > count, moreAfter: false };
    },
    going: (thread) => (thread === "lisbon" ? 2 : 0),
  });
}

describe("the main chat's side chats", () => {
  it("lists the chats that hold a message, newest activity first, with tasks going and the last message cut", async () => {
    const rows = await rig().threads(new AbortController().signal);
    expect(rows.map((row) => row.thread)).toEqual(["lisbon", "knee"]);
    expect(rows[0]).toMatchObject({ title: "Trip to Lisbon", at: 300, going: 2 });
    expect(rows[0]?.last.length).toBeLessThanOrEqual(LAST_MESSAGE_CHARS);
  });

  it("reads one chat by its id or its title, who said each message, oldest first", async () => {
    for (const name of ["lisbon", "trip to lisbon", "Lisbon"]) {
      const read = await rig().read(name, 2, new AbortController().signal);
      expect(read).toMatchObject({ found: "one", thread: "lisbon", more: true });
      if (read.found === "one") {
        expect(read.messages.map((message) => [message.from, message.at])).toEqual([
          ["you", 200],
          ["them", 300],
        ]);
      }
    }
  });

  it("says when no chat has the name, when the chat has no message, and when more than one fits", async () => {
    const chats = rig();
    const signal = new AbortController().signal;
    expect(await chats.read("nowhere", 5, signal)).toEqual({ found: "none" });
    expect(await chats.read("never", 5, signal)).toEqual({ found: "none" });
    expect(await chats.read("", 5, signal)).toEqual({ found: "none" });
    expect(await chats.read("e", 5, signal)).toMatchObject({ found: "many" });
  });
});
