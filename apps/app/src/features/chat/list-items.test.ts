import { beforeEach, describe, expect, it } from "vitest";
import { alikeBesidesWords, forgetListed, listedItems, listItems } from "./list-items";
import type { ChatItem } from "./store";

const reply = (id: string, over: Record<string, unknown> = {}) =>
  ({ kind: "assistant", id, phase: "writing", steps: [], text: "", textAt: 0, textDone: false, startedAt: 1, ...over }) as unknown as ChatItem;
const you = (id: string, text = "hi") => ({ kind: "user", id, text, delivery: "sent", at: 1 }) as unknown as ChatItem;

beforeEach(forgetListed);

describe("a reply still being written", () => {
  it("is the same row when only its words grew", () => {
    expect(alikeBesidesWords(reply("a", { text: "Hel", textAt: 5 }), reply("a", { text: "Hello", textAt: 9 }))).toBe(true);
  });

  it("is a new row when anything else about it changed", () => {
    expect(alikeBesidesWords(reply("a"), reply("a", { phase: "done" }))).toBe(false);
    expect(alikeBesidesWords(reply("a"), reply("a", { steps: [{ id: "s" }] }))).toBe(false);
    expect(alikeBesidesWords(reply("a"), reply("a", { replaced: 1 }))).toBe(false);
    expect(alikeBesidesWords(reply("a"), reply("a", { reaction: "heart" }))).toBe(false);
  });

  it("is a new row once its words are whole, and for a message of yours", () => {
    expect(alikeBesidesWords(reply("a"), reply("a", { text: "Hello", textDone: true }))).toBe(false);
    expect(alikeBesidesWords(reply("a", { textDone: true }), reply("a", { textDone: true, text: "x" }))).toBe(false);
    expect(alikeBesidesWords(you("u", "a"), you("u", "ab"))).toBe(false);
  });
});

describe("the rows handed to the screen", () => {
  it("are the array it had while a reply only grows", () => {
    const was = [you("u"), reply("a", { text: "He" })];
    const now = [was[0], reply("a", { text: "Hello", textAt: 9 })];
    expect(listItems(was, now)).toBe(was);
  });

  it("are the new array when a row came, went or changed", () => {
    const was = [you("u"), reply("a")];
    expect(listItems(was, [...was, you("v")])).toEqual([...was, you("v")]);
    expect(listItems(was, [was[0], reply("a", { phase: "done", textDone: true })])).not.toBe(was);
    expect(listItems(was, [you("u", "edited"), was[1]])).not.toBe(was);
  });

  it("stay the first array through a whole reply, then become the finished one", () => {
    const u = you("u");
    const first = [u, reply("a", { text: "H" })];
    expect(listedItems({ items: first })).toBe(first);
    expect(listedItems({ items: [u, reply("a", { text: "He", textAt: 2 })] })).toBe(first);
    expect(listedItems({ items: [u, reply("a", { text: "Hel", textAt: 3 })] })).toBe(first);
    const done = [u, reply("a", { text: "Hello", textDone: true, phase: "done" })];
    expect(listedItems({ items: done })).toBe(done);
    // the same state read again gives the same answer
    expect(listedItems({ items: done })).toBe(done);
  });
});

describe("quick replies in the rows handed to the screen", () => {
  const chips = (id: string) => reply(id, { phase: "done", textDone: true, text: '```sylo-ui\nroot = Stack([b])\nb = Buttons([Button("Yes")])\n```' });

  it("are drawn under the last turn and dropped the moment a newer message is in the thread", () => {
    const u = you("u");
    const a = reply("a", { phase: "done", textDone: true, text: "Done." });
    const c = chips("c");
    expect(listedItems({ items: [u, a, c] }).map((it) => it.id)).toEqual(["u", "a", "c"]);
    expect(listedItems({ items: [u, a, c, you("v", "Yes")] }).map((it) => it.id)).toEqual(["u", "a", "v"]);
  });

  it("are not drawn from a history that loads with newer turns after them", () => {
    const history = [you("u"), reply("a", { text: "One.", textDone: true }), chips("c"), you("v"), reply("b", { text: "Two.", textDone: true })];
    expect(listedItems({ items: history }).map((it) => it.id)).toEqual(["u", "a", "v", "b"]);
  });

  it("keep the same array while only a streamed reply grows", () => {
    const base = [you("u"), reply("a", { phase: "done", textDone: true, text: "Done." }), chips("c"), you("v")];
    const first = listedItems({ items: [...base, reply("b", { text: "H" })] });
    expect(listedItems({ items: [...base, reply("b", { text: "He", textAt: 2 })] })).toBe(first);
    expect(first.map((it) => it.id)).toEqual(["u", "a", "v", "b"]);
  });
});
