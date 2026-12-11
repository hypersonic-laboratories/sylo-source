// A starter's chat message completes its to-do only once it is acknowledged (./prefill.ts).
import { describe, expect, test } from "vitest";

import { armPrefill, dropPrefill, takePrefill, whenAcked } from "./prefill";

type Item = { kind: string; key: string; text?: string; status?: string };

function fakeChat() {
  let items: Item[] = [{ kind: "person", key: "p:old", text: "hello", status: "sent" }];
  const listeners = new Set<() => void>();
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    getSnapshot: () => ({ items }),
    set(next: Item[]) {
      items = next;
      for (const listener of [...listeners]) listener();
    },
    items: () => items,
    listeners,
  };
}

describe("the armed to-do", () => {
  test("is handed over once, and emptying the composer lets go of it", () => {
    armPrefill("t-1");
    expect(takePrefill()).toBe("t-1");
    expect(takePrefill()).toBeNull();
    armPrefill("t-2");
    dropPrefill();
    expect(takePrefill()).toBeNull();
  });
});

describe("a sent message's acknowledgement", () => {
  test("completes only once the message is sent, not while it is sending", () => {
    const chat = fakeChat();
    const calls: string[] = [];
    whenAcked(chat, "Make me an avatar", () => calls.push("acked"));
    chat.set([...chat.items(), { kind: "person", key: "p:new", text: "Make me an avatar", status: "sending" }]);
    expect(calls).toEqual([]);
    chat.set(chat.items().map((item) => (item.key === "p:new" ? { ...item, status: "sent" } : item)));
    expect(calls).toEqual(["acked"]);
    expect(chat.listeners.size).toBe(0);
  });

  test("a message your Sylo refused completes nothing, and an earlier message with the same words is not it", () => {
    const chat = fakeChat();
    const calls: string[] = [];
    whenAcked(chat, "hello", () => calls.push("acked"));
    chat.set([...chat.items(), { kind: "person", key: "p:new", text: "hello", status: "sending" }]);
    chat.set(chat.items().map((item) => (item.key === "p:new" ? { ...item, status: "not_sent" } : item)));
    expect(calls).toEqual([]);
    expect(chat.listeners.size).toBe(0);
  });

  test("it must be watching before the message appears: one that is already pending is not seen as new", () => {
    const chat = fakeChat();
    // the pending message is there when watching starts (the send ran first), so it is never matched and the watch stays open
    chat.set([...chat.items(), { kind: "person", key: "p:new", text: "Make me an avatar", status: "sending" }]);
    const calls: string[] = [];
    whenAcked(chat, "Make me an avatar", () => calls.push("acked"));
    chat.set(chat.items().map((item) => (item.key === "p:new" ? { ...item, status: "sent" } : item)));
    expect(calls).toEqual([]);
    expect(chat.listeners.size).toBe(1);
  });
});
