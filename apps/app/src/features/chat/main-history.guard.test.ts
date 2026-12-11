/**
 * The chat on screen loads its own newest texts whenever it holds none, whatever else it draws (2026-11-12, staging: the main chat showed only
 * cards because the sync's newest 200 messages were all in side chats). Driven through the real store, the mirror (`showHistory`) and `nextRead`:
 * the screen's cards stand in as rows with no message behind them. Reverting `bare` (nextRead asking only for a chat with no row) fails each case.
 */
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import { type AroundMessage, type ClientFrame, MESSAGES_NEWEST_MINOR, type ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SocketLike } from "@/core/chat/connection";
import { ChatStore } from "@/core/chat/store";
import { showHistory, useHistoryView } from "./history-view";
import { nextRead } from "./scroll-history";

const AT = Date.UTC(2026, 10, 12, 12, 0, 0);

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
    if (decoded.frame.type === "ping") setTimeout(() => this.receive({ type: "pong" }), 50);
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
    for (const frame of frames) this.onmessage?.({ data: encodeServerFrame(frame) });
  }
}

const line = (seq: number): AroundMessage =>
  (seq % 2 === 0
    ? { seq, at: AT + seq, from: "sylo", text: `line ${seq}`, messageId: `m-${seq}` }
    : { seq, at: AT + seq, from: "person", text: `line ${seq}`, clientMessageId: `c-${seq}` }) as AroundMessage;
const run = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, n) => line(from + n));

/** The sync's newest messages are all in `side-1` (as for an account whose last 200 were side-chat messages); the main chat and `side-2` have none. */
async function syncedInSideChats() {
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
  socket.receive(
    { type: "welcome", minor: MESSAGES_NEWEST_MINOR, latestSeq: 6491, serverMinor: MESSAGES_NEWEST_MINOR },
    { type: "presence", state: "idle", since: AT },
    ...run(6487, 6491).map((m) => ({ type: "message", ...m, thread: "side-1" }) as ServerFrame),
    { type: "pong" },
  );
  const asked = () => socket.sent.filter((f) => f.type === "messages_around") as { requestId: string; seq?: number; thread?: string; newest?: true }[];
  /** What the screen mirrors (features/chat/link.ts) for the chat on `thread`. */
  const mirror = (thread: string | null) => {
    showHistory(store.getSnapshot().history, thread);
    return useHistoryView.getState();
  };
  const answer = (requestId: string, messages: AroundMessage[], moreBefore: boolean) =>
    socket.receive({ type: "messages_page", requestId, messages, found: messages.length > 0, moreBefore, moreAfter: false });
  const own = (thread?: string) =>
    store
      .getSnapshot()
      .items.filter((i) => "text" in i && (thread === undefined ? !("thread" in i) || i.thread === undefined : "thread" in i && i.thread === thread));
  return { store, socket, asked, mirror, answer, own };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
  vi.setSystemTime(AT);
  useHistoryView.setState({
    windowed: false,
    before: false,
    after: false,
    exhausted: new Set(),
    opened: new Set(),
    bare: false,
    reading: false,
    connection: 0,
  });
});
afterEach(() => vi.useRealTimers());

// what the main chat draws with no message of its own: a running-task card and receipts (rows that stand on events, not messages)
const cards = [{ id: "started:run-1" }, { id: "receipt:rem-1" }, { id: "receipt:dream-1" }];
const visible = ["started:run-1"];

describe("the main chat holding only cards while the sync is all side-chat messages", () => {
  it("reads its newest texts, then pages earlier from them", async () => {
    const t = await syncedInSideChats();
    const view = t.mirror(null);
    expect(view.bare).toBe(true);
    // the cards are rows: the old rule (a chat with no row) never asks
    const read = nextRead(cards, visible, view, null);
    expect(read).toEqual({ kind: "latest" });
    const pending = t.store.readHistory(read as { kind: "latest" });
    const latest = t.asked().at(-1);
    expect(latest).toMatchObject({ newest: true });
    expect(latest?.thread).toBeUndefined();
    t.answer((latest as { requestId: string }).requestId, run(6001, 6020), true);
    await expect(pending).resolves.toBe("added");
    expect(t.own()).toHaveLength(20);
    // the newest page is held: the chat is no longer bare, it asks no more on this connection, and earlier paging starts from the page
    const after = t.mirror(null);
    expect(after.bare).toBe(false);
    expect(nextRead([...cards, ...t.own().map((_, n) => ({ id: `own-${n}` }))], visible, after, null)).toEqual({ kind: "earlier" });
    const earlier = t.store.readHistory({ kind: "earlier" });
    expect(t.asked().at(-1)).toMatchObject({ seq: 6001, before: 20, after: 0 });
    t.answer((t.asked().at(-1) as { requestId: string }).requestId, run(5981, 6000), true);
    await expect(earlier).resolves.toBe("added");
    expect(t.own()).toHaveLength(40);
  });

  it("does not ask again once its newest page was read and held nothing (nothing is read in a loop)", async () => {
    const t = await syncedInSideChats();
    const pending = t.store.readHistory({ kind: "latest" });
    t.socket.receive({
      type: "messages_page",
      requestId: (t.asked().at(-1) as { requestId: string }).requestId,
      messages: [],
      found: false,
      moreBefore: false,
      moreAfter: false,
      code: "gone",
    });
    await expect(pending).resolves.toBe("gone");
    const view = t.mirror(null);
    expect(view.bare).toBe(true);
    expect(nextRead(cards, visible, view, null)).toBeNull();
  });
});

describe("a side chat holding only cards while the sync has none of its messages", () => {
  it("reads its own newest texts, then pages earlier from them", async () => {
    const t = await syncedInSideChats();
    const view = t.mirror("side-2");
    expect(view.bare).toBe(true);
    const read = nextRead(cards, visible, view, "side-2");
    expect(read).toEqual({ kind: "latest", thread: "side-2" });
    const pending = t.store.readHistory(read as { kind: "latest"; thread: string });
    const latest = t.asked().at(-1);
    expect(latest).toMatchObject({ newest: true, thread: "side-2" });
    t.answer((latest as { requestId: string }).requestId, run(5001, 5020), true);
    await expect(pending).resolves.toBe("added");
    const after = t.mirror("side-2");
    expect(after.bare).toBe(false);
    expect(nextRead([...cards, ...t.own("side-2").map((_, n) => ({ id: `own-${n}` }))], visible, after, "side-2")).toEqual({
      kind: "earlier",
      thread: "side-2",
    });
    void t.store.readHistory({ kind: "earlier", thread: "side-2" });
    expect(t.asked().at(-1)).toMatchObject({ seq: 5001, thread: "side-2", before: 20, after: 0 });
  });

  it("a side chat that does hold its messages is not bare, whatever the other chats hold", async () => {
    const t = await syncedInSideChats();
    expect(t.mirror("side-1").bare).toBe(false);
    expect(t.mirror(null).bare).toBe(true);
  });
});
