// What the screen is handed while a reply streams (./list-items.ts): the same array while only the words grew, and the new one for every other change
// of a row, even one that arrives in the same update as more words. A row the screen kept stale would show the old status, step or card.
import { beforeEach, describe, expect, it } from "vitest";
import { forgetListed, listedItems, listItems } from "./list-items";
import type { ChatItem } from "./store";

const reply = (id: string, over: Record<string, unknown> = {}) =>
  ({ kind: "assistant", id, phase: "writing", steps: [], text: "", textAt: 0, textDone: false, startedAt: 1, ...over }) as unknown as ChatItem;
const done = (id: string, over: Record<string, unknown> = {}) => reply(id, { phase: "done", textDone: true, text: "whole", ...over });
const you = (id: string, over: Record<string, unknown> = {}) => ({ kind: "user", id, text: "hi", delivery: "sent", at: 1, ...over }) as unknown as ChatItem;
const textOf = (items: readonly ChatItem[], id: string) => (items.find((it) => it.id === id) as unknown as { text: string }).text;

beforeEach(forgetListed);

describe("a row never misses a real change while a reply streams", () => {
  // each of these happens to a reply that is still being written, with more words arriving in the same update
  const changes: [string, Record<string, unknown>][] = [
    ["a step starts", { steps: [{ id: "s1", state: "running" }] }],
    ["an approval is asked", { approval: { id: "ap", kind: "send" } }],
    ["cards arrive", { cards: [{ id: "c" }], cardOrder: ["c"], cardsAt: 5 }],
    ["the server names the message (a late `message` frame)", { serverId: "m1", seq: 4 }],
    ["the reply is replaced whole", { replaced: 1 }],
    ["the turn fails", { phase: "failed", failure: "general" }],
    ["a receipt is noted", { noted: [{ id: "n" }] }],
    ["a reaction is set", { reaction: "heart" }],
    ["a browser card opens", { browser: { closedAt: null } }],
    ["a step's nested state changes", { steps: [{ id: "s1", state: "done", actions: [{ id: "a" }] }] }],
  ];
  for (const [what, over] of changes) {
    it(`hands the screen the new array when ${what}, with the newest words`, () => {
      const was = [you("u"), reply("a", { text: "He" })];
      const now = [was[0], reply("a", { text: "Hello", textAt: 9, ...over })];
      const out = listItems(was, now);
      expect(out).toBe(now);
      expect(textOf(out, "a")).toBe("Hello");
    });
  }

  it("takes a late `message` frame for an earlier, finished reply that lands after the next reply's words", () => {
    const u = you("u");
    const a = done("a");
    const first = [u, a, reply("b", { text: "Nex" })];
    expect(listedItems({ items: first })).toBe(first);
    // the next reply's words keep arriving: the screen keeps its array (the store keeps the object of a row that did not change)
    expect(listedItems({ items: [u, a, reply("b", { text: "Next", textAt: 3 })] })).toBe(first);
    // then rule 22's late frame names reply a: its row changed, so does the array, and it carries b's newest words
    const late = [u, done("a", { serverId: "m-a", seq: 7 }), reply("b", { text: "Next one", textAt: 4 })];
    const out = listedItems({ items: late });
    expect(out).toBe(late);
    expect(textOf(out, "b")).toBe("Next one");
  });

  it("does not let an older array's words leak back after another change", () => {
    const u = you("u");
    const s1 = [u, reply("a", { text: "H" })];
    expect(listedItems({ items: s1 })).toBe(s1);
    const edited = [you("u", { text: "edited" }), reply("a", { text: "Hel" })];
    expect(listedItems({ items: edited })).toBe(edited);
    // words go on: the screen's array is now the edited one, not s1
    expect(listedItems({ items: [edited[0], reply("a", { text: "Hell", textAt: 2 })] })).toBe(edited);
    expect(listedItems({ items: [edited[0], reply("a", { text: "Hello", textAt: 3 })] })).toBe(edited);
  });

  it("keeps the array while two replies of one burst both only grow, and not when either finishes", () => {
    const u = you("u");
    const was = [u, reply("a", { text: "A" }), reply("b", { text: "B" })];
    expect(listItems(was, [u, reply("a", { text: "Ab", textAt: 2 }), reply("b", { text: "Bc", textAt: 2 })])).toBe(was);
    const finish = [u, reply("a", { text: "Ab", textDone: true, phase: "done" }), reply("b", { text: "Bc" })];
    expect(listItems(was, finish)).toBe(finish);
  });

  it("is new for a message of yours changing while a reply grows (sent, not sent, attachments, deleted)", () => {
    const a = reply("a", { text: "He" });
    const grown = reply("a", { text: "Hello", textAt: 9 });
    const sending = [you("u", { delivery: "sending" }), a];
    const sent = [you("u", { delivery: "not_sent" }), grown];
    expect(listItems(sending, sent)).toBe(sent);
    const withFile = [you("u", { attachments: [{ kind: "image" }] }), grown];
    expect(listItems(sending, withFile)).toBe(withFile);
    // deleted: shorter array
    expect(listItems(sending, [grown])).toEqual([grown]);
  });

  it("is new for another thread with the same number of rows", () => {
    const was = [you("u1"), reply("a1", { text: "He" })];
    const other = [you("u2"), reply("a2", { text: "He" })];
    expect(listItems(was, other)).toBe(other);
  });

  it("is new when a finished reply is back to being written (a regenerate) or its words end", () => {
    const wasDone = [you("u"), done("a")];
    const again = [wasDone[0], reply("a", { text: "whole", phase: "writing" })];
    expect(listItems(wasDone, again)).toBe(again);
  });
});
