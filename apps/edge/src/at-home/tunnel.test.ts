// The runtime's end of the tunnel against a relay played by the test (docs/specs/home/v1.md, rules 1 to 10, 53 and 68): the tail's acknowledgement
// sent last before the object restarts on it, with the relay answering the close or never, the hold that leaves until a `start`, and the chain read
// from the relay on the open tunnel or on one opened for that alone, and the keepalive: a tunnel from which nothing comes after a ping ended and
// opened again.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FIRST_WAIT_MS, HomeTunnel, PING_EVERY_MS, PONG_WAIT_MS, QUIET_MS, SLOW_UPLINK_BYTES_PER_SECOND, type TunnelSides } from "./tunnel.ts";

type Sent = Record<string, unknown> & { readonly type: string };

/** One tunnel the runtime opened: the relay's socket, what the runtime sent on it, and the code it closed with. */
interface Tunnel {
  readonly socket: WebSocket;
  readonly sent: Sent[];
  closed: number | undefined;
}

/** The relay's side: each tunnel the runtime opens, what it sent on it, and whether it closed. */
class Relay {
  readonly tunnels: Tunnel[] = [];

  readonly edge = {
    fetch: async (): Promise<Response> => {
      const pair = new WebSocketPair();
      const [runtime, relay] = [pair[0], pair[1]];
      relay.accept();
      const tunnel: Tunnel = { socket: relay, sent: [], closed: undefined };
      this.tunnels.push(tunnel);
      relay.addEventListener("message", (event) => {
        tunnel.sent.push(JSON.parse(String(event.data)) as Sent);
      });
      relay.addEventListener("close", (event) => {
        tunnel.closed = event.code;
        relay.close(event.code, "closed");
      });
      queueMicrotask(() =>
        this.say(tunnel.socket, { type: "relay_hello", minor: 28, challenge: encodeBase64url(new Uint8Array(32).fill(1)), time: Date.now() }),
      );
      return new Response(null, { status: 101, webSocket: runtime, headers: { "Sec-WebSocket-Protocol": "sylo.home" } });
    },
  } as unknown as Fetcher;

  say(socket: WebSocket, frame: Record<string, unknown>): void {
    socket.send(JSON.stringify({ v: 1, ...frame }));
  }

  last(): Tunnel {
    const tunnel = this.tunnels.at(-1);
    if (tunnel === undefined) {
      throw new Error("no tunnel yet");
    }
    return tunnel;
  }
}

async function until(test: () => boolean, what: string, ms = 5000): Promise<void> {
  for (const started = Date.now(); !test(); ) {
    if (Date.now() - started > ms) {
      throw new Error(`waited ${ms} ms for ${what}`);
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/**
 * A tunnel to `relay` whose hello the runtime makes at once, with what it logged and was handed; `sides` adds to its sides or replaces them,
 * and by default fixes the wait before each new tunnel.
 */
function tunnelTo(relay: Relay, sides: Partial<TunnelSides> = { wait: 10 }) {
  const logged: { readonly event: string; readonly fields: Record<string, unknown> }[] = [];
  const frames: Sent[] = [];
  const all: TunnelSides = {
    edge: relay.edge,
    origin: "https://edge.example.invalid",
    account: encodeBase64url(new Uint8Array(32).fill(2)),
    now: () => Date.now(),
    log: (event, fields) => logged.push({ event, fields: fields as Record<string, unknown> }),
    hello: async () => ({
      proof: encodeBase64url(new Uint8Array(64)),
      ticket: encodeBase64url(new Uint8Array(64)),
      runtime: "1.0.0",
      storage: 1,
      state: "starting",
    }),
    pong: () => undefined,
    opened: () => undefined,
    frame: (frame) => {
      frames.push(frame as unknown as Sent);
    },
    data: () => undefined,
    closed: () => undefined,
    halted: () => undefined,
    ...sides,
  };
  return { tunnel: new HomeTunnel(all), logged, frames };
}

/** Opens `tunnel` to `relay` and has the relay welcome it. */
async function opened(relay: Relay, tunnel: HomeTunnel): Promise<void> {
  const before = relay.tunnels.length;
  tunnel.start();
  await until(() => relay.tunnels.length > before && relay.last().sent.some((frame) => frame.type === "home_hello"), "the hello");
  relay.say(relay.last().socket, { type: "relay_welcome", minor: 28, state: "starting", mailbox: 0, route: "relay-route", time: Date.now() });
  await until(() => tunnel.open, "the welcome");
}

const ACK = { type: "move_ack", package: encodeBase64url(new Uint8Array(16).fill(5)) } as const;

describe("the tunnel's end before a restart on a tail", () => {
  it("sends the acknowledgement last, closes normally, and waits for the relay's answer; a start opens the next tunnel", async () => {
    const relay = new Relay();
    const { tunnel, logged } = tunnelTo(relay);
    await opened(relay, tunnel);
    await tunnel.endWith(ACK, 1000);
    const first = relay.tunnels[0];
    expect(first?.sent.at(-1)).toMatchObject({ type: "move_ack", package: ACK.package });
    expect(first?.closed).toBe(1000);
    expect(logged.at(-1)).toEqual({ event: "home.tunnel", fields: { step: "ended", how: "restart", sent: 1, answered: 1 } });
    // Held until the object restarts; a restart that never came leaves it to the agent's next `start`, which opens the next tunnel.
    expect(tunnel.held).toBe("restarting");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(relay.tunnels).toHaveLength(1);
    expect(tunnel.start()).toBe(true);
    await until(() => relay.tunnels.length === 2, "the next tunnel");
  });

  it("goes on after its wait when the relay never answers the close", async () => {
    // A socket whose close the other end never answers, which workerd's own pair always does: the runtime's side alone, played by the test.
    const listeners = new Map<string, ((event: { readonly data?: unknown }) => void)[]>();
    const sent: Sent[] = [];
    let closedWith: number | undefined;
    const socket = {
      accept: () => undefined,
      send: (message: string) => sent.push(JSON.parse(message) as Sent),
      close: (code: number) => {
        closedWith = code;
      },
      addEventListener: (type: string, listener: (event: { readonly data?: unknown }) => void) =>
        listeners.set(type, [...(listeners.get(type) ?? []), listener]),
    };
    const say = (frame: Record<string, unknown>) => {
      for (const listener of listeners.get("message") ?? []) {
        listener({ data: JSON.stringify({ v: 1, ...frame }) });
      }
    };
    const edge = {
      fetch: async () => ({ status: 101, webSocket: socket, headers: new Headers([["Sec-WebSocket-Protocol", "sylo.home"]]) }),
    } as unknown as Fetcher;
    const { tunnel, logged } = tunnelTo({ edge } as unknown as Relay);
    tunnel.start();
    await until(() => listeners.has("message"), "the socket taken");
    say({ type: "relay_hello", minor: 28, challenge: encodeBase64url(new Uint8Array(32).fill(1)), time: Date.now() });
    await until(() => sent.some((frame) => frame.type === "home_hello"), "the hello");
    say({ type: "relay_welcome", minor: 28, state: "starting", mailbox: 0, route: "relay-route", time: Date.now() });
    await until(() => tunnel.open, "the welcome");
    await tunnel.endWith(ACK, 100);
    expect(sent.at(-1)).toMatchObject({ type: "move_ack" });
    expect(closedWith).toBe(1000);
    expect(logged.at(-1)).toEqual({ event: "home.tunnel", fields: { step: "ended", how: "restart", sent: 1, answered: 0 } });
  });
});

describe("the chain read from the relay", () => {
  it("is asked on the open tunnel, its heads handed on, and done once the relay says it sent them all", async () => {
    const relay = new Relay();
    const { tunnel, frames } = tunnelTo(relay);
    await opened(relay, tunnel);
    const read = tunnel.readHeads(() => 4, 2000);
    await until(() => relay.last().sent.some((frame) => frame.type === "heads_get"), "the ask");
    expect(relay.last().sent.find((frame) => frame.type === "heads_get")).toMatchObject({ from: 4 });
    relay.say(relay.last().socket, { type: "head", head: encodeBase64url(new Uint8Array(40).fill(6)) });
    relay.say(relay.last().socket, { type: "heads_end", more: false });
    expect(await read).toBe(true);
    expect(frames.map((frame) => frame.type)).toEqual(["head"]);
    expect(tunnel.open).toBe(true);
  });

  it("opens a tunnel for that alone after the relay's not_home, asks before any hello, and ends it once read", async () => {
    const relay = new Relay();
    const { tunnel, logged } = tunnelTo(relay);
    await opened(relay, tunnel);
    relay.say(relay.last().socket, { type: "relay_error", code: "not_home" });
    await until(() => tunnel.held === "not_home", "the refusal");
    const read = tunnel.readHeads(() => 2, 2000);
    await until(() => relay.tunnels.length === 2 && relay.last().sent.length > 0, "a tunnel for the chain");
    expect(relay.last().sent[0]).toMatchObject({ type: "heads_get", from: 2 });
    expect(relay.last().sent.some((frame) => frame.type === "home_hello")).toBe(false);
    relay.say(relay.last().socket, { type: "heads_end", more: false });
    expect(await read).toBe(true);
    expect(logged.some((line) => line.fields.step === "heads_read")).toBe(true);
    tunnel.stop();
  });

  it("is not asked while the computer is away, and gives up after its wait when the relay says nothing", async () => {
    const relay = new Relay();
    const { tunnel } = tunnelTo(relay);
    await opened(relay, tunnel);
    expect(await tunnel.readHeads(() => 0, 50)).toBe(false);
    tunnel.away("asleep");
    expect(await tunnel.readHeads(() => 0, 2000)).toBe(false);
  });
});

/** A tunnel's socket the test holds itself, so the relay can stay silent as a network that dropped leaves it, under fake timers. */
interface HeldSocket {
  readonly sent: Sent[];
  closed: number | undefined;
  say(frame: Record<string, unknown>): void;
}

/** A relay whose every socket the test holds: nothing is answered unless the test says it. */
function heldRelay(): { readonly edge: Fetcher; readonly sockets: HeldSocket[] } {
  const sockets: HeldSocket[] = [];
  const edge = {
    fetch: async () => {
      const listeners: ((event: { readonly data: string }) => void)[] = [];
      const held: HeldSocket = {
        sent: [],
        closed: undefined,
        say: (frame) => {
          for (const listener of listeners) {
            listener({ data: JSON.stringify({ v: 1, ...frame }) });
          }
        },
      };
      sockets.push(held);
      const socket = {
        accept: () => undefined,
        send: (message: string) => held.sent.push(JSON.parse(message) as Sent),
        close: (code: number) => {
          held.closed = code;
        },
        addEventListener: (type: string, listener: (event: { readonly data: string }) => void) => {
          if (type === "message") {
            listeners.push(listener);
          }
        },
      };
      return { status: 101, webSocket: socket, headers: new Headers([["Sec-WebSocket-Protocol", "sylo.home"]]) };
    },
  } as unknown as Fetcher;
  return { edge, sockets };
}

/** Lets the promises the tunnel chains (the socket's fetch, the hello, each frame in its order) settle without moving the clock. */
async function settle(): Promise<void> {
  await vi.advanceTimersByTimeAsync(0);
}

describe("the keepalive", () => {
  afterEach(() => vi.useRealTimers());

  /** A tunnel opened and welcomed on a held relay under fake timers, reconnecting after rule 8's own first wait (no jitter, no fixed wait). */
  async function openHeld() {
    vi.useFakeTimers();
    const relay = heldRelay();
    let closed = 0;
    const made = tunnelTo({ edge: relay.edge } as unknown as Relay, { random: () => 0.5, closed: () => (closed += 1) });
    made.tunnel.start();
    await settle();
    const first = relay.sockets[0];
    if (first === undefined) {
      throw new Error("no tunnel opened");
    }
    first.say({ type: "relay_hello", minor: 28, challenge: encodeBase64url(new Uint8Array(32).fill(1)), time: Date.now() });
    await settle();
    expect(first.sent.map((frame) => frame.type)).toEqual(["home_hello"]);
    first.say({ type: "relay_welcome", minor: 28, state: "starting", mailbox: 0, route: "relay-route", time: Date.now() });
    await settle();
    expect(made.tunnel.open).toBe(true);
    return { ...made, relay, first, closed: () => closed };
  }

  it("ends a tunnel whose pong hasn't come within the wait after its ping, and opens a new one after rule 8's first wait", async () => {
    const { tunnel, relay, first, logged, closed } = await openHeld();
    await vi.advanceTimersByTimeAsync(PING_EVERY_MS);
    expect(first.sent.at(-1)).toMatchObject({ type: "ping" });
    await vi.advanceTimersByTimeAsync(PONG_WAIT_MS - 1);
    expect(tunnel.open).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(tunnel.open).toBe(false);
    expect(first.closed).toBe(1001);
    expect(closed()).toBe(1);
    expect(logged.map((line) => line.fields)).toContainEqual({ step: "no_pong", silent_ms: PING_EVERY_MS + PONG_WAIT_MS });
    // The reconnect is the one after any close: nothing before the first wait, then a new tunnel that says hello with the ticket it holds.
    await vi.advanceTimersByTimeAsync(FIRST_WAIT_MS - 1);
    expect(relay.sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(relay.sockets).toHaveLength(2);
    relay.sockets[1]?.say({ type: "relay_hello", minor: 28, challenge: encodeBase64url(new Uint8Array(32).fill(3)), time: Date.now() });
    await settle();
    expect(relay.sockets[1]?.sent.map((frame) => frame.type)).toEqual(["home_hello"]);
    tunnel.stop();
  });

  it("keeps a tunnel whose pong, or any other frame, comes within the wait", async () => {
    const { tunnel, relay, first, logged, frames, closed } = await openHeld();
    await vi.advanceTimersByTimeAsync(PING_EVERY_MS);
    await vi.advanceTimersByTimeAsync(PONG_WAIT_MS - 1);
    first.say({ type: "pong", at: Date.now() });
    await vi.advanceTimersByTimeAsync(PING_EVERY_MS - PONG_WAIT_MS + 1);
    expect(first.sent.filter((frame) => frame.type === "ping")).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(2000);
    first.say({ type: "channel_close", channel: 7, reason: "client_gone" });
    await vi.advanceTimersByTimeAsync(PING_EVERY_MS * 2);
    expect(frames.map((frame) => frame.type)).toEqual(["channel_close"]);
    expect(tunnel.open).toBe(false);
    // Silent after the second ping's answer: the third ping's wait ends it, and not before.
    expect(logged.map((line) => line.fields)).toContainEqual({ step: "no_pong", silent_ms: PING_EVERY_MS + PONG_WAIT_MS - 2000 });
    expect(closed()).toBe(1);
    expect(relay.sockets[0]?.closed).toBe(1001);
    tunnel.stop();
  });

  it("counts only what came after the ping: a frame just before it doesn't keep the tunnel, one just after does", async () => {
    const early = await openHeld();
    await vi.advanceTimersByTimeAsync(PING_EVERY_MS - 1);
    early.first.say({ type: "channel_close", channel: 7, reason: "client_gone" });
    await vi.advanceTimersByTimeAsync(1 + PONG_WAIT_MS);
    expect(early.tunnel.open).toBe(false);
    expect(early.logged.map((line) => line.fields)).toContainEqual({ step: "no_pong", silent_ms: PONG_WAIT_MS + 1 });
    early.tunnel.stop();
    vi.useRealTimers();

    const late = await openHeld();
    await vi.advanceTimersByTimeAsync(PING_EVERY_MS + 1);
    late.first.say({ type: "channel_close", channel: 7, reason: "client_gone" });
    await vi.advanceTimersByTimeAsync(PONG_WAIT_MS);
    expect(late.tunnel.open).toBe(true);
    expect(late.logged.some((line) => line.fields.step === "no_pong")).toBe(false);
    late.tunnel.stop();
  });

  it("starts the wait once what was written before the ping could have left, so a slow upload isn't cut", async () => {
    const { tunnel, first, logged } = await openHeld();
    await vi.advanceTimersByTimeAsync(PING_EVERY_MS - 1);
    // A move's piece the uplink needs 20 seconds for, written just before the ping, which waits behind it.
    const draining = 20_000;
    expect(tunnel.sendData(piece((draining / 1000) * SLOW_UPLINK_BYTES_PER_SECOND))).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(first.sent.at(-1)).toMatchObject({ type: "ping" });
    // Past 10 seconds from the ping it is still open, while the piece drains, and up to 10 seconds after the ping could have left.
    await vi.advanceTimersByTimeAsync(PONG_WAIT_MS + 1);
    expect(tunnel.open).toBe(true);
    await vi.advanceTimersByTimeAsync(draining - 3);
    expect(tunnel.open).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(tunnel.open).toBe(false);
    expect(first.closed).toBe(1001);
    expect(logged.map((line) => line.fields)).toContainEqual({ step: "no_pong", silent_ms: PING_EVERY_MS - 1 + draining + PONG_WAIT_MS });
    tunnel.stop();
  });

  it("still ends a tunnel whose writes never leave, once nothing came for 75 seconds", async () => {
    const { tunnel, first, logged } = await openHeld();
    await vi.advanceTimersByTimeAsync(PING_EVERY_MS - 1);
    // More than the uplink could send in minutes, stuck on a socket nothing comes from.
    for (let n = 0; n < 4; n += 1) {
      expect(tunnel.sendData(piece(1024 * 1024))).toBe(true);
    }
    const quietTick = Math.ceil(QUIET_MS / PING_EVERY_MS) * PING_EVERY_MS;
    await vi.advanceTimersByTimeAsync(quietTick - PING_EVERY_MS);
    expect(tunnel.open).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(tunnel.open).toBe(false);
    expect(first.closed).toBe(1001);
    expect(logged.map((line) => line.fields)).toContainEqual({ step: "quiet" });
    expect(logged.some((line) => line.fields.step === "no_pong")).toBe(false);
    tunnel.stop();
  });

  it("leaves a sleep notice as it was: asleep said, the tunnel closed normally, no pong waited for and no new tunnel", async () => {
    const { tunnel, relay, first, logged } = await openHeld();
    await vi.advanceTimersByTimeAsync(PING_EVERY_MS);
    tunnel.away("asleep");
    expect(first.sent.at(-1)).toEqual({ v: 1, type: "home_state_set", state: "asleep" });
    expect(first.closed).toBe(1000);
    await vi.advanceTimersByTimeAsync(PING_EVERY_MS * 4);
    expect(relay.sockets).toHaveLength(1);
    expect(logged.some((line) => line.fields.step === "no_pong")).toBe(false);
  });
});

/** A data message of `bytes` in all: a piece of a move's transfer (kind 3, rule 9), which the runtime writes as it is. */
function piece(bytes: number): Uint8Array {
  const message = new Uint8Array(bytes);
  message[0] = 3;
  message[4] = 1;
  return message;
}
