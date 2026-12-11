// The person's display preferences through the chat store (client protocol, rule 1000): a change shows at once and is sent, the server's word is told apart from this
// device's own change over it, and a connection below the minor sends nothing.
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { PREFS_MINOR } from "@sylo/protocol/client/prefs";
import { SESSION_MINOR } from "@sylo/protocol/client/session";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SocketLike } from "./connection.ts";
import { ChatStore } from "./store.ts";

const AT = Date.UTC(2026, 10, 2, 12, 0, 0);

/** A WebSocket that never touches the network: the test opens it and feeds it frames, as the edge would. */
class FakeSocket implements SocketLike {
  readyState = 0;
  protocol = "";
  readonly sent: ClientFrame[] = [];
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;

  send(data: string): void {
    const decoded = decodeClientFrame(data);
    if (!decoded.ok) {
      throw new Error(`the app wrote a frame the server would refuse: ${decoded.code}`);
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
      this.onmessage?.({ data: encodeServerFrame(frame, SESSION_MINOR) });
    }
  }
}

async function opened(minor = SESSION_MINOR, ...synced: ServerFrame[]): Promise<{ store: ChatStore; socket: FakeSocket }> {
  const sockets: FakeSocket[] = [];
  let next = 0;
  const store = new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    socket: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
    newId: () => {
      next += 1;
      return `msg-${next}`;
    },
    random: () => 0.5,
    now: () => AT,
  });
  store.start();
  await vi.waitFor(() => expect(sockets.at(-1)).toBeDefined());
  const socket = sockets.at(-1);
  if (socket === undefined) {
    throw new Error("no socket");
  }
  socket.accept();
  socket.receive({ type: "welcome", minor, latestSeq: 0, serverMinor: minor }, { type: "presence", state: "idle", since: AT }, ...synced, { type: "pong" });
  return { store, socket };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
  vi.setSystemTime(AT);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the preferences in the chat store", () => {
  it("holds nothing until your Sylo says something or the person changes something", async () => {
    const { store } = await opened();
    expect(store.takesPrefs).toBe(true);
    expect(store.getSnapshot().prefsView).toBeUndefined();
    expect(store.getSnapshot().prefsHeld).toBeUndefined();
    store.stop();
  });

  it("shows what your Sylo said from the sync, held and shown alike", async () => {
    const { store } = await opened(SESSION_MINOR, { type: "prefs", mepediaGraph: "facts", at: AT });
    expect(store.getSnapshot().prefsView).toEqual({ mepediaGraph: "facts" });
    expect(store.getSnapshot().prefsHeld).toEqual({ mepediaGraph: "facts" });
    store.stop();
  });

  it("shows a change at once and sends it, and tells it apart from your Sylo's word until your Sylo shows it back", async () => {
    const { store, socket } = await opened(SESSION_MINOR, { type: "prefs", mepediaGraph: "pages", at: AT });
    const before = store.getSnapshot();
    store.setPrefs({ mepediaGraph: "facts" });
    expect(socket.sent.at(-1)).toEqual({ type: "prefs_set", mepediaGraph: "facts" });
    expect(store.getSnapshot().prefsView).toEqual({ mepediaGraph: "facts" });
    expect(store.getSnapshot().prefsHeld).toEqual({ mepediaGraph: "pages" });
    // the held part is the same object while it says the same
    expect(store.getSnapshot().prefsHeld).toBe(before.prefsHeld);
    socket.receive({ type: "prefs", mepediaGraph: "facts", at: AT + 1 });
    expect(store.getSnapshot().prefsView).toEqual({ mepediaGraph: "facts" });
    expect(store.getSnapshot().prefsHeld).toEqual({ mepediaGraph: "facts" });
    store.stop();
  });

  it("sends nothing on a connection below the minor, and still shows the change", async () => {
    const { store, socket } = await opened(PREFS_MINOR - 1);
    expect(store.takesPrefs).toBe(false);
    store.setPrefs({ mepediaGraph: "facts" });
    expect(socket.sent.some((frame) => frame.type === "prefs_set")).toBe(false);
    expect(store.getSnapshot().prefsView).toEqual({ mepediaGraph: "facts" });
    store.stop();
  });
});
