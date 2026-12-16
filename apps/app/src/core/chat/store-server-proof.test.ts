// A pinned install's chat (client protocol, rules 1168 and 1169): a socket its own proof of the server, asked just before it, says is proven gets the device's
// nonce, and its welcome and rekeys are checked by the device's core before anything is signed. No other burst's proof changes what a socket says. An install
// with no pin, or a pin whose server proves no connection, opens the connection it always did.
import { ADVERTISED_CAPS, CAPS_MINOR } from "@sylo/protocol/client/caps";
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SessionTokenSource } from "../auth/session-tokens.ts";
import { SignInClient } from "../auth/sign-in-client.ts";
import type { DeviceSigner } from "../device/app-device.ts";
import type { FetchFn } from "../device/enroll.ts";
import { ServerUnproven, serverGate } from "../server/gate.ts";
import { PROOF_PATH } from "../server/proof.ts";
import { provedSocket } from "../server/socket.ts";
import { fakeCore, fakeServer, SAMPLE_PIN, SAMPLE_SERVER } from "../server/test-rig.ts";
import type { SocketLike } from "./connection.ts";
import { type ChatServer, ChatStore } from "./store.ts";

const AT = Date.UTC(2026, 11, 15, 12, 0, 0);
const ORIGIN = "https://sylo.example.com";
const NONCE = "n".repeat(43);
const KEY = "activation";
const PROOF = "proof-of-activation";

class FakeSocket implements SocketLike {
  readyState = 0;
  protocol = "";
  readonly sent: ClientFrame[] = [];
  onopen: SocketLike["onopen"] = null;
  onmessage: SocketLike["onmessage"] = null;
  onclose: SocketLike["onclose"] = null;
  onerror: SocketLike["onerror"] = null;
  closedWith: number | undefined;

  send(data: string): void {
    const decoded = decodeClientFrame(data);
    if (!decoded.ok) {
      throw new Error(`the app wrote a frame the server would refuse: ${decoded.code}`);
    }
    this.sent.push(decoded.frame);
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

  receive(...frames: ServerFrame[]): void {
    for (const frame of frames) {
      this.onmessage?.({ data: encodeServerFrame(frame, { minor: CAPS_MINOR, caps: new Set(["server_proof"]) }) });
    }
  }
}

/** A device whose core passes `PROOF` for `KEY` alone, as the core passes a proof naming that activation, on the connection it opened. */
function device(calls: string[]): DeviceSigner {
  return {
    session: (activationKey) => {
      calls.push(`sign ${activationKey}`);
      return { type: "session", intent: "intent", sealedKeys: "keys" };
    },
    connection: {
      opened: (origin) => {
        calls.push(`opened ${origin}`);
        return NONCE;
      },
      check: (activationKey, proof) => {
        calls.push(`check ${activationKey}`);
        return activationKey === KEY && proof === PROOF ? { ok: true } : { ok: false, code: "wrong_audience" };
      },
      closed: () => void calls.push("closed"),
    },
  };
}

/** A pinned install's server whose every socket's own proof says `proves`. */
const saying = (proves: boolean): ChatServer => ({ origin: ORIGIN, socket: () => Promise.resolve({ token: "t".repeat(40), proves }) });

async function started(server: ChatServer | undefined, options: { readonly accept?: boolean } = {}) {
  const calls: string[] = [];
  const sockets: FakeSocket[] = [];
  const store = new ChatStore({
    url: "wss://sylo.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    signer: () => Promise.resolve(device(calls)),
    ...(server === undefined ? {} : { server }),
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
  await vi.waitFor(() => expect(sockets).toHaveLength(1));
  const socket = sockets[0] as FakeSocket;
  if (options.accept !== false) {
    socket.accept();
  }
  return { store, socket, sockets, calls };
}

const welcome = (proof?: string): ServerFrame => ({
  type: "welcome",
  minor: CAPS_MINOR,
  latestSeq: 0,
  activationKey: KEY,
  serverMinor: CAPS_MINOR,
  caps: ["server_proof"],
  ...(proof === undefined ? {} : { serverProof: proof }),
});

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
  vi.setSystemTime(AT);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a pinned install's chat", () => {
  it("opens a proven connection when the proof of the server says so: the device's nonce for the pin's origin, beside server_proof", async () => {
    const { socket, calls } = await started(saying(true));
    expect(socket.sent[0]).toMatchObject({ type: "hello", serverNonce: NONCE, caps: expect.arrayContaining(["server_proof"]) });
    expect(calls).toEqual(["closed", `opened ${ORIGIN}`]);
  });

  it("signs for the welcome only once the device's core passed its proof", async () => {
    const { socket, calls } = await started(saying(true));
    socket.receive(welcome(PROOF));
    expect(calls.slice(2)).toEqual([`check ${KEY}`, `sign ${KEY}`]);
    expect(socket.sent.map((frame) => frame.type)).toContain("session");
  });

  it("closes a connection whose welcome the device's core refused, having signed and sent nothing", async () => {
    const { store, socket, calls } = await started(saying(true));
    store.send("Hello");
    socket.receive(welcome("another-proof"));
    await vi.advanceTimersByTimeAsync(0);
    expect(calls.filter((call) => call.startsWith("sign"))).toEqual([]);
    expect(socket.sent.map((frame) => frame.type)).toEqual(["hello", "ping"]);
    expect(socket.closedWith).toBe(1000);
  });

  it("opens the connection it always did when the proof says the server proves no connection", async () => {
    const { socket, calls } = await started(saying(false));
    expect(socket.sent[0]).not.toHaveProperty("serverNonce");
    expect(socket.sent[0]).toMatchObject({ caps: ADVERTISED_CAPS.filter((name) => name !== "signin_answers") });
    // a proven connection before it, if any, goes; no nonce is drawn
    expect(calls).toEqual(["closed"]);
  });
});

describe("a socket's own proof (client protocol, rule 1168)", () => {
  /** The install's gate, its proofs passing while `answer.passes`, and the chat's server, whose each socket takes a proof of its own from it. */
  function pinned() {
    const answer: { passes: boolean } = { passes: true };
    const core = fakeCore(() => (answer.passes ? { ok: true, server: SAMPLE_SERVER, proves: true, marked: false } : { ok: false, code: "wrong_challenge" }));
    const http = fakeServer({ "/auth/token": { backendToken: "b.t", edgeToken: "e.t", expires: 1 } });
    const gate = serverGate({ pin: SAMPLE_PIN, core: async () => core, fetch: http.fetch });
    const server: ChatServer = { origin: ORIGIN, socket: provedSocket({ token: async () => "t".repeat(40), gate, open: async () => undefined }) };
    return { answer, core, http, gate, server };
  }

  it("decides its hello: another burst whose proof fails before the socket opens leaves the hello its own proof said, the cap and the nonce", async () => {
    const { answer, http, gate, server } = pinned();
    const { socket } = await started(server, { accept: false });
    answer.passes = false;
    await expect(gate.fetch(http.fetch)(`${SAMPLE_PIN.api}/auth/token`, { method: "POST", body: "{}" })).rejects.toBeInstanceOf(ServerUnproven);
    socket.accept();
    expect(socket.sent[0]).toMatchObject({ type: "hello", serverNonce: NONCE, caps: expect.arrayContaining(["server_proof"]) });
  });

  it("that didn't pass opens no socket, though the socket before it was proven", async () => {
    const { answer, core, server } = pinned();
    const { socket, sockets } = await started(server);
    expect(socket.sent[0]).toMatchObject({ type: "hello", serverNonce: NONCE });
    answer.passes = false;
    const asked = core.nonces.length;
    socket.onclose?.({ code: 1006 });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(core.nonces.length).toBeGreaterThan(asked);
    expect(sockets).toHaveLength(1);
  });
});

describe("an install with no pin", () => {
  it("opens the connection it always did, whatever its device could prove, and checks nothing", async () => {
    const { socket, calls } = await started(undefined);
    expect(socket.sent[0]).not.toHaveProperty("serverNonce");
    expect(socket.sent[0]).toMatchObject({ caps: ADVERTISED_CAPS.filter((name) => name !== "signin_answers") });
    socket.receive({ type: "welcome", minor: CAPS_MINOR, latestSeq: 0, activationKey: KEY, serverMinor: CAPS_MINOR, caps: [] });
    expect(calls).toEqual([`sign ${KEY}`]);
  });
});

describe("a pinned server that answers busy (429) to every proof's request, for ever", () => {
  const secret = "s".repeat(43);
  const tenMinutes = 600_000;

  /** The install's gate on a server whose proof route answers 429 (with `retryAfter`) for ever, or on a network that reaches nothing; each request kept. */
  function forever(answer: "busy" | "lost", retryAfter?: string) {
    const asked: { readonly at: number; readonly url: string; readonly body: string; readonly bearer: boolean }[] = [];
    const fetch: FetchFn = async (url, init) => {
      asked.push({ at: Date.now(), url, body: String(init.body ?? ""), bearer: new Headers(init.headers).has("authorization") });
      if (answer === "lost") {
        throw new TypeError("Network request failed");
      }
      const headers: Record<string, string> = retryAfter === undefined ? {} : { "retry-after": retryAfter };
      return url.endsWith(PROOF_PATH) ? Response.json({ error: "rate_limited" }, { status: 429, headers }) : Response.json({}, { status: 404 });
    };
    const gate = serverGate({ pin: SAMPLE_PIN, core: async () => fakeCore(), fetch });
    return { asked, gate, fetch };
  }

  /** The chat of that install, its sockets kept: none is ever made unless a proof passed. */
  function chatOn(server: ChatServer) {
    const sockets: FakeSocket[] = [];
    const store = new ChatStore({
      url: "wss://sylo.example.com/connect",
      token: () => Promise.resolve("t".repeat(40)),
      signer: () => Promise.resolve(device([])),
      server,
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
    return { store, sockets };
  }

  const gaps = (asked: readonly { readonly at: number }[]) => asked.slice(1).map((each, at) => each.at - (asked[at]?.at ?? 0));

  it("opens no socket and lets no credential leave: the session's secret, the edge token and a message written stay on the device", async () => {
    const { asked, gate, fetch } = forever("busy", "30");
    const sessions = new SessionTokenSource(new SignInClient(SAMPLE_PIN.api, gate.fetch(fetch)), secret);
    const { store, sockets } = chatOn({ origin: ORIGIN, socket: provedSocket({ token: () => sessions.edgeToken(), gate, open: async () => undefined }) });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(asked).toHaveLength(1);
    // a message written in the server's wait reaches for the connection at once, and the gate sends nothing for it
    store.send("Hello");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(asked).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(tenMinutes);
    expect(sockets).toEqual([]);
    expect(asked.every((request) => request.url === `${SAMPLE_PIN.origin}${PROOF_PATH}` && !request.bearer)).toBe(true);
    expect(JSON.stringify(asked)).not.toMatch(/s{43}|t{40}|Hello/);
    store.stop();
  });

  it("asks again, spaced by the server's Retry-After, or ten seconds where it gave none: never in its wait", async () => {
    for (const [retryAfter, waitMs] of [
      ["30", 30_000],
      [undefined, 10_000],
    ] as const) {
      vi.setSystemTime(AT);
      const { asked, gate } = forever("busy", retryAfter);
      const { store, sockets } = chatOn({ origin: ORIGIN, socket: provedSocket({ token: async () => "t".repeat(40), gate, open: async () => undefined }) });
      await vi.advanceTimersByTimeAsync(tenMinutes);
      store.stop();
      expect(sockets).toEqual([]);
      // spaced retries, not one ask and silence: the connection keeps trying as it does for a lost connection
      expect(asked.length, `Retry-After ${retryAfter}`).toBeGreaterThan(tenMinutes / waitMs / 2);
      expect(asked.length, `Retry-After ${retryAfter}`).toBeLessThanOrEqual(tenMinutes / waitMs + 1);
      expect(Math.min(...gaps(asked)), `Retry-After ${retryAfter}`).toBeGreaterThanOrEqual(waitMs);
    }
  });

  it("is asked no faster than a server the network can't reach, even when its Retry-After says zero", async () => {
    const counted = async (answer: "busy" | "lost") => {
      vi.setSystemTime(AT);
      const { asked, gate } = forever(answer, "0");
      const { store } = chatOn({ origin: ORIGIN, socket: provedSocket({ token: async () => "t".repeat(40), gate, open: async () => undefined }) });
      await vi.advanceTimersByTimeAsync(tenMinutes);
      store.stop();
      return asked;
    };
    const lost = await counted("lost");
    const busy = await counted("busy");
    expect(busy.length).toBeGreaterThan(1);
    expect(busy.length).toBeLessThanOrEqual(lost.length);
    expect(Math.min(...gaps(busy))).toBeGreaterThanOrEqual(1_000);
  });
});
