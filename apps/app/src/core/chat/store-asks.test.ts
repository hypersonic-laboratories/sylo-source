// "Settled here" is one fact, the store's: a question the person answered, turned down or answered in words is no longer waiting, and every
// reader of what waits where (the rows, the sidebar's dots, the Chat badge, "Needs you") reads the open cards that leave it out.
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { asksOf, asksOutside, elsewhereOf } from "./asks-by-chat.ts";
import type { SocketLike } from "./connection.ts";
import { ChatStore } from "./store.ts";

const AT = Date.UTC(2026, 9, 6, 12, 0, 0);
const MINOR = 201;

class FakeSocket implements SocketLike {
  readyState = 0;
  protocol = "";
  readonly sent: ClientFrame[] = [];
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  readonly url: string;
  readonly protocols: string[];
  constructor(url: string, protocols: string[]) {
    this.url = url;
    this.protocols = protocols;
  }
  send(data: string): void {
    const decoded = decodeClientFrame(data);
    if (!decoded.ok) {
      throw new Error(`refused: ${decoded.code}`);
    }
    this.sent.push(decoded.frame);
  }
  close(): void {
    this.readyState = 3;
  }
  accept(): void {
    this.readyState = 1;
    this.protocol = "sylo";
    this.onopen?.({});
  }
  receive(...frames: ServerFrame[]): void {
    for (const frame of frames) {
      this.onmessage?.({ data: encodeServerFrame(frame, MINOR) });
    }
  }
}

const question = (cardId: string, thread?: string): ServerFrame => ({
  type: "card",
  cardId,
  kind: "choice",
  state: "open",
  title: "Which day?",
  options: [
    { id: "fri", label: "Friday" },
    { id: "sat", label: "Saturday" },
  ],
  multiple: false,
  ...(thread === undefined ? {} : { thread }),
});

async function withQuestion(thread: string | undefined = "side-1") {
  let next = 0;
  const sockets: FakeSocket[] = [];
  const store = new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    socket: (url, protocols) => {
      const socket = new FakeSocket(url, protocols);
      sockets.push(socket);
      return socket;
    },
    newId: () => `msg-${++next}`,
    random: () => 0.5,
    now: () => AT,
  });
  store.start();
  await vi.waitFor(() => expect(sockets.at(-1)).toBeDefined());
  const socket = sockets.at(-1) as FakeSocket;
  socket.accept();
  socket.receive({ type: "welcome", minor: MINOR, latestSeq: 0, serverMinor: MINOR }, { type: "presence", state: "idle", since: AT }, question("q1", thread), {
    type: "pong",
  });
  // the side chat the question was asked in holds a message, which is what makes it one the conversation has (core/chat/asks-by-chat.ts `reachOf`)
  if (thread !== undefined) {
    store.send("Plan the trip", { thread });
  }
  // what the readers of "what waits where" see, from the main chat's seat
  const waiting = () => asksOutside(asksOf(store.getSnapshot(), null), null).length;
  return { store, socket, waiting };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
  vi.setSystemTime(AT);
});
afterEach(() => vi.useRealTimers());

describe("a question settled on this device", () => {
  it("waits in its chat until the person settles it", async () => {
    const t = await withQuestion();
    expect(t.store.getSnapshot().cards.map((card) => card.cardId)).toEqual(["q1"]);
    expect(t.waiting()).toBe(1);
    expect(elsewhereOf(asksOf(t.store.getSnapshot(), null), null)).toEqual({ thread: "side-1", count: 1 });
  });

  it("stops waiting when it is turned down (Not now), which tells your Sylo nothing", async () => {
    const t = await withQuestion();
    t.store.settleCard("q1");
    expect(t.store.getSnapshot().cards).toEqual([]);
    expect(t.store.getSnapshot().settledCards.has("q1")).toBe(true);
    expect(t.waiting()).toBe(0);
    expect(elsewhereOf(asksOf(t.store.getSnapshot(), null), null)).toBeNull();
    expect(t.socket.sent.some((frame) => frame.type === "card_answer")).toBe(false);
  });

  it("stops waiting while its answer is on its way, before your Sylo has said anything", async () => {
    const t = await withQuestion();
    t.store.answer("q1", ["sat"]);
    expect(t.socket.sent.filter((frame) => frame.type === "card_answer")).toHaveLength(1);
    expect(t.store.getSnapshot().cards).toEqual([]);
    expect(t.waiting()).toBe(0);
  });

  it("waits again when your Sylo refuses the answer, for the person to answer once more", async () => {
    const t = await withQuestion();
    t.store.answer("q1", ["sat"]);
    const sent = t.socket.sent.find((frame) => frame.type === "card_answer");
    t.socket.receive({ type: "error", code: "invalid_frame", version: "1.0", clientMessageId: sent?.clientMessageId ?? "" } as ServerFrame);
    expect(t.store.getSnapshot().cards.map((card) => card.cardId)).toEqual(["q1"]);
    expect(t.store.getSnapshot().settledCards.has("q1")).toBe(false);
    expect(t.waiting()).toBe(1);
  });

  it("keeps waiting when the answer cannot be sent: an option the card doesn't have, or a card the chat doesn't hold", async () => {
    const t = await withQuestion();
    t.store.answer("q1", ["sunday"]);
    expect(t.store.getSnapshot().notice).toMatchObject({ kind: "not_sent", problem: "bad_choice" });
    expect(t.store.getSnapshot().settledCards.has("q1")).toBe(false);
    expect(t.store.getSnapshot().cards.map((card) => card.cardId)).toEqual(["q1"]);
    expect(t.waiting()).toBe(1);
    t.store.answer("q-gone", ["sat"]);
    expect(t.store.getSnapshot().notice).toMatchObject({ kind: "not_sent", problem: "no_card" });
    expect(t.store.getSnapshot().settledCards.has("q-gone")).toBe(false);
    expect(t.socket.sent.some((frame) => frame.type === "card_answer")).toBe(false);
  });

  it("stays settled after your Sylo closes the card, so its receipt stays", async () => {
    const t = await withQuestion();
    t.store.answer("q1", ["sat"]);
    t.socket.receive({ ...(question("q1", "side-1") as object), state: "answered", chosen: ["sat"] } as ServerFrame);
    expect(t.store.getSnapshot().cards).toEqual([]);
    expect(t.store.getSnapshot().settledCards.has("q1")).toBe(true);
  });

  it("tells an answer given on another device, with its choices, from a card closed unanswered", async () => {
    const t = await withQuestion();
    t.socket.receive({ ...(question("q1", "side-1") as object), state: "answered", chosen: ["sat"] } as ServerFrame);
    expect(t.store.getSnapshot().cards).toEqual([]);
    expect(t.store.getSnapshot().settledCards.has("q1")).toBe(false);
    expect(t.store.getSnapshot().answeredCards.get("q1")).toEqual(["sat"]);
    t.socket.receive({ ...(question("q2", "side-1") as object), state: "closed" } as ServerFrame);
    expect(t.store.getSnapshot().answeredCards.has("q2")).toBe(false);
  });
});

const approval = (thread: string | undefined = "side-1"): ServerFrame =>
  ({
    type: "card",
    cardId: "ap-1",
    kind: "approval",
    state: "open",
    action: "YWN0aW9u",
    expires: AT + 60_000,
    ...(thread === undefined ? {} : { thread }),
  }) as ServerFrame;

/** A chat with an approval open in side-1, and the person looking at the main chat. */
async function withApproval() {
  const t = await withQuestion("side-1");
  t.socket.receive(approval());
  const waiting = () => asksOf(t.store.getSnapshot(), null).filter((ask) => ask.kind === "approval");
  return { ...t, waiting };
}

describe("an approval answered on this device", () => {
  it("waits in its chat until the person answers it", async () => {
    const t = await withApproval();
    expect(t.store.getSnapshot().approvals.map((view) => view.cardId)).toEqual(["ap-1"]);
    expect(t.store.getSnapshot().settledCards.has("ap-1")).toBe(false);
    expect(t.waiting()).toEqual([{ kind: "approval", id: "ap-1", thread: "side-1" }]);
  });

  it("stops waiting once a decision is on its way, though the card stays for its state to show", async () => {
    const t = await withApproval();
    // the decline is made with no connection: it is on its way, and the card still shows
    t.socket.readyState = 3;
    t.socket.onclose?.({ code: 1006, reason: "" } as never);
    t.store.decline("ap-1");
    expect(t.store.getSnapshot().approvals[0]?.answer).toEqual({ kind: "sending", decision: "decline" });
    expect(t.store.getSnapshot().settledCards.has("ap-1")).toBe(true);
    expect(t.waiting()).toEqual([]);
    // nothing else waits, so no reader away from side-1 has anything to say ("Needs you", the badge, the sidebar's dots)
    t.store.settleCard("q1");
    expect(elsewhereOf(asksOf(t.store.getSnapshot(), null), null)).toBeNull();
  });

  it("waits again when your Sylo refuses the decision", async () => {
    const t = await withApproval();
    t.store.settleCard("q1");
    t.store.decline("ap-1");
    expect(t.waiting()).toEqual([]);
    t.socket.receive({ type: "approval_refused", cardId: "ap-1", code: "approval_used_up" });
    expect(t.store.getSnapshot().approvals[0]?.answer).toEqual({ kind: "refused", code: "approval_used_up" });
    expect(t.store.getSnapshot().settledCards.has("ap-1")).toBe(false);
    expect(elsewhereOf(asksOf(t.store.getSnapshot(), null), null)).toEqual({ thread: "side-1", count: 1 });
  });
});
