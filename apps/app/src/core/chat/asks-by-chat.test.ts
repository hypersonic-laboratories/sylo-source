import { describe, expect, it } from "vitest";
import { askFacts } from "./asks.fixtures.ts";
import { asksOf, asksOutside, asksOwnedBy, elsewhereOf, homeOf, openAsksByChat, openThreadsOf, ownedHere, reachOf } from "./asks-by-chat.ts";

const both = askFacts({
  approvals: [{ cardId: "a1" }, { cardId: "a2", thread: "side-1" }],
  cards: [{ cardId: "q1", thread: "side-1" }, { cardId: "q2" }],
  chats: ["side-1"],
});

describe("open asks by chat", () => {
  it("lists approvals and questions, each with the chat it waits in, and none is the main chat", () => {
    expect(asksOf(both, null)).toEqual([
      { kind: "approval", id: "a1", thread: null },
      { kind: "approval", id: "a2", thread: "side-1" },
      { kind: "question", id: "q1", thread: "side-1" },
      { kind: "question", id: "q2", thread: null },
    ]);
  });

  it("counts a sign-in that waits in the chat its task is in, for the sidebar's dot and the Needs you capsule", () => {
    const facts = askFacts({
      approvals: [{ cardId: "a1" }],
      signinAsks: [
        { runId: "run-1", requestId: "r1", thread: "side-1" },
        { runId: "run-2", requestId: "r2" },
      ],
      chats: ["side-1"],
    });
    expect(asksOf(facts, null)).toEqual([
      { kind: "approval", id: "a1", thread: null },
      { kind: "signin", id: "r1", thread: "side-1" },
      { kind: "signin", id: "r2", thread: null },
    ]);
    // on the main chat the sign-in of a side chat is away from it: the dot lights, and "Needs you" points there
    expect(elsewhereOf(asksOf(facts, null), null)).toEqual({ thread: "side-1", count: 1 });
    expect(elsewhereOf(asksOf(facts, "side-1"), "side-1")).toEqual({ thread: null, count: 2 });
    // none waiting, none counted: a snapshot with no sign-ins (or an answered one, which the chat leaves out of `signinAsks`) lights nothing
    expect(asksOf(askFacts({ chats: ["side-1"] }), null)).toEqual([]);
  });

  it("keeps those in a chat other than the one on screen", () => {
    const asks = asksOf(both, null);
    expect(asksOutside(asks, null).map((ask) => ask.id)).toEqual(["a2", "q1"]);
    expect(asksOutside(asks, "side-1").map((ask) => ask.id)).toEqual(["a1", "q2"]);
  });

  it("names the first chat away from the one on screen and counts the asks there, a question alike", () => {
    const one = askFacts({ cards: [{ cardId: "q1", thread: "side-1" }], chats: ["side-1"] });
    expect(elsewhereOf(asksOf(one, null), null)).toEqual({ thread: "side-1", count: 1 });
    expect(elsewhereOf(asksOf(one, "side-1"), "side-1")).toBeNull();
    expect(elsewhereOf(asksOf(both, "side-1"), "side-1")).toEqual({ thread: null, count: 2 });
  });

  it("places an ask in a side chat that can't be opened in the chat on screen, one place for every reader", () => {
    const facts = askFacts({
      approvals: [{ cardId: "a1", thread: "side-9" }],
      cards: [
        { cardId: "q1", thread: "side-9" },
        { cardId: "q2", thread: "side-2" },
      ],
      chats: ["side-1", "side-2"],
    });
    const asks = asksOf(facts, "side-1");
    expect(asks.map((ask) => [ask.id, ask.thread])).toEqual([
      ["a1", "side-1"],
      ["q1", "side-1"],
      ["q2", "side-2"],
    ]);
    expect(asksOutside(asks, "side-1").map((ask) => ask.id)).toEqual(["q2"]);
    expect(homeOf("side-9", { shown: null, canOpen: () => false })).toBeNull();
    expect(homeOf("side-2", { shown: null, canOpen: () => true })).toBe("side-2");
  });

  it("leaves out what this device settled, an approval with its answer on its way included", () => {
    const facts = askFacts({
      approvals: [{ cardId: "a1", thread: "side-1" }],
      cards: [{ cardId: "q1", thread: "side-1" }],
      settled: ["a1"],
      chats: ["side-1"],
    });
    // the approval is settled (its decision is on its way): only the question waits
    expect(asksOf(facts, null).map((ask) => ask.id)).toEqual(["q1"]);
    expect(elsewhereOf(asksOf(askFacts({ approvals: facts.approvals, settled: ["a1"], chats: ["side-1"] }), null), null)).toBeNull();
    // refused: it leaves the settled set and waits again
    expect(asksOf(askFacts({ approvals: facts.approvals, chats: ["side-1"] }), null).map((ask) => ask.id)).toEqual(["a1"]);
  });
});

describe("which chat owns an ask", () => {
  const facts = askFacts({
    approvals: [{ cardId: "a1" }, { cardId: "a2", thread: "side-1" }],
    cards: [{ cardId: "q1", thread: "side-1" }],
    routineCards: [
      { card: { cardId: "r1" }, answer: { kind: "idle" } },
      { card: { cardId: "r2", thread: "side-1" }, answer: { kind: "idle" } },
      { card: { cardId: "r3", thread: "side-1", look: true }, answer: { kind: "idle" } },
      { card: { cardId: "r4" }, answer: { kind: "sending" } },
    ],
    confirmCards: [
      { cardId: "c1", state: "open" },
      { cardId: "c2", thread: "side-1", state: "open" },
      { cardId: "c3", thread: "side-1", state: "declined" },
    ],
    chats: ["side-1"],
  });

  it("places a routine card and a confirm card as it places an approval, and leaves out a look, a card sent on its way and one no longer open", () => {
    expect(asksOf(facts, null).map((ask) => `${ask.kind}:${ask.id}:${ask.thread ?? "main"}`)).toEqual([
      "approval:a1:main",
      "approval:a2:side-1",
      "question:q1:side-1",
      "routine:r1:main",
      "routine:r2:side-1",
      "confirm:c1:main",
      "confirm:c2:side-1",
    ]);
  });

  it("gives each chat its own and no other's: Main owns none of a side chat's, whatever the kind", () => {
    const asks = asksOf(facts, null);
    expect(asksOwnedBy(asks, null).map((ask) => ask.id)).toEqual(["a1", "r1", "c1"]);
    expect(asksOwnedBy(asks, "side-1").map((ask) => ask.id)).toEqual(["a2", "q1", "r2", "c2"]);
  });

  it("filters a dock's cards by the chat they name, and shows one naming a chat nobody can open wherever the person is", () => {
    const cards = [{ id: "x" }, { id: "y", thread: "side-1" }, { id: "z", thread: "side-9" }];
    expect(ownedHere(cards, reachOf(facts, null)).map((card) => card.id)).toEqual(["x", "z"]);
    expect(ownedHere(cards, reachOf(facts, "side-1")).map((card) => card.id)).toEqual(["y", "z"]);
  });
});

describe("the chats that can be opened, from the snapshot", () => {
  it("are the ones the conversation holds, the ones kept by name, pin or archive, less those being erased or erased", () => {
    const facts = {
      ...askFacts({ chats: ["side-1", "side-2", "side-3", "side-4"], erasing: ["side-2"], erased: ["side-3"] }),
      threads: new Map([["side-5", { title: "Lisbon" }]]),
      threadChanges: new Map([["side-6", { pinned: true }]]),
    } as unknown as Parameters<typeof openThreadsOf>[0];
    expect([...openThreadsOf(facts)].sort()).toEqual(["side-1", "side-4", "side-5", "side-6"]);
    expect(reachOf(facts, null).canOpen("side-2")).toBe(false);
    expect(reachOf(facts, null).canOpen("side-4")).toBe(true);
  });

  it("answer the same set for a snapshot that changes nothing about them, so readers keep one", () => {
    const first = askFacts({ chats: ["side-1"] });
    const next = { ...askFacts({ chats: ["side-1"] }), items: [...first.items] };
    expect(openThreadsOf(next)).toBe(openThreadsOf(first));
  });

  it("send an ask in an erased chat to the chat on screen, since nobody can open it", () => {
    const facts = askFacts({ cards: [{ cardId: "q1", thread: "side-1" }], chats: ["side-1"], erased: ["side-1"] });
    expect(openAsksByChat(facts, reachOf(facts, null)).map((ask) => ask.thread)).toEqual([null]);
  });
});

describe("a browser task's hand-over", () => {
  it("waits in the chat that owns the task, and counts away from every other chat", () => {
    const facts = { ...askFacts({ chats: ["side-1"] }), handoffs: [{ runId: "run-1", thread: "side-1" }] };
    expect(asksOf(facts, null)).toEqual([{ kind: "handoff", id: "run-1", thread: "side-1" }]);
    expect(elsewhereOf(asksOf(facts, null), null)).toEqual({ thread: "side-1", count: 1 });
    expect(asksOwnedBy(asksOf(facts, "side-1"), "side-1")).toHaveLength(1);
  });
});
