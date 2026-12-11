// Where a question shows is decided from the conversation's own snapshot, in one pass, whatever order the screen's lists fill in: a side chat's
// question, open when the app launches, is under its own chat's message and never in the chat that happens to be on screen (core/chat/asks-by-chat.ts).
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { asksOf, elsewhereOf } from "../../core/chat/asks-by-chat.ts";
import type { SocketLike } from "../../core/chat/connection.ts";
import { ChatStore, type ChatStore as Store } from "../../core/chat/store.ts";
import { cardsWaiting } from "../../nav/accessory/waiting.ts";
import { answerLive, attach, endLive, liveChat, sendLive, showThread } from "./live-chat.ts";
import { openAsks } from "./open-asks.ts";
import type { ChatItem } from "./store.ts";
import { newMemo, threadItems } from "./thread-map.ts";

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
    if (!decoded.ok) throw new Error(`refused: ${decoded.code}`);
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
    for (const frame of frames) this.onmessage?.({ data: encodeServerFrame(frame, MINOR) });
  }
}

const said = (seq: number, text: string, thread?: string): ServerFrame =>
  ({ type: "message", seq, at: AT + seq, from: "sylo", text, messageId: `m-${seq}`, ...(thread === undefined ? {} : { thread }) }) as ServerFrame;
const wrote = (seq: number, text: string, thread?: string): ServerFrame =>
  ({ type: "message", seq, at: AT + seq, from: "person", text, clientMessageId: `c-${seq}`, ...(thread === undefined ? {} : { thread }) }) as ServerFrame;
const question = (cardId: string, thread?: string): ServerFrame =>
  ({
    type: "card",
    cardId,
    kind: "choice",
    state: "open",
    title: "Which table?",
    options: [
      { id: "a", label: "Window" },
      { id: "b", label: "Bar" },
    ],
    multiple: false,
    ...(thread === undefined ? {} : { thread }),
  }) as ServerFrame;

/**
 * The rows of the chat on screen as `mirrorNow` draws them (features/chat/link.ts): the one snapshot's rows for `thread`, with the memo that
 * outlives each draw. The sidebar's list is not an input: where a question shows is the snapshot's own fact.
 */
const rows = (store: ChatStore, thread: string | null) => threadItems(store.getSnapshot(), liveChat()?.memo ?? newMemo(), Date.now(), thread).items;

/** The questions in the rows, by the reply each sits under. */
const questionsShown = (store: ChatStore, thread: string | null) =>
  rows(store, thread).flatMap((row) => (row.kind === "assistant" ? (row.requests ?? []).map((r) => [row.id, r.request.id] as const) : []));

/** A chat that has just launched, side-1 asking a question while the main chat is on screen: nothing of the sidebar's list is filled yet. */
async function launched(cards: ServerFrame[] = [question("q-side", "side-1")]) {
  const sockets: FakeSocket[] = [];
  const store = new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    socket: (url, protocols) => {
      const socket = new FakeSocket(url, protocols);
      sockets.push(socket);
      return socket;
    },
    newId: () => "msg",
    random: () => 0.5,
    now: () => AT,
  });
  store.start();
  await vi.waitFor(() => expect(sockets.at(-1)).toBeDefined());
  const socket = sockets.at(-1) as FakeSocket;
  socket.accept();
  socket.receive(
    { type: "welcome", minor: MINOR, latestSeq: 3, serverMinor: MINOR },
    { type: "presence", state: "idle", since: AT },
    wrote(1, "Anything today?"),
    said(2, "Nothing yet."),
    wrote(3, "Plan a dinner", "side-1"),
    said(4, "Which table?", "side-1"),
    ...cards,
    { type: "pong" },
  );
  const unlink = attach(store, vi.fn(), "acct");
  return { store, socket, unlink };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
  vi.setSystemTime(AT);
});
afterEach(() => {
  endLive();
  vi.useRealTimers();
});

/** What the chat's badge counts of the rows (store `waitingCount`). */
const asksIn = (items: readonly ChatItem[]) => items.reduce((sum, it) => sum + (it.kind === "assistant" ? openAsks(it).length : 0), 0);
const badge = (store: Store) => cardsWaiting({ ...store.getSnapshot(), confirmCards: [...store.confirmCards.values()] }, liveChat()?.thread ?? null);

describe("a side chat's question at launch, with the main chat on screen", () => {
  it("is in none of the main chat's rows, and the badge counts it once, as waiting in side-1", async () => {
    const t = await launched();
    expect(questionsShown(t.store, null)).toEqual([]);
    expect(asksIn(rows(t.store, null))).toBe(0);
    expect(asksOf(t.store.getSnapshot(), null).map((ask) => [ask.id, ask.thread])).toEqual([["q-side", "side-1"]]);
    expect(badge(t.store)).toBe(1);
    t.unlink();
  });

  it("sits under its own chat's message when that chat comes on screen, not in an empty bubble at the bottom, and goes back to nothing in main", async () => {
    const t = await launched();
    // the main chat is drawn first, as at launch, then side-1: a draw in one chat pins nothing the other uses
    expect(questionsShown(t.store, null)).toEqual([]);
    expect(questionsShown(t.store, "side-1")).toEqual([["s:m-4", "q-side"]]);
    expect(asksIn(rows(t.store, "side-1"))).toBe(1);
    showThread("side-1");
    expect(badge(t.store)).toBe(0);
    expect(questionsShown(t.store, null)).toEqual([]);
    t.unlink();
  });

  it("is not settled by words written in the main chat: the server closes a chat's questions by the chat the words go to (rule 222)", async () => {
    const t = await launched();
    rows(t.store, null);
    sendLive("Not today, thanks.");
    expect(t.store.getSnapshot().cards.map((card) => card.cardId)).toEqual(["q-side"]);
    expect(t.store.getSnapshot().settledCards.has("q-side")).toBe(false);
    expect(elsewhereOf(asksOf(t.store.getSnapshot(), null), null)).toEqual({ thread: "side-1", count: 1 });
    t.unlink();
  });

  it("answered in side-1, stops waiting everywhere at once", async () => {
    const t = await launched();
    showThread("side-1");
    rows(t.store, "side-1");
    answerLive("q-side", "done", ["a"]);
    expect(t.socket.sent.some((frame) => frame.type === "card_answer")).toBe(true);
    showThread(null);
    expect(elsewhereOf(asksOf(t.store.getSnapshot(), null), null)).toBeNull();
    expect(badge(t.store)).toBe(0);
    t.unlink();
  });
});

describe("a question in a chat that can't be opened", () => {
  it("shows in the chat on screen, once, and words written there leave it open: the server closes a chat's questions by the chat the words go to", async () => {
    // side-9 holds no message and is not kept: nobody can open it, so its question is answered where the person is
    const t = await launched([question("q-lost", "side-9")]);
    expect(questionsShown(t.store, null).map(([, id]) => id)).toEqual(["q-lost"]);
    expect(asksIn(rows(t.store, null))).toBe(1);
    expect(badge(t.store)).toBe(0);
    sendLive("Not today, thanks.");
    expect(t.store.getSnapshot().cards.map((card) => card.cardId)).toEqual(["q-lost"]);
    expect(t.store.getSnapshot().settledCards.has("q-lost")).toBe(false);
    expect(asksIn(rows(t.store, null))).toBe(1);
    t.unlink();
  });
});

/** Every question and receipt in the rows: the row each sits under, that row's words, the question's id and how it stands. */
const everyAsk = (store: ChatStore, thread: string | null) =>
  rows(store, thread).flatMap((row) =>
    row.kind === "assistant" ? (row.requests ?? []).map((r) => [row.id, row.text, r.request.id, r.answer?.outcome ?? "open"] as const) : [],
  );

describe("the receipt of a question that shows in a chat only because its own chat can't be opened", () => {
  it("stays under the reply the question was under, in the chat it was turned down in, and is no empty bubble in any other chat", async () => {
    const t = await launched([question("q-lost", "side-9")]);
    expect(everyAsk(t.store, null)).toEqual([["s:m-2", "Nothing yet.", "q-lost", "open"]]);
    answerLive("q-lost", "declined");
    expect(everyAsk(t.store, null)).toEqual([["s:m-2", "Nothing yet.", "q-lost", "declined"]]);
    showThread("side-1");
    expect(everyAsk(t.store, "side-1")).toEqual([]);
    expect(rows(t.store, "side-1").map((row) => row.id)).toEqual(["p:c-3", "s:m-4"]);
    expect(rows(t.store, null).map((row) => row.id)).toEqual(["p:c-1", "s:m-2"]);
    t.unlink();
  });

  it("is kept where it was answered when an answer brings its chat back: the question and its receipt do not move to a chat nobody was in", async () => {
    const t = await launched([question("q-lost", "side-9")]);
    everyAsk(t.store, null);
    answerLive("q-lost", "done", ["a"]);
    // the answer is the person's message in side-9, so that chat can be opened from now on
    expect(
      t.store
        .getSnapshot()
        .items.filter((it) => (it as { thread?: string }).thread === "side-9")
        .map((it) => [it.kind, (it as { text?: string }).text]),
    ).toEqual([["person", "Window"]]);
    expect(everyAsk(t.store, null)).toEqual([["s:m-2", "Nothing yet.", "q-lost", "done"]]);
    expect(everyAsk(t.store, "side-9")).toEqual([]);
    t.unlink();
  });

  it("is kept for a question words answered in the chat it was drawn in, and for none that was never drawn", async () => {
    const t = await launched([question("q-main"), question("q-never", "side-1")]);
    everyAsk(t.store, null);
    sendLive("Not today.");
    expect(everyAsk(t.store, null)).toEqual([["s:m-2", "Nothing yet.", "q-main", "yourself"]]);
    expect([...(liveChat()?.memo.answered.keys() ?? [])]).toEqual(["q-main"]);
    t.unlink();
  });

  it("is kept under the reply it was pinned to, not the latest reply, when it is answered after a later one", async () => {
    const t = await launched();
    showThread("side-1");
    expect(everyAsk(t.store, "side-1")).toEqual([["s:m-4", "Which table?", "q-side", "open"]]);
    t.socket.receive(said(5, "Also, what time?", "side-1"));
    answerLive("q-side", "declined");
    expect(everyAsk(t.store, "side-1")).toEqual([["s:m-4", "Which table?", "q-side", "declined"]]);
    t.unlink();
  });

  it("is none, and no empty bubble, for a question answered before it was ever drawn in its own chat", async () => {
    const t = await launched();
    // main is on screen, so side-1's question is never drawn; a call's quick reply answers it (features/call/link.ts)
    everyAsk(t.store, null);
    answerLive("q-side", "declined");
    showThread("side-1");
    expect(everyAsk(t.store, "side-1")).toEqual([]);
    expect(rows(t.store, "side-1").map((row) => row.id)).toEqual(["p:c-3", "s:m-4"]);
    t.unlink();
  });

  it("is drawn in the chat the question now stands in, never in the one it left: a fallback question whose own chat opens leaves no stand behind", async () => {
    const t = await launched([question("q-lost", "side-9")]);
    everyAsk(t.store, null);
    // Sylo writes in side-9: that chat can be opened now, and the question leaves main for it
    t.socket.receive(said(5, "About that table.", "side-9"));
    expect(everyAsk(t.store, null)).toEqual([]);
    answerLive("q-lost", "done", ["a"]);
    expect(everyAsk(t.store, null)).toEqual([]);
    t.unlink();
  });
});

describe("a side chat being erased while its question is open", () => {
  it("moves the question to the chat on screen under its latest reply, at once: nothing waits where nobody can reach it, and the badge counts none", async () => {
    const t = await launched();
    showThread("side-1");
    expect(questionsShown(t.store, "side-1")).toEqual([["s:m-4", "q-side"]]);
    showThread(null);
    const itemsBefore = t.store.getSnapshot().items;
    expect(elsewhereOf(asksOf(t.store.getSnapshot(), null), null)).toEqual({ thread: "side-1", count: 1 });
    t.store.eraseThread("side-1");
    const erasing = t.store.getSnapshot();
    // the conversation's items did not change, only which chats can be opened: the reading of them must follow
    expect(erasing.items).toBe(itemsBefore);
    expect(erasing.erasing).toContain("side-1");
    expect(elsewhereOf(asksOf(erasing, null), null)).toBeNull();
    expect(everyAsk(t.store, null)).toEqual([["s:m-2", "Nothing yet.", "q-side", "open"]]);
    expect(badge(t.store)).toBe(0);
    t.unlink();
  });

  it("leaves nothing of the question in an empty bubble when the card was pinned in the erased chat first", async () => {
    const t = await launched();
    showThread("side-1");
    everyAsk(t.store, "side-1");
    showThread(null);
    t.store.eraseThread("side-1");
    expect(everyAsk(t.store, null)).toEqual([["s:m-2", "Nothing yet.", "q-side", "open"]]);
    expect(rows(t.store, null).map((row) => row.id)).toEqual(["p:c-1", "s:m-2"]);
    t.unlink();
  });
});
