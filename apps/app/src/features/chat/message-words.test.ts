import { describe, expect, test } from "vitest";

import { wordFor, wordsUnderLatest } from "./message-words";
import type { AssistantItem, ChatItem, UserItem } from "./store";
import { yourBubbleLabel } from "./sylo-reaction";

const user = (id: string, receipt?: UserItem["receipt"]): UserItem => ({ kind: "user", id, text: id, at: 1, ...(receipt === undefined ? null : { receipt }) });
const reply = (id: string, over: Partial<AssistantItem> = {}): AssistantItem =>
  ({ kind: "assistant", id, text: "Done.", phase: "done", ...over }) as AssistantItem;
const words = (items: ChatItem[]) => items.map((it) => (it.kind === "user" ? (it.receipt ?? "-") : "reply"));

describe("the word under a message", () => {
  test("says Delivered and Read, and nothing before Delivered, nor for a state this app does not know", () => {
    expect([wordFor("sent"), wordFor("delivered"), wordFor("read"), wordFor("queued"), wordFor(undefined)]).toEqual([
      undefined,
      "Delivered",
      "Read",
      undefined,
      undefined,
    ]);
  });

  test("one message shows its word", () => {
    const items = [user("a", "read")];
    expect(wordsUnderLatest(items)).toBe(items);
  });

  test("a run of read messages followed by a reply shows no word at all: the reply says they were read", () => {
    expect(words(wordsUnderLatest([user("a", "read"), user("b", "read"), user("c", "read"), reply("r")]))).toEqual(["-", "-", "-", "reply"]);
  });

  test("a run of read messages with no reply yet shows one word, under the last", () => {
    expect(words(wordsUnderLatest([user("a", "read"), user("b", "read"), user("c", "read")]))).toEqual(["-", "-", "read"]);
  });

  test("an older message never keeps its word when a newer one is sent after the reply", () => {
    expect(words(wordsUnderLatest([user("a", "read"), reply("r"), user("c", "delivered")]))).toEqual(["-", "reply", "delivered"]);
    expect(words(wordsUnderLatest([user("a", "read"), reply("r"), user("c", "read")]))).toEqual(["-", "reply", "read"]);
  });

  test("a double text: the second alone says Delivered, and the first says nothing even though it was read", () => {
    expect(words(wordsUnderLatest([user("a", "read"), user("b", "delivered")]))).toEqual(["-", "delivered"]);
    expect(words(wordsUnderLatest([user("a", "read"), user("b", "read")]))).toEqual(["-", "read"]);
  });

  test("a turn that has only begun is not an answer: Read stays until words, a card or the end of the turn", () => {
    expect(words(wordsUnderLatest([user("a", "read"), reply("r", { text: "", phase: "working" })]))).toEqual(["read", "reply"]);
    expect(words(wordsUnderLatest([user("a", "read"), reply("r", { text: "", phase: "done" })]))).toEqual(["-", "reply"]);
    expect(words(wordsUnderLatest([user("a", "read"), reply("r", { text: "", phase: "working", cards: [{} as never] })]))).toEqual(["-", "reply"]);
  });

  test("a failure in the middle keeps nothing of its own here: Not sent is the row's delivery, and the words follow the latest only", () => {
    const failed: UserItem = { ...user("b"), delivery: "not_sent" };
    const out = wordsUnderLatest([user("a", "read"), failed, user("c", "delivered")]);
    expect(words(out)).toEqual(["-", "-", "delivered"]);
    expect(out[1]).toBe(failed);
  });

  test("messages queued offline in a row show no word, and the older receipts before them go", () => {
    const waiting = (id: string): UserItem => ({ ...user(id), delivery: "sending" });
    const out = wordsUnderLatest([user("a", "read"), reply("r"), waiting("b"), waiting("c")]);
    expect(words(out)).toEqual(["-", "reply", "-", "-"]);
    expect(out[2]).toEqual(waiting("b"));
  });

  test("a message with no state shows nothing, and does not take another's word", () => {
    expect(words(wordsUnderLatest([user("a", "read"), user("b")]))).toEqual(["-", "-"]);
  });

  test("a state this app has no word for is taken off", () => {
    const odd = { ...user("b"), receipt: "queued" } as unknown as UserItem;
    expect(words(wordsUnderLatest([user("a", "delivered"), odd]))).toEqual(["-", "-"]);
  });

  test("hands back the list itself when nothing is taken off, so no row draws again", () => {
    const items = [user("a"), reply("r"), user("c", "delivered")];
    expect(wordsUnderLatest(items)).toBe(items);
  });

  test("a message that loses its word is the message without it, others stay the same objects", () => {
    const a = user("a", "read");
    const b = user("b", "read");
    const out = wordsUnderLatest([a, b]);
    expect(out[1]).toBe(b);
    expect(out[0]).toEqual(user("a"));
    expect(out[0]).not.toHaveProperty("receipt");
  });

  test("is part of what a screen reader says of the bubble", () => {
    expect(yourBubbleLabel({ name: "Sylo", body: "Thanks", receipt: "Read" })).toBe("You: Thanks. Read");
    expect(yourBubbleLabel({ name: "Sylo", body: "Thanks", receipt: "Read", reaction: "❤️" })).toBe("You: Thanks. Read. Sylo reacted ❤️");
    expect(yourBubbleLabel({ name: "Sylo", body: "Thanks" })).toBe("You: Thanks");
  });
});
