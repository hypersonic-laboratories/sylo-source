import { describe, expect, it, vi } from "vitest";
import { toBase64url } from "./bytes.ts";
import { BACKOFF_FIRST_MS, BACKOFF_MOST_MS, KEEPALIVE_MS, SUBPROTOCOL, VaultConnection } from "./connection.ts";
import { FakeSocket } from "./socket.fixture.ts";

const AUDIENCE = new Uint8Array(16).fill(7);
const CHALLENGE = new Uint8Array(32).fill(9);
const welcome = {
  type: "welcome",
  minor: 273,
  serverMinor: 273,
  caps: ["web_vault"],
  activationKey: toBase64url(new Uint8Array(32).fill(3)),
  challenge: toBase64url(CHALLENGE),
};

async function flush(): Promise<void> {
  for (let each = 0; each < 10; each += 1) {
    await Promise.resolve();
  }
}

function rig() {
  const sockets: FakeSocket[] = [];
  const timers: { run: () => void; ms: number; live: boolean }[] = [];
  const events: string[] = [];
  const frames: unknown[] = [];
  const answers: { type: string; wire: string }[] = [];
  const vault = {
    statement: () => new Uint8Array([1, 2, 3]),
    resume: vi.fn(async (_aud: Uint8Array, _challenge: Uint8Array) => new Uint8Array([4, 5])),
    connectionProof: vi.fn(async (_aud: Uint8Array, _challenge: Uint8Array) => new Uint8Array([6, 7])),
    tokens: vi.fn(async () => ({ edgeToken: "edge-token" })),
  };
  const connection = new VaultConnection(vault, {
    edge: "wss://edge.example",
    createSocket: (url, protocols) => {
      const socket = new FakeSocket(url, protocols);
      sockets.push(socket);
      return socket;
    },
    activationId: () => AUDIENCE,
    caps: ["autonomy"],
    onFrame: (frame) => frames.push(frame),
    onAnswer: (frame, wire) => answers.push({ type: frame.type, wire }),
    onClosed: () => events.push("closed"),
    onReady: () => events.push("ready"),
    onRemoved: () => events.push("removed"),
    onLocked: () => events.push("locked"),
    onRefused: (code) => events.push(`refused:${code}`),
    setTimeout: (run, ms) => {
      const timer = { run, ms, live: true };
      timers.push(timer);
      return timer;
    },
    clearTimeout: (timer) => {
      if (timer !== undefined) {
        (timer as { live: boolean }).live = false;
      }
    },
  });
  const live = () => timers.filter((timer) => timer.live);
  /** Through the welcome, the proof and the unlock to an unlocked connection. */
  const unlockSocket = async (socket: FakeSocket) => {
    socket.open();
    socket.hear(welcome);
    await flush();
    socket.hear({ type: "vault_state", unlocked: false });
    await flush();
    socket.hear({ type: "vault_state", unlocked: true, until: 1_000_000 });
    await flush();
  };
  return { connection, vault, sockets, timers, live, events, frames, answers, unlockSocket };
}

describe("the key page's edge connection", () => {
  it("connects as the vault role with the edge token, says hello with web_vault, proves, and unlocks with the statement and a resume", async () => {
    const { connection, vault, sockets, unlockSocket, events } = rig();
    connection.start();
    await flush();
    const [socket] = sockets;
    expect(socket?.url).toBe("wss://edge.example/connect?role=vault");
    expect(socket?.protocols).toEqual([SUBPROTOCOL, "sylo.bearer.edge-token"]);
    await unlockSocket(socket as FakeSocket);
    expect(socket?.types()).toEqual(["hello", "vault_proof", "vault_unlock"]);
    expect(socket?.sent[0]).toMatchObject({ minor: 273, caps: ["web_vault", "autonomy", "no_gates"] });
    expect(vault.connectionProof).toHaveBeenCalledWith(AUDIENCE, CHALLENGE);
    expect(vault.resume).toHaveBeenCalledWith(AUDIENCE, CHALLENGE);
    expect(events).toEqual(["ready"]);
    expect(connection.ready).toBe(true);
  });

  it("resume_on_reconnect_needs_no_ceremony: a dropped connection opens again after a wait with a new proof and a new resume over the new challenge", async () => {
    const { connection, vault, sockets, live, unlockSocket, events } = rig();
    connection.start();
    await flush();
    await unlockSocket(sockets[0] as FakeSocket);
    (sockets[0] as FakeSocket).drop();
    expect(connection.ready).toBe(false);
    expect(live().some((timer) => timer.ms === BACKOFF_FIRST_MS)).toBe(true);
    live()
      .find((timer) => timer.ms === BACKOFF_FIRST_MS)
      ?.run();
    await flush();
    expect(sockets).toHaveLength(2);
    await unlockSocket(sockets[1] as FakeSocket);
    expect(vault.resume).toHaveBeenCalledTimes(2);
    expect(vault.connectionProof).toHaveBeenCalledTimes(2);
    expect(sockets[1]?.types()).toEqual(["hello", "vault_proof", "vault_unlock"]);
    expect(events).toEqual(["ready", "closed", "ready"]);
  });

  it("waits longer after each failure, to a ceiling, and starts over once unlocked", async () => {
    const { connection, sockets, live, timers, unlockSocket } = rig();
    connection.start();
    await flush();
    const waits: number[] = [];
    for (let each = 0; each < 9; each += 1) {
      (sockets.at(-1) as FakeSocket).drop();
      const timer = live().at(-1);
      waits.push(timer?.ms ?? -1);
      timer?.run();
      await flush();
    }
    expect(waits).toEqual([1000, 2000, 4000, 8000, 16000, 32000, 60000, 60000, 60000]);
    expect(Math.max(...waits)).toBe(BACKOFF_MOST_MS);
    await unlockSocket(sockets.at(-1) as FakeSocket);
    (sockets.at(-1) as FakeSocket).drop();
    expect(live().at(-1)?.ms).toBe(BACKOFF_FIRST_MS);
    expect(timers.length).toBeGreaterThan(9);
  });

  it("lock_sends_vault_lock_and_closes: stop spends the statement, closes, and opens nothing again", async () => {
    const { connection, sockets, live, unlockSocket } = rig();
    connection.start();
    await flush();
    const socket = sockets[0] as FakeSocket;
    await unlockSocket(socket);
    connection.stop();
    expect(socket.types().at(-1)).toBe("vault_lock");
    expect(socket.closedWith).toBe(1000);
    expect(connection.ready).toBe(false);
    socket.drop();
    expect(live()).toEqual([]);
    expect(sockets).toHaveLength(1);
  });

  it("stopped before the token came back opens no socket", async () => {
    const { connection, sockets } = rig();
    connection.start();
    connection.stop();
    await flush();
    expect(sockets).toHaveLength(0);
  });

  it("device_removed_wipes: the page is told once and the connection does not reopen", async () => {
    const { connection, sockets, live, unlockSocket, events } = rig();
    connection.start();
    await flush();
    const socket = sockets[0] as FakeSocket;
    await unlockSocket(socket);
    socket.hear({ type: "device_removed", device: toBase64url(new Uint8Array(16)), at: 5 });
    expect(events).toEqual(["ready", "removed"]);
    expect(live()).toEqual([]);
    expect(sockets).toHaveLength(1);
    expect(connection.ready).toBe(false);
  });

  it("an unlock the server ends tells the page it is locked, and does not reopen", async () => {
    const { connection, sockets, unlockSocket, events, live } = rig();
    connection.start();
    await flush();
    const socket = sockets[0] as FakeSocket;
    await unlockSocket(socket);
    socket.hear({ type: "vault_state", unlocked: false });
    expect(events).toEqual(["ready", "locked"]);
    expect(live()).toEqual([]);
  });

  it("a final refusal ends it; another refusal is waited out", async () => {
    for (const [code, final] of [
      ["wrong_device", true],
      ["unknown_key", true],
      ["busy", false],
    ] as const) {
      const { connection, sockets, events } = rig();
      connection.start();
      await flush();
      const socket = sockets[0] as FakeSocket;
      socket.open();
      socket.hear(welcome);
      await flush();
      socket.hear({ type: "vault_refused", code });
      expect(events).toEqual(final ? [`refused:${code}`] : []);
      expect(socket.closedWith === 1000).toBe(final);
    }
  });

  it("hands signin frames on only while unlocked, and nothing else", async () => {
    const { connection, sockets, frames, unlockSocket } = rig();
    connection.start();
    await flush();
    const socket = sockets[0] as FakeSocket;
    socket.open();
    socket.hear(welcome);
    await flush();
    socket.hear({ type: "autonomy", version: 1, level: "proactive", acts: "proactive", at: 1, store: "store-1" });
    expect(frames).toEqual([]);
    await unlockSocket(socket);
    socket.hear({ type: "autonomy", version: 2, level: "transcendence", acts: "transcendence", actsFirst: true, at: 1, store: "store-1" });
    socket.hear({ type: "pong" });
    expect(frames).toEqual([]);
  });

  it("answers only on an open, unlocked connection, and never later", async () => {
    const { connection, sockets, unlockSocket } = rig();
    const answer = { type: "signin_answer", requestId: "r", sealed: "AAAA" } as const;
    connection.start();
    await flush();
    const socket = sockets[0] as FakeSocket;
    expect(connection.send(answer)).toBe(false);
    socket.open();
    expect(connection.send(answer)).toBe(false);
    await unlockSocket(socket);
    expect(connection.send(answer)).toBe(true);
    expect(socket.types().at(-1)).toBe("signin_answer");
    socket.drop();
    expect(connection.send(answer)).toBe(false);
  });

  it("keeps the connection alive while unlocked", async () => {
    const { connection, sockets, live, unlockSocket } = rig();
    connection.start();
    await flush();
    const socket = sockets[0] as FakeSocket;
    await unlockSocket(socket);
    const ping = live().find((timer) => timer.ms === KEEPALIVE_MS);
    expect(ping).toBeDefined();
    ping?.run();
    expect(socket.sent.at(-1)).toMatchObject({ type: "ping" });
  });

  it("a token it can't get is waited out and tried again", async () => {
    const { connection, vault, sockets, live } = rig();
    vault.tokens.mockRejectedValueOnce(new Error("offline"));
    connection.start();
    await flush();
    expect(sockets).toHaveLength(0);
    live()
      .find((timer) => timer.ms === BACKOFF_FIRST_MS)
      ?.run();
    await flush();
    expect(sockets).toHaveLength(1);
  });
});

describe("the frames of the Locked relay", () => {
  const result = { type: "files_result", opId: "p-1", outcome: "done" };

  it("sends a checked frame's text only while the connection is open and unlocked", async () => {
    const { connection, sockets, unlockSocket } = rig();
    expect(connection.sendWire("{}")).toBe(false);
    connection.start();
    await flush();
    const socket = sockets[0] as FakeSocket;
    socket.open();
    expect(connection.sendWire('{"type":"x"}')).toBe(false);
    await unlockSocket(socket);
    expect(connection.sendWire('{"type":"x"}')).toBe(true);
    expect(socket.sent.at(-1)).toEqual({ type: "x" });
    connection.stop();
    expect(connection.sendWire('{"type":"y"}')).toBe(false);
  });

  it("tells the page when an open connection closes under it, so what was sent on it is dropped", async () => {
    const { connection, sockets, unlockSocket, events } = rig();
    connection.start();
    await flush();
    await unlockSocket(sockets[0] as FakeSocket);
    (sockets[0] as FakeSocket).drop();
    expect(events).toEqual(["ready", "closed"]);
  });

  it("hands a files_result to the relay with the text it came as, and a signin to the engine alone, and only once unlocked", async () => {
    const { connection, sockets, unlockSocket, answers, frames } = rig();
    connection.start();
    await flush();
    const socket = sockets[0] as FakeSocket;
    socket.open();
    socket.hear(welcome);
    await flush();
    socket.hear(result);
    expect(answers).toEqual([]);
    await unlockSocket(socket);
    socket.hear(result);
    expect(answers).toHaveLength(1);
    expect(answers[0]?.type).toBe("files_result");
    expect(JSON.parse(answers[0]?.wire ?? "{}")).toMatchObject(result);
    expect(frames).toEqual([]);
    socket.hear({ type: "autonomy", version: 1, level: "transcendence", acts: "transcendence", actsFirst: true, at: 1, store: "store-1" });
    expect(answers).toHaveLength(1);
    expect(frames).toEqual([]);
  });
});
