import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import {
  type AroundMessage,
  type ClientFrame,
  MESSAGE_DELETE_MINOR,
  MESSAGES_AROUND_MINOR,
  MESSAGES_NEWEST_MINOR,
  type ServerFrame,
} from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SocketLike } from "./connection.ts";
import { ChatStore } from "./store.ts";

const AT = Date.UTC(2026, 9, 6, 12, 0, 0);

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
    // the edge's runtime answers a ping without waking anyone
    if (decoded.frame.type === "ping") {
      setTimeout(() => this.receive({ type: "pong" }), 50);
    }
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
      this.onmessage?.({ data: encodeServerFrame(frame) });
    }
  }
}

const line = (seq: number): AroundMessage =>
  (seq % 2 === 0
    ? { seq, at: AT + seq, from: "sylo", text: `line ${seq}`, messageId: `m-${seq}` }
    : { seq, at: AT + seq, from: "person", text: `line ${seq}`, clientMessageId: `c-${seq}` }) as AroundMessage;
const run = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, n) => line(from + n));

/** A connection whose sync replayed 301 to 305 of a conversation that has 305 messages. */
async function connected(minor: number) {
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
    { type: "welcome", minor, latestSeq: 305, serverMinor: minor },
    { type: "presence", state: "idle", since: AT },
    ...run(301, 305).map((m) => ({ type: "message", ...m }) as ServerFrame),
    { type: "pong" },
  );
  const asked = () => socket.sent.filter((f) => f.type === "messages_around");
  const texts = () => store.getSnapshot().items.flatMap((item) => ("text" in item ? [item.text] : []));
  return { store, socket, asked, texts };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
  vi.setSystemTime(AT);
});
afterEach(() => vi.useRealTimers());

describe("reading history from the store", () => {
  it("asks for the page before the oldest message and shows it above, without moving the sync's own place", async () => {
    const t = await connected(MESSAGES_AROUND_MINOR);
    expect(t.texts()).toEqual(["line 301", "line 302", "line 303", "line 304", "line 305"]);
    const read = t.store.readHistory({ kind: "earlier" });
    expect(t.store.getSnapshot().history?.reading).toBe(true);
    const ask = t.asked().at(-1);
    expect(ask).toMatchObject({ type: "messages_around", seq: 301, before: 20, after: 0 });
    t.socket.receive({
      type: "messages_page",
      requestId: (ask as { requestId: string }).requestId,
      messages: run(281, 301),
      found: true,
      moreBefore: true,
      moreAfter: true,
    });
    await expect(read).resolves.toBe("added");
    expect(t.texts()[0]).toBe("line 281");
    expect(t.texts()).toHaveLength(25);
    expect(t.store.getSnapshot().history?.reading).toBe(false);
  });

  it("asks once for a kind of read however often it is asked", async () => {
    const t = await connected(MESSAGES_AROUND_MINOR);
    const first = t.store.readHistory({ kind: "earlier" });
    const second = t.store.readHistory({ kind: "earlier" });
    expect(t.asked()).toHaveLength(1);
    const ask = t.asked()[0] as { requestId: string };
    t.socket.receive({ type: "messages_page", requestId: ask.requestId, messages: run(281, 301), found: true, moreBefore: true, moreAfter: true });
    await expect(Promise.all([first, second])).resolves.toEqual(["added", "added"]);
  });

  it("opens a window around an old message, reads on, and goes back to the live end", async () => {
    const t = await connected(MESSAGES_AROUND_MINOR);
    const opening = t.store.readHistory({ kind: "window", seq: 50 });
    const ask = t.asked().at(-1) as { requestId: string };
    t.socket.receive({ type: "messages_page", requestId: ask.requestId, messages: run(30, 70), found: true, moreBefore: true, moreAfter: true });
    await expect(opening).resolves.toBe("added");
    expect(t.store.getSnapshot().history?.window).toMatchObject({ lo: 30, hi: 70 });
    expect(t.texts()[0]).toBe("line 30");
    expect(t.texts()).not.toContain("line 305");

    const newer = t.store.readHistory({ kind: "newer" });
    expect(t.asked().at(-1)).toMatchObject({ seq: 70, before: 0, after: 20 });
    t.socket.receive({
      type: "messages_page",
      requestId: (t.asked().at(-1) as { requestId: string }).requestId,
      messages: run(70, 90),
      found: true,
      moreBefore: true,
      moreAfter: true,
    });
    await expect(newer).resolves.toBe("added");
    expect(t.texts().at(-1)).toBe("line 90");

    t.store.closeHistoryWindow();
    expect(t.store.getSnapshot().history?.window).toBeUndefined();
    expect(t.texts()).toEqual(["line 301", "line 302", "line 303", "line 304", "line 305"]);
  });

  it("says later when the Sylo is busy, and gone for a message it does not keep", async () => {
    const t = await connected(MESSAGES_AROUND_MINOR);
    const busy = t.store.readHistory({ kind: "earlier" });
    const ask = t.asked().at(-1) as { requestId: string };
    t.socket.receive({ type: "messages_page", requestId: ask.requestId, messages: [], found: false, moreBefore: false, moreAfter: false, code: "busy" });
    await expect(busy).resolves.toBe("later");
    const gone = t.store.readHistory({ kind: "window", seq: 7 });
    t.socket.receive({
      type: "messages_page",
      requestId: (t.asked().at(-1) as { requestId: string }).requestId,
      messages: [],
      found: false,
      moreBefore: false,
      moreAfter: false,
      code: "gone",
    });
    await expect(gone).resolves.toBe("gone");
  });

  it("answers later when no page comes", async () => {
    const t = await connected(MESSAGES_AROUND_MINOR);
    const read = t.store.readHistory({ kind: "earlier" });
    await vi.advanceTimersByTimeAsync(12_000);
    await expect(read).resolves.toBe("later");
    expect(t.store.getSnapshot().history?.reading).toBe(false);
  });

  it("says unsupported to a Sylo that does not read messages around", async () => {
    const t = await connected(MESSAGES_AROUND_MINOR - 1);
    await expect(t.store.readHistory({ kind: "earlier" })).resolves.toBe("unsupported");
    expect(t.asked()).toHaveLength(0);
  });

  it("counts connections for the screen: an answer of offline or unsupported holds until the next welcome", async () => {
    const t = await connected(MESSAGES_AROUND_MINOR - 1);
    const first = t.store.getSnapshot().history?.connection ?? -1;
    expect(first).toBeGreaterThan(0);
    await expect(t.store.readHistory({ kind: "earlier" })).resolves.toBe("unsupported");
    // nothing about asking again moves it
    await expect(t.store.readHistory({ kind: "earlier" })).resolves.toBe("unsupported");
    expect(t.store.getSnapshot().history?.connection).toBe(first);
    // a new welcome (a reconnect) is a new connection
    t.socket.receive({ type: "welcome", minor: MESSAGES_AROUND_MINOR, latestSeq: 305, serverMinor: MESSAGES_AROUND_MINOR });
    expect(t.store.getSnapshot().history?.connection).toBe(first + 1);
  });

  it("in an offline spell every read answers offline at once, with no frame sent: the answer a screen must not ask again for", async () => {
    const t = await connected(MESSAGES_AROUND_MINOR);
    const sent = t.socket.sent.length;
    t.socket.readyState = 3;
    t.socket.onclose?.({ code: 1006, reason: "" } as never);
    for (let i = 0; i < 3; i += 1) {
      await expect(t.store.readHistory({ kind: "earlier" })).resolves.toBe("offline");
    }
    expect(t.socket.sent).toHaveLength(sent);
  });

  it("a side thread this device just began is known empty: its newest page is not asked for, and the screen has read it", async () => {
    const t = await connected(MESSAGES_NEWEST_MINOR);
    t.store.startedThread("side-new");
    expect(t.store.getSnapshot().history?.opened.has("side-new")).toBe(true);
    await expect(t.store.readHistory({ kind: "latest", thread: "side-new" })).resolves.toBe("end");
    expect(t.asked().filter((f) => (f as { thread?: string }).thread === "side-new")).toHaveLength(0);
    // another thread is still read as before
    expect(t.store.getSnapshot().history?.opened.has("side-other")).toBe(false);
  });

  it("its first message ends it, and a new connection reads it again", async () => {
    const t = await connected(MESSAGES_NEWEST_MINOR);
    t.store.startedThread("side-new");
    t.socket.receive({ type: "message", ...line(306), thread: "side-new" } as ServerFrame);
    expect(t.store.getSnapshot().history?.opened.has("side-new")).toBe(false);
    // a thread that has a message is not "just begun" again
    t.store.startedThread("side-new");
    expect(t.store.getSnapshot().history?.opened.has("side-new")).toBe(false);
    t.store.startedThread("side-fresh");
    expect(t.store.getSnapshot().history?.opened.has("side-fresh")).toBe(true);
    t.socket.receive({ type: "welcome", minor: MESSAGES_NEWEST_MINOR, latestSeq: 306, serverMinor: MESSAGES_NEWEST_MINOR });
    expect(t.store.getSnapshot().history?.opened.has("side-fresh")).toBe(false);
  });

  // Breaks if a page read back holds a message deleted for good: the history may still have it (it lags), and the transcript shows it again.
  it("never brings back a message deleted for good, though the page read back still has it", async () => {
    const t = await connected(MESSAGE_DELETE_MINOR);
    // deleted on another device, while this one showed only the newest five
    t.socket.receive({ type: "message_deleted", seq: 306, at: AT, message: 290 });
    const read = t.store.readHistory({ kind: "earlier" });
    const ask = t.asked().at(-1) as { requestId: string };
    t.socket.receive({ type: "messages_page", requestId: ask.requestId, messages: run(281, 301), found: true, moreBefore: true, moreAfter: true });
    await expect(read).resolves.toBe("added");
    expect(t.texts()).toContain("line 289");
    expect(t.texts()).not.toContain("line 290");
    expect(t.texts()).toContain("line 291");
  });

  // Breaks if a page read back holds what a side thread's erasure took: the history may still have it, and the erased words show again.
  it("never brings back a side thread's messages from before its erasure, and shows what came after it", async () => {
    const t = await connected(MESSAGES_NEWEST_MINOR);
    t.socket.receive({ type: "thread_erased", seq: 306, at: AT, thread: "side-1" });
    t.socket.receive({ type: "message", ...line(307), thread: "side-1" } as ServerFrame);
    const read = t.store.readHistory({ kind: "earlier", thread: "side-1" });
    const ask = t.asked().at(-1) as { requestId: string; seq?: number };
    expect(ask).toMatchObject({ seq: 307, thread: "side-1" });
    t.socket.receive({
      type: "messages_page",
      requestId: ask.requestId,
      messages: [line(200), line(250), line(307)],
      found: true,
      moreBefore: false,
      moreAfter: true,
    });
    await read;
    const side = t.store
      .getSnapshot()
      .items.filter((item) => "thread" in item && item.thread === "side-1")
      .map((item) => ("text" in item ? item.text : item.kind));
    expect(side).toEqual(["line 307"]);
  });
});
