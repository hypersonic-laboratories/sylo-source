// A socket the runtime still answers while your Sylo's object no longer takes its frames: the runtime answers the exact keepalive alone, so only a
// barrier, which the object answers after the frames before it, tells the two apart. A fake socket whose runtime and object answer separately.
import { encodeServerFrame } from "@sylo/protocol/client/codec";
import { PING_WIRE, PONG_WIRE, type ServerFrame } from "@sylo/protocol/client/frames";
import { BARRIER_WIRE, ChatSession, SESSION_MINOR } from "@sylo/protocol/client/session";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Connection, type ConnectionObserver, type SocketLike } from "./connection.ts";

const AT = 1_700_000_000_000;

class EdgeSocket implements SocketLike {
  readyState = 0;
  protocol = "";
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  closedWith: number | undefined;
  readonly sent: string[] = [];
  /** Whether your Sylo's object takes this socket's frames: the runtime answers the keepalive either way. */
  objectTakes = true;

  send(data: string): void {
    this.sent.push(data);
    if (data === PING_WIRE || (data === BARRIER_WIRE && this.objectTakes)) {
      setTimeout(() => this.readyState === 1 && this.onmessage?.({ data: PONG_WIRE }), 50);
    }
  }

  close(code?: number): void {
    this.closedWith = code;
    this.readyState = 3;
  }

  accept(): void {
    this.readyState = 1;
    this.protocol = "sylo";
    this.onopen?.({});
  }

  say(frame: ServerFrame): void {
    this.onmessage?.({ data: encodeServerFrame(frame, SESSION_MINOR) });
  }

  barriers(): number {
    return this.sent.filter((frame) => frame === BARRIER_WIRE).length;
  }
}

function setup() {
  const sockets: EdgeSocket[] = [];
  const timedOut: string[] = [];
  const observer: ConnectionObserver = {
    opened: () => undefined,
    closed: () => undefined,
    wrongProtocol: () => undefined,
    noCredentials: () => undefined,
    timedOut: (stage) => void timedOut.push(stage),
    received: () => undefined,
    sent: () => undefined,
  };
  let next = 0;
  const session = new ChatSession({ afterSeq: 0, newId: () => `msg-${++next}` });
  const connection = new Connection({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    session,
    onStep: () => undefined,
    onStatus: () => undefined,
    probe: () => Promise.resolve(true),
    observer,
    socket: () => {
      const socket = new EdgeSocket();
      sockets.push(socket);
      return socket;
    },
  });
  return { connection, session, sockets, timedOut };
}

/** The latest socket opened and synced: its welcome heard and the sync's barrier answered. */
async function opened(t: ReturnType<typeof setup>): Promise<EdgeSocket> {
  await vi.advanceTimersByTimeAsync(0);
  const socket = t.sockets.at(-1) as EdgeSocket;
  socket.accept();
  socket.say({ type: "welcome", minor: 0, latestSeq: 0 });
  await vi.advanceTimersByTimeAsync(200);
  expect(t.session.isSyncing).toBe(false);
  return socket;
}

function sendsOf(socket: EdgeSocket): string[] {
  return socket.sent.filter((frame) => frame.includes('"type":"send"'));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"], now: AT });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a socket your Sylo no longer takes frames from", () => {
  it("is given up while a message waits for its ack, and the next socket sends the message again under its id", async () => {
    const t = setup();
    t.connection.start();
    const first = await opened(t);
    first.objectTakes = false;
    t.connection.apply(t.session.send("Still there?"));
    expect(sendsOf(first)).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(40_000);
    expect(first.barriers()).toBeGreaterThan(1);
    expect(first.closedWith).toBe(1000);
    expect(t.timedOut).toContain("barrier");
    const second = await opened(t);
    expect(sendsOf(second)).toHaveLength(1);
    expect(sendsOf(second)[0]).toContain('"clientMessageId":"msg-1"');
  });

  it("is given up while a reply is under way and your Sylo has gone quiet, so the next sync carries the reply", async () => {
    const t = setup();
    t.connection.start();
    const first = await opened(t);
    first.say({ type: "presence", state: "thinking", since: AT });
    first.objectTakes = false;
    await vi.advanceTimersByTimeAsync(40_000);
    expect(first.closedWith).toBe(1000);
    expect(t.sockets).toHaveLength(2);
  });

  it("is kept while the object answers its barrier, and asked again only after another silence", async () => {
    const t = setup();
    t.connection.start();
    const socket = await opened(t);
    // a message your Sylo never acknowledges, on a socket it still takes frames from
    t.connection.apply(t.session.send("Never acked"));
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(socket.closedWith).toBeUndefined();
    expect(t.sockets).toHaveLength(1);
    // the sync's own barrier, then one at most for each 15 seconds of silence
    expect(socket.barriers()).toBeGreaterThan(2);
    expect(socket.barriers()).toBeLessThanOrEqual(1 + (5 * 60_000) / 15_000);
  });

  it("is never asked about with a barrier while your Sylo owes it nothing", async () => {
    const t = setup();
    t.connection.start();
    const socket = await opened(t);
    socket.objectTakes = false;
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    // only the sync's own: an idle socket costs the object nothing, and the runtime's answers keep it
    expect(socket.barriers()).toBe(1);
    expect(socket.closedWith).toBeUndefined();
  });
});
