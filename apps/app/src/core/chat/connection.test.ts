import { encodeServerFrame } from "@sylo/protocol/client/codec";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { ChatSession, SESSION_MINOR } from "@sylo/protocol/client/session";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Connection, type ConnectionObserver, type ConnectionStatus, type SocketLike } from "./connection.ts";

/** A WebSocket the test opens, or leaves hanging, as the edge would. */
class HangingSocket implements SocketLike {
  readyState = 0;
  protocol = "";
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  closedWith: number | undefined;
  /** A socket to a relay that waits for the person's computer (core/home). */
  waitsOnHome: boolean = false;

  send(data: string): void {
    // the edge's runtime answers a ping without waking anyone
    if (data.includes('"type":"ping"')) {
      setTimeout(() => this.onmessage?.({ data: '{"v":1,"type":"pong"}' }), 50);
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

  welcome(): void {
    this.onmessage?.({ data: encodeServerFrame({ type: "welcome", minor: 0, latestSeq: 0 }, SESSION_MINOR) });
  }

  drop(code: number): void {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

function setup(token: () => Promise<string> = () => Promise.resolve("t".repeat(40))) {
  const sockets: HangingSocket[] = [];
  const statuses: ConnectionStatus[] = [];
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
  const connection = new Connection({
    url: "wss://edge.example.com/connect",
    token,
    session: new ChatSession({ afterSeq: 0, newId: () => "id" }),
    onStep: () => undefined,
    onStatus: (status) => void statuses.push(status),
    socket: () => {
      const socket = new HangingSocket();
      sockets.push(socket);
      return socket;
    },
    observer,
  });
  return { connection, sockets, statuses, timedOut };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the marks of the way to a welcome", () => {
  it("names the token, the open socket and the welcome heard, in that order, and nothing else", async () => {
    const marks: string[] = [];
    const sockets: HangingSocket[] = [];
    const connection = new Connection({
      url: "wss://edge.example.com/connect",
      token: () => Promise.resolve("t".repeat(40)),
      session: new ChatSession({ afterSeq: 0, newId: () => "id" }),
      onStep: (step) => void marks.push(`step ${step.events.map((event) => event.kind).join(",")}`),
      onStatus: () => undefined,
      socket: () => {
        const socket = new HangingSocket();
        sockets.push(socket);
        return socket;
      },
      trace: (mark) => void marks.push(mark),
    });
    connection.start();
    await vi.advanceTimersByTimeAsync(0);
    sockets[0]?.accept();
    sockets[0]?.welcome();
    // (`welcome:heard` is before the step that carries the welcome is applied)
    expect(marks.filter((mark) => !mark.startsWith("step ") || mark.includes("welcome"))).toEqual([
      "chat:token",
      "chat:socket",
      "welcome:heard",
      "step welcome",
    ]);
    connection.stop();
  });
});

describe("a token already held", () => {
  function held(heldToken: () => string | undefined, token: () => Promise<string> = () => Promise.resolve("t".repeat(40))) {
    const marks: string[] = [];
    const sockets: HangingSocket[] = [];
    const tokenCalls = vi.fn(token);
    const connection = new Connection({
      url: "wss://edge.example.com/connect",
      token: tokenCalls,
      heldToken,
      session: new ChatSession({ afterSeq: 0, newId: () => "id" }),
      onStep: () => undefined,
      onStatus: () => undefined,
      socket: (_url, protocols) => {
        marks.push("factory");
        const socket = new HangingSocket();
        sockets.push(socket);
        offered.push(protocols);
        return socket;
      },
      trace: (mark) => void marks.push(mark),
    });
    const offered: (readonly string[] | undefined)[] = [];
    return { connection, marks, sockets, tokenCalls, offered };
  }

  it("opens the socket inside start(), before any promise runs, and marks the held token then the open socket", async () => {
    const t = held(() => "h".repeat(40));
    t.connection.start();
    // no await: the socket exists in the same call stack
    expect(t.sockets).toHaveLength(1);
    expect(t.offered[0]?.some((protocol) => protocol.endsWith("h".repeat(40)))).toBe(true);
    expect(t.tokenCalls).not.toHaveBeenCalled();
    t.sockets[0]?.accept();
    t.sockets[0]?.welcome();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.marks.filter((mark) => mark === "factory" || mark.startsWith("chat:"))).toEqual(["chat:token:held", "factory", "chat:socket"]);
    t.connection.stop();
  });

  it("gives up on a held attempt's socket that never opens, as any other, and opens another", async () => {
    const t = held(() => "h".repeat(40));
    t.connection.start();
    await vi.advanceTimersByTimeAsync(20_000);
    expect(t.sockets[0]?.closedWith).toBeDefined();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(t.sockets.length).toBeGreaterThan(1);
    t.connection.stop();
  });

  it("takes today's way, the token promise and its mark, when none is held", async () => {
    const t = held(() => undefined);
    t.connection.start();
    expect(t.sockets).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(0);
    expect(t.sockets).toHaveLength(1);
    expect(t.tokenCalls).toHaveBeenCalledOnce();
    expect(t.marks.filter((mark) => mark.startsWith("chat:token"))).toEqual(["chat:token"]);
    t.connection.stop();
  });

  it("opens one socket for two starts, held or not", () => {
    const t = held(() => "h".repeat(40));
    t.connection.start();
    t.connection.start();
    expect(t.sockets).toHaveLength(1);
    t.connection.stop();
  });
});

/** A socket to the person's computer, carried by the relay (core/home/transport.ts). */
class HomeBoundSocket extends HangingSocket {
  readonly routesViaHome = true;
}

describe("a token the edge may have refused", () => {
  const Held = "h".repeat(40);

  /**
   * A phone's connection (no network events) with a token source as the app's (core/auth/session-tokens.ts): one token held until it is let go of,
   * a new one from the backend only then, counted. The edge's health check answers while `online`; with no network a socket fails at once.
   */
  interface PhoneWorld {
    online: boolean;
    held: string | undefined;
    renewals: number;
    readonly offered: string[];
    readonly sockets: HangingSocket[];
  }

  function phone(
    options: {
      readonly refuses?: (token: string) => boolean;
      readonly viaHome?: boolean;
      readonly probeHangs?: () => boolean;
      /** The desktop window's: the browser's network events, which say nothing while only the server is away; and a probe or none. */
      readonly window?: { readonly probes: boolean };
    } = {},
  ) {
    const w: PhoneWorld = { online: true, held: Held, renewals: 0, offered: [], sockets: [] };
    const connection = new Connection({
      url: "wss://edge.example.com/connect",
      heldToken: () => w.held,
      token: () => {
        if (w.held !== undefined) {
          return Promise.resolve(w.held);
        }
        w.renewals += 1;
        if (!w.online) {
          return Promise.reject(new Error("network"));
        }
        w.held = `fresh-${w.renewals}`;
        return Promise.resolve(w.held);
      },
      tokenFailed: (token: string) => {
        if (token === w.held) {
          w.held = undefined;
        }
      },
      ...(options.window?.probes === false
        ? {}
        : { probe: () => (options.probeHangs?.() === true ? new Promise<never>(() => undefined) : Promise.resolve(w.online ? "reached" : "failed")) }),
      ...(options.window === undefined ? {} : { network: { subscribe: () => () => undefined } }),
      session: new ChatSession({ afterSeq: 0, newId: () => "id" }),
      onStep: () => undefined,
      onStatus: () => undefined,
      socket: (_url, protocols) => {
        const socket = options.viaHome === true ? new HomeBoundSocket() : new HangingSocket();
        const token = (protocols[1] ?? "").slice("sylo.bearer.".length);
        w.sockets.push(socket);
        w.offered.push(token);
        if (!w.online || options.refuses?.(token) === true) {
          queueMicrotask(() => socket.drop(1006));
        }
        return socket;
      },
    });
    return { w, connection };
  }

  // Breaks if a socket that failed for want of a network hands its token back: a phone hears of no network change, so its return from an offline
  // spell would ask the backend for a token while the network is away, and wait for one after.
  it("keeps the held token through five seconds offline, asks the backend nothing, and opens with it once the network is back", async () => {
    const { w, connection } = phone();
    w.online = false;
    connection.start();
    await vi.advanceTimersByTimeAsync(5_000);
    w.online = true;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(w.renewals).toBe(0);
    expect(w.offered.at(-1)).toBe(Held);
    connection.stop();
  });

  // Breaks if every refused upgrade hands its token back: an edge that refuses everyone for a minute would have each client ask the backend for a
  // token on every attempt.
  it("asks the backend for one new token, not one an attempt, while the edge refuses every upgrade for a minute", async () => {
    const { w, connection } = phone({ refuses: () => true });
    connection.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(w.offered.length).toBeGreaterThan(5);
    expect(w.renewals).toBe(1);
    connection.stop();
  });

  // Breaks if a socket to the person's computer hands its token back: it closes before it opens for its own reasons (the computer away, the relay
  // silent, the chain unread), never the token's.
  it("keeps the token of a socket to the person's computer that closes before it opens, though the edge answers", async () => {
    const { w, connection } = phone({ refuses: () => true, viaHome: true });
    connection.start();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(w.renewals).toBe(0);
    expect(w.held).toBe(Held);
    connection.stop();
  });

  // Breaks if an answer of the health check from before a socket opened still counts after it: the first failed opening after a long connection
  // would hand its token back though nothing since says the edge is there.
  it("counts no health check from before a connection opened against a failed opening after it", async () => {
    let refusing = false;
    let hangs = false;
    const { w, connection } = phone({ refuses: () => refusing, probeHangs: () => hangs });
    connection.start();
    // the first opening is slow: the health check answers meanwhile, then the socket opens
    await vi.advanceTimersByTimeAsync(3_500);
    w.sockets[0]?.accept();
    await vi.advanceTimersByTimeAsync(10_000);
    // the connection goes, and every opening after it fails while the health check gets no answer at all
    refusing = true;
    hangs = true;
    w.sockets[0]?.drop(1006);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(w.offered.length).toBeGreaterThan(2);
    expect(w.renewals).toBe(0);
    expect(w.held).toBe(Held);
    connection.stop();
  });

  // Breaks if a token the edge refuses is held on to: it would be offered again on every attempt until it ends.
  it("hands back a token the edge refuses while its health check answers, and the attempt after opens with a new one", async () => {
    const { w, connection } = phone({ refuses: (token) => token === Held });
    connection.start();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(w.renewals).toBe(1);
    expect(w.offered.at(-1)).toBe("fresh-1");
    expect(w.sockets.at(-1)?.readyState).toBe(0);
    connection.stop();
  });

  // Breaks if the token held across a server's restart is offered until its last minute: a server of a person's own takes no token issued before its
  // start, so every phone connected to it would stay out for up to a quarter of an hour after each restart.
  it("renews once and opens with the new token within seconds of its server's return, when the server came back refusing the one it held", async () => {
    // The tokens the server refuses: none until it restarts.
    const refused = new Set<string>();
    const { w, connection } = phone({ refuses: (token) => refused.has(token) });
    connection.start();
    await vi.advanceTimersByTimeAsync(3_500);
    w.sockets[0]?.accept();
    await vi.advanceTimersByTimeAsync(10_000);
    // The server goes away for twenty seconds, its edge's health check with it, and comes back taking no token from before.
    w.online = false;
    refused.add(Held);
    w.sockets[0]?.drop(1006);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(w.renewals).toBe(0);
    w.online = true;
    await vi.advanceTimersByTimeAsync(3_000);
    expect(w.renewals).toBe(1);
    expect(w.offered.at(-1)).toBe("fresh-1");
    expect(w.sockets.at(-1)?.readyState).toBe(0);
    connection.stop();
  });

  /** A server's restart with the window open: the server away for twenty seconds, back taking no token from before; the computer's network up all along. */
  async function restartWith(probes: boolean) {
    const refused = new Set<string>();
    const { w, connection } = phone({ refuses: (token) => refused.has(token), window: { probes } });
    connection.start();
    await vi.advanceTimersByTimeAsync(3_500);
    w.sockets[0]?.accept();
    await vi.advanceTimersByTimeAsync(10_000);
    w.online = false;
    refused.add(Held);
    w.sockets[0]?.drop(1006);
    await vi.advanceTimersByTimeAsync(20_000);
    w.online = true;
    await vi.advanceTimersByTimeAsync(3_000);
    connection.stop();
    return w;
  }

  // Breaks if the desktop window pinned to a server asks no health check: it would offer the refused token until its last minute, out of its Sylo
  it("in the desktop window pinned to a server, renews once and opens with the new token within seconds of the server's return", async () => {
    const w = await restartWith(true);
    expect(w.renewals).toBe(1);
    expect(w.offered.at(-1)).toBe("fresh-1");
  });

  it("in a window that asks no health check, as a page on Sylo's own servers, the token is offered again and nothing is renewed", async () => {
    const w = await restartWith(false);
    expect(w.renewals).toBe(0);
    expect(w.offered.at(-1)).toBe(Held);
  });
});

describe("a token whose socket failed while the network was away", () => {
  // Breaks if every socket that closes before it opens hands its token back: the return from an offline spell would wait for a new token first.
  it("is kept, so the attempt after it opens with it at once", async () => {
    let kept: string | undefined = "h".repeat(40);
    let tell: (isOnline: boolean) => void = () => undefined;
    const sockets: HangingSocket[] = [];
    const offered: string[][] = [];
    const connection = new Connection({
      url: "wss://edge.example.com/connect",
      token: () => Promise.resolve("t".repeat(40)),
      heldToken: () => kept,
      tokenFailed: (token: string) => {
        if (token === kept) {
          kept = undefined;
        }
      },
      network: {
        subscribe: (listener) => {
          tell = listener;
          return () => undefined;
        },
      },
      session: new ChatSession({ afterSeq: 0, newId: () => "id" }),
      onStep: () => undefined,
      onStatus: () => undefined,
      socket: (_url, protocols) => {
        const socket = new HangingSocket();
        sockets.push(socket);
        offered.push(protocols);
        return socket;
      },
    });
    connection.start();
    tell(false);
    sockets[0]?.drop(1006);
    await vi.advanceTimersByTimeAsync(600);
    expect(offered.map((protocols) => protocols[1])).toEqual([`sylo.bearer.${"h".repeat(40)}`, `sylo.bearer.${"h".repeat(40)}`]);
    connection.stop();
  });
});

describe("a step whose listener throws", () => {
  // Breaks if the connection hands a step on before it starts the device's signature: a listener that throws on the welcome leaves the
  // session unsigned, and what waits to be sent waits until a keepalive gives the socket up.
  it("still has the device sign the session the welcome asked for", async () => {
    const sockets: HangingSocket[] = [];
    const wires: string[] = [];
    const signer = { session: () => Promise.resolve({ type: "session" as const, intent: "key-1", sealedKeys: "AA" }) };
    const connection = new Connection({
      url: "wss://edge.example.com/connect",
      token: () => Promise.resolve("t".repeat(40)),
      session: new ChatSession({ afterSeq: 0, newId: () => "id", signer }),
      onStep: (step) => {
        if (step.events.some((event) => event.kind === "welcome")) {
          throw new Error("a fault in a listener");
        }
      },
      onStatus: () => undefined,
      socket: () => {
        const socket = new HangingSocket();
        socket.send = (data: string) => void wires.push(data);
        sockets.push(socket);
        return socket;
      },
    });
    connection.start();
    await vi.advanceTimersByTimeAsync(0);
    sockets[0]?.accept();
    try {
      sockets[0]?.onmessage?.({ data: encodeServerFrame({ type: "welcome", minor: 0, latestSeq: 0, activationKey: "key-1" }, SESSION_MINOR) });
    } catch {
      // what the platform's handler does with it is the platform's: a page goes on, a phone may not
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(wires.filter((wire) => wire.includes('"type":"session"'))).toHaveLength(1);
    connection.stop();
  });
});

describe("a restart of your Sylo", () => {
  // Breaks if every client reconnects at the same moment after a restart: a deploy brings all of them back to the edge, and the web's to the
  // backend for a token, in one instant.
  it("spreads the reconnects of many clients between a quarter of a second and two seconds", async () => {
    const delays: number[] = [];
    for (let n = 0; n < 1000; n += 1) {
      const sockets: HangingSocket[] = [];
      const statuses: ConnectionStatus[] = [];
      const connection = new Connection({
        url: "wss://edge.example.com/connect",
        token: () => Promise.resolve("t".repeat(40)),
        session: new ChatSession({ afterSeq: 0, newId: () => "id" }),
        onStep: () => undefined,
        onStatus: (status) => void statuses.push(status),
        random: () => n / 1000,
        socket: () => {
          const socket = new HangingSocket();
          sockets.push(socket);
          return socket;
        },
      });
      connection.start();
      await vi.advanceTimersByTimeAsync(0);
      sockets[0]?.accept();
      sockets[0]?.welcome();
      sockets[0]?.drop(1001);
      const last = statuses.at(-1);
      delays.push(last?.kind === "retrying" ? last.delayMs : Number.NaN);
      connection.stop();
    }
    expect(Math.min(...delays)).toBe(250);
    expect(Math.max(...delays)).toBeLessThanOrEqual(2000);
    // the most clients that reconnect within any tenth of a second: at one instant, all 1,000 would
    const busiest = Math.max(...delays.map((at) => delays.filter((other) => other >= at && other < at + 100).length));
    expect(busiest).toBeLessThanOrEqual(60);
  });
});

describe("a connection that never gives up", () => {
  it("gives up on a socket whose opening handshake hangs, and opens another", async () => {
    const t = setup();
    t.connection.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.sockets).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(t.sockets[0]?.closedWith).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(t.sockets[0]?.closedWith).toBe(1000);
    expect(t.timedOut).toEqual(["open"]);
    expect(t.statuses.at(-1)).toMatchObject({ kind: "retrying", wasOpened: false });
    await vi.advanceTimersByTimeAsync(600);
    expect(t.sockets).toHaveLength(2);
    // the one let go of opens after all: closed, so it never sits beside the new one
    const late = t.sockets[0] as HangingSocket;
    late.closedWith = undefined;
    late.accept();
    expect(t.sockets[0]?.closedWith).toBe(1000);
    t.sockets[1]?.accept();
    t.sockets[1]?.welcome();
    await vi.advanceTimersByTimeAsync(25_000);
    expect(t.sockets[1]?.closedWith).toBeUndefined();
  });

  it("doesn't give up on a socket that is open to the relay and waits for the person's computer", async () => {
    const t = setup();
    t.connection.start();
    await vi.advanceTimersByTimeAsync(0);
    const waiting = t.sockets[0] as HangingSocket;
    waiting.waitsOnHome = true;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(waiting.closedWith).toBeUndefined();
    expect(t.timedOut).toEqual([]);
    // once it no longer waits, an opening that hangs is given up on as before
    waiting.waitsOnHome = false;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(waiting.closedWith).toBe(1000);
    expect(t.timedOut).toEqual(["open"]);
  });

  it("gives up on a token request that never ends, and asks again", async () => {
    // the network went away while the token was on its way: the first request never answers, nor fails
    let asked = 0;
    const t = setup(() => {
      asked += 1;
      return asked === 1 ? new Promise<string>(() => undefined) : Promise.resolve("t".repeat(40));
    });
    t.connection.start();
    await vi.advanceTimersByTimeAsync(19_000);
    expect(t.sockets).toHaveLength(0);
    // nor does a return to the front wait on it for ever
    await vi.advanceTimersByTimeAsync(2_000);
    expect(t.timedOut).toEqual(["token"]);
    t.connection.retryNow();
    await vi.advanceTimersByTimeAsync(0);
    expect(asked).toBe(2);
    expect(t.sockets).toHaveLength(1);
    t.connection.stop();
  });

  it("waits at most ten seconds between attempts, however many fail", async () => {
    const t = setup();
    t.connection.start();
    for (let attempt = 0; attempt < 12; attempt += 1) {
      await vi.advanceTimersByTimeAsync(0);
      t.sockets.at(-1)?.drop(1006);
      const status = t.statuses.at(-1);
      expect(status?.kind).toBe("retrying");
      await vi.advanceTimersByTimeAsync(status?.kind === "retrying" ? status.delayMs : 0);
    }
    const delays = t.statuses.flatMap((status) => (status.kind === "retrying" ? [status.delayMs] : []));
    expect(Math.max(...delays)).toBe(10_000);
    expect(t.sockets).toHaveLength(13);
  });
});

describe("a session signed off the thread", () => {
  it("answers the welcome at once, before the signer resolves, and sends the session first once it does", async () => {
    const sockets: HangingSocket[] = [];
    const wires: string[] = [];
    let resolve: (frame: { type: "session"; intent: string; sealedKeys: string } | undefined) => void = () => undefined;
    const signer = {
      session: () =>
        new Promise<{ type: "session"; intent: string; sealedKeys: string } | undefined>((done) => {
          resolve = done;
        }),
    };
    const connection = new Connection({
      url: "wss://edge.example.com/connect",
      token: () => Promise.resolve("t".repeat(40)),
      session: new ChatSession({ afterSeq: 0, newId: () => "id", signer }),
      onStep: () => undefined,
      onStatus: () => undefined,
      socket: () => {
        const socket = new HangingSocket();
        socket.send = (data: string) => void wires.push(data);
        sockets.push(socket);
        return socket;
      },
    });
    connection.start();
    await vi.advanceTimersByTimeAsync(0);
    sockets[0]?.accept();
    wires.length = 0;
    // The welcome names an activation key; the handler returns with the signature still pending, and nothing has gone.
    sockets[0]?.onmessage?.({ data: encodeServerFrame({ type: "welcome", minor: 0, latestSeq: 0, activationKey: "key-1" }, SESSION_MINOR) });
    expect(wires.filter((wire) => wire.includes('"type":"session"'))).toEqual([]);
    resolve({ type: "session", intent: "key-1", sealedKeys: "AA" });
    await vi.advanceTimersByTimeAsync(0);
    expect(wires.filter((wire) => wire.includes('"type":"session"'))).toHaveLength(1);
    connection.stop();
  });

  it("goes on without a session when the signer never answers, sending what was held once its wait is over", async () => {
    const sockets: HangingSocket[] = [];
    const wires: string[] = [];
    const chat = new ChatSession({ afterSeq: 0, newId: () => "id", signer: { session: () => new Promise(() => undefined) } });
    chat.send("Waiting for the connection");
    const connection = new Connection({
      url: "wss://edge.example.com/connect",
      token: () => Promise.resolve("t".repeat(40)),
      session: chat,
      onStep: () => undefined,
      onStatus: () => undefined,
      socket: () => {
        const socket = new HangingSocket();
        socket.send = (data: string) => void wires.push(data);
        sockets.push(socket);
        return socket;
      },
    });
    connection.start();
    await vi.advanceTimersByTimeAsync(0);
    sockets[0]?.accept();
    sockets[0]?.onmessage?.({ data: encodeServerFrame({ type: "welcome", minor: 0, latestSeq: 0, activationKey: "key-1" }, SESSION_MINOR) });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(wires.filter((wire) => wire.includes('"type":"send"'))).toEqual([]);
    await vi.advanceTimersByTimeAsync(11_000);
    expect(wires.filter((wire) => wire.includes('"type":"send"'))).toHaveLength(1);
    expect(wires.filter((wire) => wire.includes('"type":"session"'))).toEqual([]);
    connection.stop();
  });
});

describe("a pinned install's connection whose server didn't prove its welcome (client protocol, rule 1169)", () => {
  it("closes the socket, sends nothing of the person's on it, and connects no more until it is started again", async () => {
    const sockets: HangingSocket[] = [];
    const wires: string[] = [];
    const statuses: ConnectionStatus[] = [];
    const proofs = {
      opened: () => "n".repeat(43),
      check: () => ({ ok: false as const, code: "wrong_audience" }),
      closed: () => undefined,
    };
    const chat = new ChatSession({
      afterSeq: 0,
      newId: () => "id",
      serverProofs: proofs,
      signer: { session: () => ({ type: "session", intent: "aQ", sealedKeys: "aw" }) },
    });
    chat.send("Not to an unproven server");
    const connection = new Connection({
      url: "wss://edge.example.com/connect",
      // the socket's own proof of the server said it is a proven connection
      token: () => Promise.resolve({ token: "t".repeat(40), proves: true }),
      session: chat,
      onStep: () => undefined,
      onStatus: (status) => void statuses.push(status),
      socket: () => {
        const socket = new HangingSocket();
        socket.send = (data: string) => void wires.push(data);
        sockets.push(socket);
        return socket;
      },
    });
    connection.start();
    await vi.advanceTimersByTimeAsync(0);
    sockets[0]?.accept();
    const welcome: ServerFrame = {
      type: "welcome",
      minor: 273,
      latestSeq: 0,
      activationKey: "a2V5",
      serverMinor: 273,
      caps: ["server_proof"],
      serverProof: "cHJvb2Y",
    };
    sockets[0]?.onmessage?.({ data: encodeServerFrame(welcome, { minor: 273, caps: new Set(["server_proof"]) }) });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(chat.serverUnproven).toBe("wrong_audience");
    expect(sockets[0]?.closedWith).toBe(1000);
    expect(sockets).toHaveLength(1);
    expect(statuses.at(-1)).toEqual({ kind: "stopped" });
    expect(wires.filter((wire) => wire.includes('"type":"send"') || wire.includes('"type":"session"'))).toEqual([]);
  });
});
