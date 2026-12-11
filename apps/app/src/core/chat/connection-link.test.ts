// The connection's word on the link (`onLink`), which the header's "Offline" reads: found within seconds of a cut, and ended within seconds of the
// network's return, whatever the connection was doing when either happened. A fake socket, a fake health check and a fake NetInfo.
import { encodeServerFrame } from "@sylo/protocol/client/codec";
import { PING_WIRE, PONG_WIRE } from "@sylo/protocol/client/frames";
import { ChatSession, SESSION_MINOR } from "@sylo/protocol/client/session";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Connection, type ConnectionStatus, type NetworkEvents, type ProbeResult, type SocketLike } from "./connection.ts";

const AT = 1_700_000_000_000;

class FakeSocket implements SocketLike {
  readyState = 0;
  protocol = "";
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  closedWith: number | undefined;
  readonly sent: string[] = [];
  /** Whether the link carries a ping to the edge and its answer back: the runtime answers without waking anyone. */
  linkWorks: () => boolean = () => true;
  /** This one socket answers nothing (a quiet edge), whatever the link. */
  mute = false;
  /** How long an answer takes to come back. */
  pongDelay = 50;
  waitsOnHome = false;
  routesViaHome = false;
  /** Answers a ping within `send()` itself, as an in-page stand-in for your Sylo does; a real socket never does. */
  answersAtOnce: boolean = false;
  /** Told of each ping as it is sent. */
  pinged: (() => void) | undefined;
  /** When the latest ping was sent (ms since the epoch). */
  lastPingAt = -Infinity;
  /** When the app let go of the socket (ms since the epoch). */
  closedAt: number | undefined;

  send(data: string): void {
    this.sent.push(data);
    if (/"type":"ping"/.test(data)) {
      this.lastPingAt = Date.now();
      this.pinged?.();
      if (this.answersAtOnce) {
        this.pong();
        return;
      }
      setTimeout(() => {
        if (this.readyState === 1 && this.linkWorks() && !this.mute) {
          this.pong();
        }
      }, this.pongDelay);
    }
  }

  close(code?: number): void {
    this.closedWith = code;
    this.closedAt ??= Date.now();
    this.readyState = 3;
  }

  accept(): void {
    this.readyState = 1;
    this.protocol = "sylo";
    this.onopen?.({});
  }

  welcome(): void {
    this.onmessage?.({ data: encodeServerFrame({ type: "welcome", minor: 0, latestSeq: 0 }, SESSION_MINOR) });
  }

  /** The edge answers a ping, as the runtime does. */
  pong(): void {
    this.onmessage?.({ data: PONG_WIRE });
  }

  drop(code = 1006): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

/** A network the test cuts and restores: the health check and the tokens follow it, as the phone's own requests do. */
function setup(options: { readonly network?: boolean } = {}) {
  const sockets: FakeSocket[] = [];
  const statuses: ConnectionStatus[] = [];
  const links: { readonly down: boolean; readonly at: number }[] = [];
  const tokens: { resolve: (t: string) => void; reject: (e: unknown) => void }[] = [];
  const net: { up: boolean; probeResult?: () => ProbeResult | Promise<ProbeResult> } = { up: true };
  const probed: number[] = [];
  let listener: ((isOnline: boolean) => void) | undefined;
  const network: NetworkEvents = {
    subscribe: (l) => {
      listener = l;
      return () => {
        listener = undefined;
      };
    },
  };
  const t0 = Date.now();
  const session = new ChatSession({ afterSeq: 0, newId: () => "id" });
  const connection = new Connection({
    url: "wss://edge.example.com/connect",
    // a token request on a cut network never answers (a phone's HTTP has no timeout); on a working one it answers at once
    token: () =>
      net.up
        ? Promise.resolve("t".repeat(40))
        : new Promise<string>((resolve, reject) => {
            tokens.push({ resolve, reject });
          }),
    session,
    onStep: () => undefined,
    onStatus: (status) => void statuses.push(status),
    onLink: (down) => void links.push({ down, at: Date.now() - t0 }),
    probe: () => {
      probed.push(Date.now() - t0);
      // a cut network answers a health check by failing after its own moment, as the real one's abort does
      if (net.probeResult !== undefined) {
        return Promise.resolve(net.probeResult());
      }
      return net.up ? Promise.resolve(true) : new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 1500));
    },
    ...(options.network === true ? { network } : {}),
    socket: () => {
      const socket = new FakeSocket();
      socket.linkWorks = () => net.up;
      sockets.push(socket);
      return socket;
    },
  });
  return {
    connection,
    session,
    sockets,
    statuses,
    links,
    tokens,
    net,
    probed,
    emit: (isOnline: boolean) => listener?.(isOnline),
    isDown: () => links.at(-1)?.down === true,
    now: () => Date.now() - t0,
  };
}

/** An open, synced connection on a working network. */
async function opened(t: ReturnType<typeof setup>) {
  t.connection.start();
  await vi.advanceTimersByTimeAsync(0);
  const socket = t.sockets.at(-1) as FakeSocket;
  socket.accept();
  socket.welcome();
  // the sync's barrier is answered
  await vi.advanceTimersByTimeAsync(200);
  return socket;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a link that dies without a close", () => {
  it("is said down within three seconds, though the socket is kept for the rest of its wait", async () => {
    const t = setup();
    const socket = await opened(t);
    // a pong, then nothing: Wi-Fi with no way out, no close ever comes
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.links).toEqual([]);
    const cut = t.now();
    t.net.up = false;
    await vi.advanceTimersByTimeAsync(3_000);
    // the pings went unanswered
    expect(t.isDown()).toBe(true);
    expect((t.links.at(-1)?.at ?? Infinity) - cut).toBeLessThanOrEqual(3_000);
    expect(socket.closedWith).toBeUndefined();
  });

  it("is said up again by any frame, at once", async () => {
    const t = setup();
    const socket = await opened(t);
    t.net.up = false;
    await vi.advanceTimersByTimeAsync(3_500);
    expect(t.isDown()).toBe(true);
    socket.pong();
    expect(t.isDown()).toBe(false);
  });

  it("gives the socket up after its wait and says down throughout, however long the cut", async () => {
    const t = setup();
    const socket = await opened(t);
    t.net.up = false;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(socket.closedWith).toBe(1000);
    expect(t.isDown()).toBe(true);
    // said once, not again and again
    expect(t.links.filter((l) => l.down)).toHaveLength(1);
  });

  it("isn't said of a live link that answers its pings", async () => {
    const t = setup();
    const socket = await opened(t);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.links).toEqual([]);
    expect(socket.closedWith).toBeUndefined();
    // asked every second and a half or so while it is keen, then at the keepalive's pace: a few bytes each
    expect(socket.sent.filter((frame) => frame === PING_WIRE).length).toBeGreaterThan(10);
  });
});

/** The pings an open socket was sent in the next `ms` of time. */
async function pingsIn(socket: FakeSocket, ms: number): Promise<number> {
  const before = socket.sent.filter((frame) => frame === PING_WIRE).length;
  await vi.advanceTimersByTimeAsync(ms);
  return socket.sent.filter((frame) => frame === PING_WIRE).length - before;
}

describe("a connection with nothing to watch for", () => {
  it("asks about the socket at the keepalive's pace, so the phone's radio can rest, and every second or so while it has reason to", async () => {
    const t = setup();
    const socket = await opened(t);
    // just opened: keen
    expect(await pingsIn(socket, 15_000)).toBeGreaterThanOrEqual(8);
    // the keen window passes
    await vi.advanceTimersByTimeAsync(10_000);
    // calm: about one a half-minute, never one a second
    expect(await pingsIn(socket, 5 * 60_000)).toBeLessThanOrEqual(11);
    expect(await pingsIn(socket, 5 * 60_000)).toBeGreaterThanOrEqual(9);
    expect(t.links).toEqual([]);
  });

  it("finds a link that died quietly at the next keepalive, and says so within seconds of it", async () => {
    const t = setup();
    await opened(t);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    const cut = t.now();
    t.net.up = false;
    await vi.advanceTimersByTimeAsync(40_000);
    expect(t.isDown()).toBe(true);
    // the keepalive's pace, and the ping's own wait for an answer on top of it
    expect((t.links.at(-1)?.at ?? Infinity) - cut).toBeLessThanOrEqual(30_000 + 3_000);
  });

  it("is keen again when a message is written: a dead link is said down within three seconds of the send", async () => {
    const t = setup();
    const socket = await opened(t);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    t.net.up = false;
    await vi.advanceTimersByTimeAsync(2_000);
    const sent = t.now();
    t.connection.apply(t.session.send("hello"));
    expect(socket.sent.some((frame) => frame.includes('"type":"send"'))).toBe(true);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(t.isDown()).toBe(true);
    expect((t.links.at(-1)?.at ?? Infinity) - sent).toBeLessThanOrEqual(3_000);
  });

  it("is keen for a message's window, then calm if your Sylo says nothing at all", async () => {
    const t = setup();
    const socket = await opened(t);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    t.connection.apply(t.session.send("hello"));
    expect(t.session.pending).toHaveLength(1);
    expect(await pingsIn(socket, 15_000)).toBeGreaterThanOrEqual(8);
    // a message it never took, and not a word since: no reason to ask every second for as long as the socket lives
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await pingsIn(socket, 5 * 60_000)).toBeLessThanOrEqual(11);
  });

  it("stays keen while a message waits to be taken and your Sylo keeps talking", async () => {
    const t = setup();
    const socket = await opened(t);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    t.connection.apply(t.session.send("hello"));
    let pings = 0;
    for (let i = 0; i < 6; i += 1) {
      const before = socket.sent.filter((frame) => frame === PING_WIRE).length;
      await vi.advanceTimersByTimeAsync(15_000);
      socket.onmessage?.({ data: encodeServerFrame({ type: "presence", state: "idle", since: AT }, SESSION_MINOR) });
      pings += socket.sent.filter((frame) => frame === PING_WIRE).length - before;
    }
    expect(pings).toBeGreaterThanOrEqual(45);
  });

  it("finds a link that dies a second after the message is taken within three seconds of the cut", async () => {
    const t = setup();
    const socket = await opened(t);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    t.connection.apply(t.session.send("hello"));
    socket.onmessage?.({ data: encodeServerFrame({ type: "ack", clientMessageId: "id", seq: 1, at: AT }, SESSION_MINOR) });
    expect(t.session.pending).toHaveLength(0);
    // no turn starts yet (typing is batched, or the turn is quiet): no thinking frame comes
    await vi.advanceTimersByTimeAsync(1_000);
    const cut = t.now();
    t.net.up = false;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(t.isDown()).toBe(true);
    expect((t.links.at(-1)?.at ?? Infinity) - cut).toBeLessThanOrEqual(3_000);
  });

  it("is not made keen by what your Sylo sends on its own account: a frame every few seconds is no one's wait", async () => {
    const t = setup();
    const socket = await opened(t);
    await vi.advanceTimersByTimeAsync(60_000);
    const quiet = await pingsIn(socket, 5 * 60_000);
    // the same minutes with a frame of its own every ten seconds
    let pings = 0;
    for (let i = 0; i < 30; i += 1) {
      const before = socket.sent.filter((frame) => frame === PING_WIRE).length;
      await vi.advanceTimersByTimeAsync(10_000);
      socket.onmessage?.({ data: encodeServerFrame({ type: "presence", state: "idle", since: AT }, SESSION_MINOR) });
      pings += socket.sent.filter((frame) => frame === PING_WIRE).length - before;
    }
    expect(pings).toBeLessThanOrEqual(quiet + 2);
  });

  it("stays keen through a long quiet while a reply is thought out, and is calm again once it is written", async () => {
    const t = setup();
    const socket = await opened(t);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    socket.onmessage?.({ data: encodeServerFrame({ type: "presence", state: "thinking", since: AT }, SESSION_MINOR) });
    // forty seconds of nothing from your Sylo, far past the window, then the link dies
    await vi.advanceTimersByTimeAsync(40_000);
    expect(t.isDown()).toBe(false);
    const cut = t.now();
    t.net.up = false;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(t.isDown()).toBe(true);
    expect((t.links.at(-1)?.at ?? Infinity) - cut).toBeLessThanOrEqual(3_000);
  });

  it("is calm again when a turn that never finished leaves the thought hanging: a minute without a word is no wait", async () => {
    const t = setup();
    const socket = await opened(t);
    socket.onmessage?.({ data: encodeServerFrame({ type: "presence", state: "thinking", since: AT }, SESSION_MINOR) });
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(await pingsIn(socket, 5 * 60_000)).toBeLessThanOrEqual(11);
  });

  it("is calm once the reply is written", async () => {
    const t = setup();
    const socket = await opened(t);
    socket.onmessage?.({ data: encodeServerFrame({ type: "presence", state: "thinking", since: AT }, SESSION_MINOR) });
    await vi.advanceTimersByTimeAsync(60_000);
    socket.onmessage?.({ data: encodeServerFrame({ type: "presence", state: "idle", since: AT }, SESSION_MINOR) });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await pingsIn(socket, 5 * 60_000)).toBeLessThanOrEqual(11);
  });

  it("is keen when the app comes back to the front: asked about at once, and keenly for a while after", async () => {
    const t = setup();
    const socket = await opened(t);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    const before = socket.sent.filter((frame) => frame === PING_WIRE).length;
    t.connection.retryNow();
    expect(socket.sent.filter((frame) => frame === PING_WIRE).length).toBe(before + 1);
    // the answer comes, the person looks at the screen, and the link dies five seconds on
    await vi.advanceTimersByTimeAsync(5_000);
    expect(t.isDown()).toBe(false);
    const cut = t.now();
    t.net.up = false;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(t.isDown()).toBe(true);
    expect((t.links.at(-1)?.at ?? Infinity) - cut).toBeLessThanOrEqual(3_000);
  });

  it("is keen again on the socket that opens after a link was lost: a new connection is watched closely for a while", async () => {
    const t = setup();
    await opened(t);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    t.net.up = false;
    await vi.advanceTimersByTimeAsync(40_000);
    expect(t.isDown()).toBe(true);
    t.net.up = true;
    await vi.advanceTimersByTimeAsync(3_000);
    const next = t.sockets.at(-1) as FakeSocket;
    next.accept();
    next.welcome();
    await vi.advanceTimersByTimeAsync(200);
    expect(t.isDown()).toBe(false);
    expect(await pingsIn(next, 15_000)).toBeGreaterThanOrEqual(8);
  });

  it("asks nothing in the background: stopped, no ping goes out, however long", async () => {
    const t = setup();
    const socket = await opened(t);
    t.connection.stop();
    const sent = socket.sent.length;
    const probes = t.probed.length;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(socket.sent).toHaveLength(sent);
    expect(t.probed).toHaveLength(probes);
  });
});

describe("the quarter-second watch", () => {
  // The 250 ms watch wakes the JS thread four times a second; it runs only while it can act. `watching()` counts the 250 ms intervals alive (never more than one).
  const WatchMs = 250;
  const live = new Set<unknown>();
  let peak = 0;
  const watching = () => live.size;
  beforeEach(() => {
    live.clear();
    peak = 0;
    const setIt = globalThis.setInterval;
    const clearIt = globalThis.clearInterval;
    vi.spyOn(globalThis, "setInterval").mockImplementation(((fn: () => void, ms?: number) => {
      const id = setIt(fn, ms);
      if (ms === WatchMs) {
        live.add(id);
        peak = Math.max(peak, live.size);
      }
      return id;
    }) as typeof setInterval);
    vi.spyOn(globalThis, "clearInterval").mockImplementation(((id: Parameters<typeof clearInterval>[0]) => {
      live.delete(id);
      clearIt(id);
    }) as typeof clearInterval);
  });
  afterEach(() => {
    expect(peak).toBeLessThanOrEqual(1);
    vi.restoreAllMocks();
  });
  it("isn't armed on an idle open socket once the keen window has passed: no watch runs between the keepalive's ticks", async () => {
    const t = setup();
    await opened(t);
    // just opened: keen, so the watch runs
    expect(watching()).toBe(1);
    // a second after the keepalive's first tick (at 30 s): its ping is answered, and nothing is keen
    await vi.advanceTimersByTimeAsync(31_000);
    expect(watching()).toBe(0);
    // and it stays so through the keepalive's own pings
    for (let i = 0; i < 6; i += 1) {
      await vi.advanceTimersByTimeAsync(30_000);
      expect(watching()).toBe(0);
    }
  });

  it("is armed by a send, and a silent link is still said down within three seconds of it", async () => {
    const t = setup();
    const socket = await opened(t);
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 5_000);
    expect(watching()).toBe(0);
    t.net.up = false;
    const sent = t.now();
    t.connection.apply(t.session.send("hello"));
    expect(socket.sent.some((frame) => frame.includes('"type":"send"'))).toBe(true);
    expect(watching()).toBe(1);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(t.isDown()).toBe(true);
    expect((t.links.at(-1)?.at ?? Infinity) - sent).toBeLessThanOrEqual(3_000);
  });

  it("stops itself again once the send's window and its wait are over, and never runs two", async () => {
    const t = setup();
    await opened(t);
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 5_000);
    t.connection.apply(t.session.send("hello"));
    t.connection.apply(t.session.send("again"));
    t.connection.retryNow();
    expect(watching()).toBe(1);
    // keen for 20 s, then a message nobody took and a Sylo that says nothing is no wait (read before the keepalive's next tick, at 5:30)
    await vi.advanceTimersByTimeAsync(24_000);
    expect(watching()).toBe(0);
  });

  it("is armed again by a frame that leaves a reply being thought out", async () => {
    const t = setup();
    const socket = await opened(t);
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 5_000);
    expect(watching()).toBe(0);
    socket.onmessage?.({ data: encodeServerFrame({ type: "presence", state: "thinking", since: AT }, SESSION_MINOR) });
    expect(watching()).toBe(1);
    // a long quiet in the wait, then the link dies: found as quickly as before
    await vi.advanceTimersByTimeAsync(40_000);
    expect(watching()).toBe(1);
    const cut = t.now();
    t.net.up = false;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(t.isDown()).toBe(true);
    expect((t.links.at(-1)?.at ?? Infinity) - cut).toBeLessThanOrEqual(3_000);
  });

  it("is armed by a received stream frame while a reply is written, and stops once the reply is committed", async () => {
    const t = setup();
    const socket = await opened(t);
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 5_000);
    expect(watching()).toBe(0);
    socket.onmessage?.({ data: encodeServerFrame({ type: "presence", state: "idle", since: AT }, SESSION_MINOR) });
    // idle presence is no wait
    expect(watching()).toBe(0);
    socket.onmessage?.({ data: encodeServerFrame({ type: "delta", messageId: "m-1", text: "On it" }, SESSION_MINOR) });
    expect(t.session.streams.size).toBe(1);
    expect(watching()).toBe(1);
    // a reply that goes quiet half-way is still watched, and the link that dies under it is found within three seconds
    await vi.advanceTimersByTimeAsync(40_000);
    expect(watching()).toBe(1);
    const cut = t.now();
    t.net.up = false;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(t.isDown()).toBe(true);
    expect((t.links.at(-1)?.at ?? Infinity) - cut).toBeLessThanOrEqual(3_000);
  });

  it("is armed while a ping is out and stops when it is answered", async () => {
    const t = setup();
    const socket = await opened(t);
    await vi.advanceTimersByTimeAsync(5 * 60_000 + 5_000);
    socket.pongDelay = 600;
    // the keepalive's tick (at 5:30) pings; the watch runs for the ping's wait, then rests
    await vi.advanceTimersByTimeAsync(25_000);
    expect(watching()).toBe(1);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(watching()).toBe(0);
  });

  it("is let go with the socket: nothing is left after a close or a stop", async () => {
    const t = setup();
    const socket = await opened(t);
    t.connection.apply(t.session.send("hello"));
    expect(watching()).toBe(1);
    t.connection.stop();
    socket.drop();
    expect(watching()).toBe(0);
  });
});

describe("a network that is away when the connection tries", () => {
  it("is said down within three seconds of the socket's loss, while the attempt hangs", async () => {
    const t = setup();
    const socket = await opened(t);
    t.net.up = false;
    const cut = t.now();
    socket.drop(1006);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(t.isDown()).toBe(true);
    expect((t.links.at(-1)?.at ?? Infinity) - cut).toBeLessThanOrEqual(3_000);
  });

  it("is said down within five seconds of a cold start with no network, before the attempt gives up", async () => {
    const t = setup();
    t.net.up = false;
    t.connection.start();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(t.isDown()).toBe(true);
    expect(t.sockets).toHaveLength(0);
  });

  it("lets go of the hung attempt as soon as the edge answers, and is open and up within three seconds of the return", async () => {
    const t = setup();
    const socket = await opened(t);
    t.net.up = false;
    socket.drop(1006);
    // a long cut: attempts hang their twenty seconds, back off, hang again
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    expect(t.isDown()).toBe(true);
    const hung = t.tokens.length;
    expect(hung).toBeGreaterThan(0);
    t.net.up = true;
    const back = t.now();
    await vi.advanceTimersByTimeAsync(2_500);
    // a new attempt got its token at once and opened a socket; the hung ones' late answers are let go of
    const fresh = t.sockets.at(-1) as FakeSocket;
    expect(fresh).not.toBe(socket);
    fresh.accept();
    fresh.welcome();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.isDown()).toBe(false);
    expect(t.now() - back).toBeLessThanOrEqual(3_000);
    for (const late of t.tokens) {
      late.resolve("x".repeat(40));
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(t.sockets.filter((s) => s.readyState === 1)).toHaveLength(1);
  });

  it("lets go of a socket whose upgrade hangs when the network returns", async () => {
    const t = setup();
    t.connection.start();
    await vi.advanceTimersByTimeAsync(0);
    const hung = t.sockets[0] as FakeSocket;
    // the token came, the upgrade never answers
    t.net.up = false;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(t.isDown()).toBe(true);
    t.net.up = true;
    await vi.advanceTimersByTimeAsync(2_500);
    expect(hung.closedWith).toBe(1000);
    expect(t.sockets).toHaveLength(2);
  });

  it("leaves a refusing Sylo behind a working network alone: no faster than the backoff", async () => {
    const t = setup();
    t.connection.start();
    await vi.advanceTimersByTimeAsync(0);
    const first = t.sockets[0] as FakeSocket;
    first.accept();
    first.drop(1011);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.sockets).toHaveLength(1);
    // the edge answers every health check (net up) while its socket is refused: nothing reconnects ahead of the 500 ms backoff step
    await vi.advanceTimersByTimeAsync(499);
    expect(t.sockets).toHaveLength(1);
    expect(t.links).toEqual([]);
  });

  it("asks nothing once open, and nothing once stopped", async () => {
    const t = setup();
    await opened(t);
    const asked = t.probed.length;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(t.probed.length).toBe(asked);
    t.connection.stop();
    t.net.up = false;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(t.probed.length).toBe(asked);
  });
});

describe("the platform's network events", () => {
  it("on a network's return give up a socket whose pong never comes within about a second, not after the idle wait", async () => {
    const t = setup({ network: true });
    const socket = await opened(t);
    // the outage ate the socket without a word, and the page heard of the network only as it came back
    t.net.up = false;
    t.emit(true);
    await vi.advanceTimersByTimeAsync(1_300);
    expect(socket.closedWith).toBe(1000);
  });

  it("on a network's return keep a socket that answers, even a slow one", async () => {
    const t = setup({ network: true });
    const socket = await opened(t);
    socket.pongDelay = 700;
    t.emit(true);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(socket.closedWith).toBeUndefined();
    expect(t.links).toEqual([]);
  });

  it("say down at once, and ask an open socket about itself", async () => {
    const t = setup({ network: true });
    const socket = await opened(t);
    t.net.up = false;
    t.emit(false);
    expect(t.isDown()).toBe(true);
    await vi.advanceTimersByTimeAsync(3_100);
    // the ping the event asked went unanswered for the link's own floor
    expect(socket.closedWith).toBe(1000);
  });

  it("let go of an attempt that hangs on the old network, of any age, and connect at once", async () => {
    const t = setup({ network: true });
    t.net.up = false;
    t.connection.start();
    await vi.advanceTimersByTimeAsync(500);
    expect(t.tokens).toHaveLength(1);
    t.net.up = true;
    t.emit(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.sockets).toHaveLength(1);
    (t.sockets[0] as FakeSocket).accept();
    // the old attempt's late token opens nothing beside it
    t.tokens[0]?.resolve("x".repeat(40));
    await vi.advanceTimersByTimeAsync(0);
    expect(t.sockets).toHaveLength(1);
  });

  it("stop listening once stopped", async () => {
    const t = setup({ network: true });
    t.connection.start();
    await vi.advanceTimersByTimeAsync(0);
    t.connection.stop();
    t.emit(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.sockets).toHaveLength(1);
  });
});

describe("retrying now", () => {
  it("lets go of an attempt that has hung for long, and not of one just begun", async () => {
    const t = setup();
    t.net.up = false;
    t.connection.start();
    await vi.advanceTimersByTimeAsync(1_000);
    t.connection.retryNow();
    await vi.advanceTimersByTimeAsync(0);
    // just begun: left to finish
    expect(t.tokens).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2_500);
    t.connection.retryNow();
    await vi.advanceTimersByTimeAsync(0);
    // begun when the network was away and hung since: let go of, and asked again
    expect(t.tokens).toHaveLength(2);
    t.net.up = true;
    // the first one's late answer opens nothing
    t.tokens[0]?.resolve("x".repeat(40));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(t.sockets).toHaveLength(1);
  });

  it("leaves a relay socket that waits for the person's computer alone", async () => {
    const t = setup();
    t.connection.start();
    await vi.advanceTimersByTimeAsync(0);
    const waiting = t.sockets[0] as FakeSocket;
    waiting.waitsOnHome = true;
    await vi.advanceTimersByTimeAsync(10_000);
    t.connection.retryNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(waiting.closedWith).toBeUndefined();
    expect(t.sockets).toHaveLength(1);
  });
});

describe("what the link's word does not do", () => {
  it("says nothing of a quiet edge while the sync's own barrier is out", async () => {
    const t = setup();
    t.connection.start();
    await vi.advanceTimersByTimeAsync(0);
    const socket = t.sockets[0] as FakeSocket;
    // a sealed Sylo that unseals before it answers: the welcome came, the barrier's answer takes eight seconds
    socket.mute = true;
    socket.accept();
    socket.welcome();
    await vi.advanceTimersByTimeAsync(8_000);
    expect(t.links).toEqual([]);
    expect(socket.closedWith).toBeUndefined();
  });

  it("keeps a socket through the person's computer to the keepalive's pace: a ping through it travels there and back", async () => {
    const t = setup();
    t.connection.start();
    await vi.advanceTimersByTimeAsync(0);
    const socket = t.sockets[0] as FakeSocket;
    socket.routesViaHome = true;
    socket.accept();
    socket.welcome();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(socket.sent.filter((frame) => frame === PING_WIRE)).toHaveLength(0);
  });

  it("doesn't ask a socket through the person's computer on a send either: it keeps the keepalive's pace", async () => {
    const t = setup();
    t.connection.start();
    await vi.advanceTimersByTimeAsync(0);
    const socket = t.sockets[0] as FakeSocket;
    socket.routesViaHome = true;
    socket.accept();
    socket.welcome();
    await vi.advanceTimersByTimeAsync(5_000);
    t.connection.apply(t.session.send("hello"));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(socket.sent.some((frame) => frame.includes('"type":"send"'))).toBe(true);
    expect(socket.sent.filter((frame) => frame === PING_WIRE)).toHaveLength(0);
  });

  it("doesn't call a slow link down: a slow opening and slow answers say the link's pace before any ping has", async () => {
    const t = setup();
    t.connection.start();
    await vi.advanceTimersByTimeAsync(0);
    const socket = t.sockets[0] as FakeSocket;
    socket.pongDelay = 1_400;
    // a slow opening (2.4 s: a few round trips and a handshake at 800 ms each)
    await vi.advanceTimersByTimeAsync(2_400);
    socket.accept();
    socket.welcome();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.links).toEqual([]);
    expect(socket.closedWith).toBeUndefined();
  });

  it("doesn't drop a socket while the sync's barrier is out, whoever asks", async () => {
    const t = setup({ network: true });
    t.connection.start();
    await vi.advanceTimersByTimeAsync(0);
    const socket = t.sockets[0] as FakeSocket;
    socket.mute = true;
    socket.accept();
    socket.welcome();
    for (let i = 0; i < 4; i += 1) {
      await vi.advanceTimersByTimeAsync(1_000);
      t.connection.retryNow();
      t.emit(true);
    }
    await vi.advanceTimersByTimeAsync(8_000);
    expect(socket.closedWith).toBeUndefined();
    expect(t.links).toEqual([]);
  });
});

describe("the edge's health check", () => {
  it("is told apart: a request that fails at once is down, one that times out only twice in a row", async () => {
    const t = setup();
    const socket = await opened(t);
    socket.drop(1006);
    t.net.up = false;
    let calls = 0;
    t.net.probeResult = () => {
      calls += 1;
      return "timeout";
    };
    // asked at once, as a socket lost is
    await vi.advanceTimersByTimeAsync(50);
    expect(calls).toBe(1);
    expect(t.isDown()).toBe(false);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(calls).toBe(2);
    expect(t.isDown()).toBe(true);
    // one that answers between does not add up
    t.net.probeResult = () => "reached";
    await vi.advanceTimersByTimeAsync(1_000);
    expect(t.isDown()).toBe(false);
  });

  it("says down at once for a request that fails at once", async () => {
    const t = setup();
    const socket = await opened(t);
    socket.drop(1006);
    t.net.up = false;
    t.net.probeResult = () => "failed";
    await vi.advanceTimersByTimeAsync(1_050);
    expect(t.isDown()).toBe(true);
  });

  it("is first asked three seconds after a restart: its reconnect is a cold one", async () => {
    const t = setup();
    const socket = await opened(t);
    let calls = 0;
    t.net.probeResult = () => {
      calls += 1;
      return "timeout";
    };
    t.net.up = false;
    socket.drop(1001);
    await vi.advanceTimersByTimeAsync(2_900);
    expect(calls).toBe(0);
    await vi.advanceTimersByTimeAsync(200);
    expect(calls).toBe(1);
    expect(t.isDown()).toBe(false);
  });
});

describe("cuts one after the other", () => {
  it("finds the second within three seconds, though the first gave a socket up", async () => {
    const t = setup();
    const first = await opened(t);
    t.net.up = false;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(first.closedWith).toBe(1000);
    expect(t.isDown()).toBe(true);
    t.net.up = true;
    await vi.advanceTimersByTimeAsync(2_500);
    const second = t.sockets.at(-1) as FakeSocket;
    second.accept();
    second.welcome();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(t.isDown()).toBe(false);
    const cut = t.now();
    t.net.up = false;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(t.isDown()).toBe(true);
    expect((t.links.at(-1)?.at ?? Infinity) - cut).toBeLessThanOrEqual(3_000);
  });

  it("starts the attempts afresh once the network is back: connecting, no longer offline by the attempts that failed", async () => {
    const t = setup();
    const socket = await opened(t);
    t.net.up = false;
    socket.drop(1006);
    await vi.advanceTimersByTimeAsync(4 * 60_000);
    const before = t.statuses.at(-1);
    expect((before?.kind === "connecting" ? before.attempt : (before as { attempt: number }).attempt) >= 3).toBe(true);
    t.net.up = true;
    await vi.advanceTimersByTimeAsync(2_200);
    expect(t.statuses.at(-1)).toEqual({ kind: "connecting", attempt: 1 });
    expect(t.isDown()).toBe(false);
  });
});

describe("a thread busy when a ping is answered", () => {
  // The JS thread busy for a while (a long render on a slow phone): the clock moves on and nothing runs, so a timer due meanwhile runs late, and an
  // answer that came meanwhile waits in the queue, perhaps behind that timer.
  const busy = (ms: number) => vi.setSystemTime(Date.now() + ms);

  it("doesn't say the link down when the answer waited behind the watch that would have: the watch ran late", async () => {
    // breaks if the watch says down by the clock alone, though it ran 1.5 s late: the thread was busy, not the link
    const t = setup();
    const socket = await opened(t);
    await vi.advanceTimersByTimeAsync(2_000);
    socket.pongDelay = 300;
    let pings = 0;
    socket.pinged = () => {
      pings += 1;
      if (pings === 1) {
        setTimeout(() => busy(1_500), 0);
      }
    };
    await vi.advanceTimersByTimeAsync(15_000);
    expect(pings).toBeGreaterThan(1);
    expect(t.links).toEqual([]);
    expect(socket.closedWith).toBeUndefined();
  });

  it("doesn't give the socket up when the answer waited behind the ping's own timer: the timer ran late", async () => {
    // breaks if the ping's wait gives the socket up by its timer alone, though the timer ran 2 s late and the answer was next in the queue
    const t = setup();
    const socket = await opened(t);
    await vi.advanceTimersByTimeAsync(2_000);
    let pings = 0;
    socket.pinged = () => {
      pings += 1;
      if (pings !== 1) {
        return;
      }
      socket.mute = true;
      setTimeout(() => {
        busy(2_000);
        socket.mute = false;
        // the answer came during the busy spell, and is taken just after the ping's timer
        setTimeout(() => socket.pong(), 10);
      }, 2_990);
    };
    await vi.advanceTimersByTimeAsync(15_000);
    expect(socket.closedWith).toBeUndefined();
    expect(t.sockets).toHaveLength(1);
    expect(t.isDown()).toBe(false);
  });

  // The two below hold on dev as they do after: what the allowance for a busy thread may cost a real cut.
  it("says a link that went silent on a free thread down within a second and a watch of the ping, and gives the socket up at its wait", async () => {
    const t = setup();
    const socket = await opened(t);
    await vi.advanceTimersByTimeAsync(2_000);
    let pingAt: number | undefined;
    socket.pinged = () => {
      pingAt ??= t.net.up ? undefined : Date.now();
    };
    t.net.up = false;
    await vi.advanceTimersByTimeAsync(10_000);
    const t0 = Date.now() - t.now();
    const downAt = t0 + (t.links.find((l) => l.down)?.at ?? Infinity);
    expect(pingAt).toBeDefined();
    expect(downAt - (pingAt ?? 0)).toBeLessThanOrEqual(1_000 + 250);
    // the floor of a ping's wait, on time
    expect((socket.closedAt ?? Infinity) - (pingAt ?? 0)).toBeLessThanOrEqual(3_000);
  });

  it("says a link that went silent during a busy spell down at most one watch after the late one", async () => {
    const t = setup();
    const socket = await opened(t);
    await vi.advanceTimersByTimeAsync(2_000);
    let pingAt: number | undefined;
    socket.pinged = () => {
      if (pingAt === undefined && !t.net.up) {
        pingAt = Date.now();
        setTimeout(() => busy(1_500), 0);
      }
    };
    t.net.up = false;
    await vi.advanceTimersByTimeAsync(10_000);
    const t0 = Date.now() - t.now();
    const downAt = t0 + (t.links.find((l) => l.down)?.at ?? Infinity);
    expect(pingAt).toBeDefined();
    // the spell, the late watch that waits for what was queued behind it, and the next
    expect(downAt - (pingAt ?? 0)).toBeLessThanOrEqual(1_500 + 250 + 250);
    expect(socket.closedWith).toBe(1000);
    // the ping's timer, late by the spell, waits one watch once: twice would be past this
    expect((socket.closedAt ?? Infinity) - (pingAt ?? 0)).toBeLessThanOrEqual(1_500 + 3_000 + 250);
  });

  /** Cuts the link now: how long after the first ping it loses it is said down, and the socket given up. */
  async function cut(t: ReturnType<typeof setup>, socket: FakeSocket): Promise<{ down: number; givenUp: number }> {
    const pinged: number[] = [socket.lastPingAt];
    socket.pinged = () => {
      pinged.push(socket.lastPingAt);
    };
    socket.pongDelay = 50;
    // a ping out now, sent within its answer's time of the cut, loses its answer too
    const cutAt = Date.now();
    const lost = () => pinged.find((at) => at > cutAt - 50);
    t.net.up = false;
    const downs = t.links.filter((l) => l.down).length;
    await vi.advanceTimersByTimeAsync(15_000);
    const t0 = Date.now() - t.now();
    const downAt = t0 + (t.links.filter((l) => l.down)[downs]?.at ?? Infinity);
    const pingAt = lost();
    expect(pingAt).toBeDefined();
    return { down: downAt - (pingAt ?? Infinity), givenUp: (socket.closedAt ?? Infinity) - (pingAt ?? Infinity) };
  }

  it("doesn't take an answer let in by a late watch as the link's pace: a cut after it is found as fast as on a free thread", async () => {
    // breaks if the answer is timed across the busy spell (1.8 s here) and kept: the next waits grow to twice and four times that
    const t = setup();
    const socket = await opened(t);
    await vi.advanceTimersByTimeAsync(2_000);
    socket.pongDelay = 300;
    let pings = 0;
    socket.pinged = () => {
      pings += 1;
      if (pings === 1) {
        setTimeout(() => busy(1_500), 0);
      } else {
        socket.pongDelay = 50;
      }
    };
    await vi.advanceTimersByTimeAsync(2_000);
    expect(t.links).toEqual([]);
    const after = await cut(t, socket);
    expect(after.down).toBeLessThanOrEqual(1_000 + 250);
    expect(after.givenUp).toBeLessThanOrEqual(3_000);
  });

  it("doesn't take an answer taken first after a busy spell as the link's pace: queued before the late watch, it is still no measure", async () => {
    // breaks if only a late look or timer marks the spell: an answer the thread takes before them is timed across it (1.55 s here) and kept
    const t = setup();
    const socket = await opened(t);
    await vi.advanceTimersByTimeAsync(2_000);
    let pings = 0;
    socket.pinged = () => {
      pings += 1;
      if (pings === 1) {
        setTimeout(() => busy(1_500), 0);
      }
    };
    await vi.advanceTimersByTimeAsync(2_000);
    expect(t.links).toEqual([]);
    const after = await cut(t, socket);
    expect(after.down).toBeLessThanOrEqual(1_000 + 250);
    expect(after.givenUp).toBeLessThanOrEqual(3_000);
  });

  it("doesn't take an answer let in by a late ping timer as the link's pace: a cut after a return from the background is found as fast", async () => {
    // breaks if the answer is timed across the 20 s the app was away and kept: Offline would wait 10 s, and the socket be given up after 10 s
    const t = setup();
    const socket = await opened(t);
    await vi.advanceTimersByTimeAsync(2_000);
    let pings = 0;
    socket.pinged = () => {
      pings += 1;
      if (pings !== 1) {
        return;
      }
      socket.mute = true;
      setTimeout(() => {
        busy(20_000);
        socket.mute = false;
        setTimeout(() => socket.pong(), 10);
      }, 2_990);
    };
    await vi.advanceTimersByTimeAsync(4_000);
    expect(socket.closedWith).toBeUndefined();
    expect(t.isDown()).toBe(false);
    const after = await cut(t, socket);
    expect(after.down).toBeLessThanOrEqual(1_000 + 250);
    expect(after.givenUp).toBeLessThanOrEqual(3_000);
  });
});

describe("a socket that answers a ping within its send", () => {
  it("counts that answer: the link isn't said down a second later for want of one", async () => {
    // breaks if the ping is noted only after it is sent: the answer heard during send() is lost and the watch says down (the sample chat's
    // stand-in for your Sylo answers this way, and its link went down and up every few seconds)
    const t = setup();
    const socket = await opened(t);
    socket.answersAtOnce = true;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(socket.sent.filter((frame) => frame === PING_WIRE).length).toBeGreaterThan(5);
    expect(t.links).toEqual([]);
    expect(socket.closedWith).toBeUndefined();
  });
});
