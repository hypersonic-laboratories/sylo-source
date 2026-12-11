import { describe, expect, it } from "vitest";
import { askFacts } from "../../core/chat/asks.fixtures";
import { asksOf } from "../../core/chat/asks-by-chat";
import { asksIn, askThreadsKey } from "../../features/chat/approval/live";

import { cardsWaiting, type WaitingFacts } from "./waiting";

const none: WaitingFacts = askFacts({ chats: ["side-1", "side-2", "side-3"] });
const routine = (cardId: string, thread?: string) => ({ card: { cardId, ...(thread === undefined ? {} : { thread }) }, answer: { kind: "idle" } });

describe("cards waiting beyond the shown chat", () => {
  it("is nothing when nothing waits", () => {
    expect(cardsWaiting(none, null)).toBe(0);
  });

  it("counts an open confirm card in a chat other than the one on screen, and counts the shown chat's own too: it is a docked card", () => {
    const confirmCards = [
      { cardId: "a", state: "open" },
      { cardId: "b", state: "allowed" },
      { cardId: "c", thread: "side-1", state: "open" },
    ];
    expect(cardsWaiting({ ...none, confirmCards }, null)).toBe(2);
    expect(cardsWaiting({ ...none, confirmCards }, "side-1")).toBe(2);
  });

  it("counts every routine card waiting for a signature, a side chat's too, but not a look", () => {
    const routineCards = [routine("r1"), routine("r2", "side-1"), { card: { cardId: "r3", look: true }, answer: { kind: "idle" } }];
    expect(cardsWaiting({ ...none, routineCards }, null)).toBe(2);
    expect(cardsWaiting({ ...none, routineCards }, "side-2")).toBe(2);
  });

  it("counts an approval in another chat but not one in the chat on screen", () => {
    const approvals = [{ cardId: "a" }, { cardId: "b", thread: "side-1" }, { cardId: "c", thread: "side-2" }];
    expect(cardsWaiting({ ...none, approvals }, null)).toBe(2);
    expect(cardsWaiting({ ...none, approvals }, "side-1")).toBe(2);
    expect(cardsWaiting({ ...none, approvals }, "side-3")).toBe(3);
  });

  it("counts a question in another chat, in the main chat or a side chat, but not one in the chat on screen", () => {
    const cards = [{ cardId: "q1" }, { cardId: "q2", thread: "side-1" }, { cardId: "q3", thread: "side-2" }];
    expect(cardsWaiting({ ...none, cards }, null)).toBe(2);
    expect(cardsWaiting({ ...none, cards }, "side-1")).toBe(2);
    expect(cardsWaiting({ ...none, cards }, "side-3")).toBe(3);
  });

  it("counts approvals and questions from the one list the sidebar's dots read", () => {
    const facts: WaitingFacts = { ...none, approvals: [{ cardId: "a", thread: "side-1" }], cards: [{ cardId: "q", thread: "side-1" }] };
    expect(cardsWaiting(facts, null)).toBe(2);
    expect(cardsWaiting(facts, "side-1")).toBe(0);
    const marked = askThreadsKey(asksOf(facts, null));
    for (const shown of [null, "side-1", "side-2"]) {
      expect(cardsWaiting(facts, shown) > 0).toBe(asksIn(marked, "side-1") && shown !== "side-1");
    }
  });
  it("counts a question in a chat that can't be opened where the person is, so it is never counted twice", () => {
    // side-9 is not one of the conversation's chats (or is erased): the rows show its question in the chat on screen, so it is not another chat's
    const cards = [{ cardId: "q1", thread: "side-9" }];
    expect(cardsWaiting({ ...none, cards }, null)).toBe(0);
    expect(cardsWaiting({ ...none, cards }, "side-1")).toBe(0);
    // the same question once its chat can be opened is waiting in a chat other than the one on screen
    const open = { ...none, ...askFacts({ cards, chats: ["side-9"] }) };
    expect(cardsWaiting(open, null)).toBe(1);
    const erased = { ...none, ...askFacts({ cards, chats: ["side-9"], erased: ["side-9"] }) };
    expect(cardsWaiting(erased, null)).toBe(0);
  });

  it("does not count an approval whose answer is on its way, and counts it again when it is refused", () => {
    const approvals = [{ cardId: "a", thread: "side-1" }];
    expect(cardsWaiting({ ...none, approvals }, null)).toBe(1);
    expect(cardsWaiting({ ...none, approvals, settledCards: new Set(["a"]) }, null)).toBe(0);
  });
});
