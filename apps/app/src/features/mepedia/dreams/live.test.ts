// The nightly tidy's cards, driven the way the app drives them: src/core's real chat store over a socket that never touches the network, a pretend Sylo
// on its far end that tells the cards in its sync and answers as the edge does (../noted/pretend), and the live holder the group reads (./live).
import { DREAM_MINOR, REBUILD_MINOR } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { ChatStore } from "../../../core/chat/store";
import { type PretendDream, PretendSylo } from "../noted/pretend";
import { LiveDreams } from "./live";
import { SampleDreams } from "./sample";
import { dreamsView } from "./view";

const CARDS: PretendDream[] = [
  { id: "dream-page", kind: "page", title: "A page for Maple Street Clinic", facts: 3, subject: { name: "Maple Street Clinic", kind: "place" } },
  { id: "dream-link", kind: "link", title: "Link Dana Reyes and Northside Climbing", facts: 4 },
];

function chatOn(sylo: PretendSylo) {
  let ids = 0;
  return new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    socket: () => sylo.socket(),
    newId: () => `msg-${++ids}`,
    random: () => 0.5,
    now: () => Date.now(),
  });
}

async function signedIn(minor = DREAM_MINOR, open = true) {
  const sylo = new PretendSylo({ now: () => Date.now(), minor, dreams: CARDS, after: 20 });
  const chat = chatOn(sylo);
  let ops = 0;
  const live = new LiveDreams({ newId: () => `op-${++ops}` });
  live.link(chat);
  chat.start();
  await vi.waitFor(() => expect(sylo.latest).toBeDefined());
  if (open) sylo.latest?.open();
  return { sylo, chat, live };
}

const sentDreams = (sylo: PretendSylo) => sylo.askedDreams;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date", "queueMicrotask"] });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the cards told in the sync", () => {
  test("shows each proposed card with the words your Sylo built, oldest first", async () => {
    const { live } = await signedIn();
    await vi.waitFor(() => expect(live.getState().cards).toHaveLength(2));
    expect(live.getState().cards.map((card) => [card.id, card.kind, card.title, card.detail, card.status])).toEqual([
      ["dream-page", "page", "A page for Maple Street Clinic", "From 3 things noted", "open"],
      ["dream-link", "link", "Link Dana Reyes and Northside Climbing", "From 4 things noted", "open"],
    ]);
  });

  test("a Sylo below the minor tells none", async () => {
    const { live } = await signedIn(REBUILD_MINOR);
    await vi.advanceTimersByTimeAsync(100);
    expect(live.getState().cards).toEqual([]);
  });

  test("the newest change of a card is its state: a card told kept or dropped is gone, and an older tale of it brings nothing back", async () => {
    const { sylo, live } = await signedIn();
    await vi.waitFor(() => expect(live.getState().cards).toHaveLength(2));
    const told = (change: string, at: number) =>
      sylo.say({
        type: "receipt",
        kind: "dream",
        target: "dream-page",
        change,
        at,
        turn: "dream",
        standing: "current",
        shown: { kind: "page", title: "A page for Maple Street Clinic", detail: "From 3 things noted", refs: [1, 2, 3] },
      });
    const at = Date.now();
    told("kept", at + 1000);
    expect(live.getState().cards.map((card) => card.id)).toEqual(["dream-link"]);
    told("proposed", at + 500);
    expect(live.getState().cards.map((card) => card.id)).toEqual(["dream-link"]);
    told("proposed", at + 2000);
    expect(live.getState().cards.map((card) => card.id)).toEqual(["dream-link", "dream-page"]);
  });

  test("passes by a card whose words it cannot read", async () => {
    const { sylo, live } = await signedIn();
    await vi.waitFor(() => expect(live.getState().cards).toHaveLength(2));
    sylo.say({
      type: "receipt",
      kind: "dream",
      target: "dream-y",
      change: "proposed",
      at: Date.now() + 5,
      turn: "dream",
      standing: "current",
      shown: { kind: "odd" },
    });
    expect(live.getState().cards).toHaveLength(2);
  });
});

describe("keeping or dropping a card", () => {
  test("marks it answering, sends the one frame, and the answer settles it: kept and dropped cards go", async () => {
    const { sylo, live } = await signedIn();
    await vi.waitFor(() => expect(live.getState().cards).toHaveLength(2));
    live.answer("dream-page", true);
    live.answer("dream-page", true);
    expect(live.getState().cards.find((card) => card.id === "dream-page")?.status).toBe("answering");
    expect(sentDreams(sylo)).toEqual([{ type: "dream_answer", opId: "op-1", proposal: "dream-page", keep: true }]);
    await vi.advanceTimersByTimeAsync(30);
    expect(live.getState().cards.map((card) => card.id)).toEqual(["dream-link"]);
    expect(live.getState().last).toEqual({ outcome: "kept" });
    live.answer("dream-link", false);
    await vi.advanceTimersByTimeAsync(30);
    expect(live.getState().cards).toEqual([]);
    expect(live.getState().last).toEqual({ outcome: "dropped" });
    expect(sentDreams(sylo)).toHaveLength(2);
  });

  test("a card that is not open, or is not known, sends nothing", async () => {
    const { sylo, live } = await signedIn();
    await vi.waitFor(() => expect(live.getState().cards).toHaveLength(2));
    live.answer("nothing-here", true);
    expect(sentDreams(sylo)).toEqual([]);
  });

  test("an answer to a card that is no longer open leaves it with a plain line and no press", async () => {
    const { sylo, live } = await signedIn();
    await vi.waitFor(() => expect(live.getState().cards).toHaveLength(2));
    // another device answers first: the pretend Sylo has settled the card, and this device has not been told yet
    sylo.refuseDreams("dream-link");
    live.answer("dream-link", true);
    await vi.advanceTimersByTimeAsync(30);
    const card = live.getState().cards.find((each) => each.id === "dream-link");
    expect(card?.status).toBe("gone");
    const view = dreamsView(live.getState(), "Sylo").cards.find((each) => each.id === "dream-link");
    expect(view?.line).toBe("This one is no longer open.");
    expect(view?.canAnswer).toBe(false);
    live.answer("dream-link", false);
    expect(sentDreams(sylo)).toHaveLength(1);
  });

  test("not connected: says so, sends nothing, and the card can be tried again", async () => {
    const { sylo, live } = await signedIn(DREAM_MINOR, false);
    await vi.advanceTimersByTimeAsync(10);
    // a sync is only told once the connection is open, so the card arrives with it
    sylo.latest?.open();
    await vi.waitFor(() => expect(live.getState().cards).toHaveLength(2));
    sylo.latest?.drop();
    await vi.advanceTimersByTimeAsync(10);
    live.answer("dream-page", true);
    expect(live.getState().cards[0]?.status).toBe("offline");
    expect(sentDreams(sylo)).toEqual([]);
    expect(dreamsView(live.getState(), "Sylo").cards[0]?.line).toBe("Not connected to Sylo. Try again when it is back.");
    expect(dreamsView(live.getState(), "Sylo").cards[0]?.canAnswer).toBe(true);
  });

  test("a connection that drops with the answer on its way leaves the card offline", async () => {
    const { sylo, live } = await signedIn();
    await vi.waitFor(() => expect(live.getState().cards).toHaveLength(2));
    live.answer("dream-page", true);
    sylo.latest?.drop();
    await vi.advanceTimersByTimeAsync(10);
    expect(live.getState().cards.find((card) => card.id === "dream-page")?.status).toBe("offline");
  });

  test("a Sylo that does not take it: says it needs to update", async () => {
    const { chat, live } = await signedIn();
    await vi.waitFor(() => expect(live.getState().cards).toHaveLength(2));
    Object.defineProperty(chat, "takesDreams", { get: () => false });
    live.answer("dream-page", true);
    expect(live.getState().cards[0]?.status).toBe("older");
    expect(dreamsView(live.getState(), "Sylo").cards[0]?.line).toBe("Sylo needs to update before it can do this.");
  });

  test("unlinking lets go of every card", async () => {
    const { chat, live } = await signedIn();
    await vi.waitFor(() => expect(live.getState().cards).toHaveLength(2));
    live.unlink(chat);
    expect(live.getState().cards).toEqual([]);
  });
});

describe("the sample build", () => {
  test("two pretend cards that go as they are answered", () => {
    const sample = new SampleDreams();
    expect(sample.getState().cards).toHaveLength(2);
    const heard = vi.fn();
    sample.subscribe(heard);
    sample.answer("sample-page", true);
    expect(sample.getState().cards.map((card) => card.id)).toEqual(["sample-link"]);
    expect(sample.getState().last).toEqual({ outcome: "kept" });
    expect(heard).toHaveBeenCalledTimes(1);
  });
});
