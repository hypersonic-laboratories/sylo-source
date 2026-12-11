// Remote's link over a real chat connection: a read of a session asks to follow it only on a connection whose welcome said `remote_follow`, and a
// `remote_moved` the connection hears reaches Remote.
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { SESSION_MINOR } from "@sylo/protocol/client/session";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { SocketLike } from "@/core/chat/connection";
import { ChatStore } from "@/core/chat/store";
import { createCodeLink } from "./link";
import { createLive } from "./live";
import type { Session } from "./model";

// (one id for one ask: an ask under an id that is out joins that wait and sends nothing)
vi.mock("@/core/platform/random", () => {
  let next = 0;
  return { newId: () => `id-${++next}` };
});

const AT = Date.UTC(2026, 9, 6, 12, 0, 0);
const SESSION = "3f2c1a9e-5b7d-4c21-9e8f-0a1b2c3d4e5f";
const session: Session = {
  key: SESSION,
  hostId: "h1",
  run: undefined,
  session: SESSION,
  folder: "~/a",
  title: "t",
  state: "waiting",
  at: 1,
  harness: "claude",
};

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
    if (!decoded.ok) throw new Error(`refused: ${decoded.code}`);
    this.sent.push(decoded.frame);
  }
  close(): void {
    this.readyState = 3;
  }
  hear(frame: ServerFrame, caps: readonly string[]): void {
    this.onmessage?.({ data: encodeServerFrame(frame, { minor: SESSION_MINOR, caps: new Set(caps) }) });
  }
}

beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] }));
afterEach(() => vi.useRealTimers());

async function connected(caps: readonly string[]) {
  const sockets: FakeSocket[] = [];
  const store = new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    socket: () => {
      const socket = new FakeSocket();
      sockets.push(socket);
      return socket;
    },
    newId: () => "msg-1",
    random: () => 0.5,
    now: () => AT,
  });
  store.start();
  await vi.waitFor(() => expect(sockets[0]).toBeDefined());
  const socket = sockets[0] as FakeSocket;
  socket.readyState = 1;
  socket.protocol = "sylo";
  socket.onopen?.({});
  socket.hear({ type: "welcome", minor: SESSION_MINOR, latestSeq: 0, serverMinor: SESSION_MINOR, caps: [...caps] } as ServerFrame, caps);
  socket.hear({ type: "presence", state: "idle", since: AT }, caps);
  socket.hear({ type: "pong" }, caps);
  return { store, socket };
}

describe("Remote's link over the chat connection", () => {
  it("sends follow on the read of a session when the connection speaks remote_follow", async () => {
    const { store, socket } = await connected(["remote_follow"]);
    expect(store.takesRemoteFollow).toBe(true);
    const source = createLive(createCodeLink(store));
    expect(source.takesFollow?.()).toBe(true);
    void source.readTail?.(session, { last: true }, true);
    void source.read(session, 4, true);
    const reads = socket.sent.filter((frame) => frame.type === "remote_read");
    expect(reads).toMatchObject([
      { session: SESSION, last: true, follow: true },
      { session: SESSION, after: 4, follow: true },
    ]);
    source.dispose();
  });

  it("sends no follow on a connection that did not speak remote_follow", async () => {
    const { store, socket } = await connected([]);
    expect(store.takesRemoteFollow).toBe(false);
    const source = createLive(createCodeLink(store));
    expect(source.takesFollow?.()).toBe(false);
    void source.read(session, 4, true);
    const reads = socket.sent.filter((frame) => frame.type === "remote_read");
    expect(reads).toHaveLength(1);
    expect(reads[0]).not.toHaveProperty("follow");
    source.dispose();
  });

  it("tells Remote of a remote_moved the connection hears", async () => {
    const { store, socket } = await connected(["remote_follow"]);
    const source = createLive(createCodeLink(store));
    const told: unknown[] = [];
    source.moved?.((moved) => told.push(moved));
    socket.hear({ type: "remote_moved", hostId: "h1", session: SESSION } as ServerFrame, ["remote_follow"]);
    expect(told).toEqual([{ hostId: "h1", session: SESSION }]);
    source.dispose();
  });
});
