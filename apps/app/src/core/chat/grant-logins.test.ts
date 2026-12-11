// The person says yes to the card of a login your Sylo is making: the device's own check comes first, and only after it the Vault's chain gets its `logins` epoch, a `logins`
// sub-intent is signed and sent, and the card is answered, in that order. No request of a Sylo makes the device sign `logins` by itself.
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { decodeClientFrame, encodeServerFrame } from "@sylo/protocol/client/codec";
import type { ClientFrame, ServerFrame } from "@sylo/protocol/client/frames";
import type { SessionSigner } from "@sylo/protocol/client/session";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SocketLike } from "./connection.ts";
import { ChatStore } from "./store.ts";

const AT = Date.UTC(2026, 11, 3, 12, 0, 0);
const TOKEN = "t".repeat(40);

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
      this.onmessage?.({ data: encodeServerFrame(frame, { minor: CAPS_MINOR, caps: new Set(["vault_make"]) }) });
    }
  }
}

const make: ServerFrame = {
  type: "vault_request",
  requestId: "vault-request-01",
  state: "open",
  ask: { what: "login", op: "make", site: "example.com" },
  expires: AT + 86_400_000,
};

/** A device that would sign `logins` for anyone who asked: the store decides whether it is asked. */
const device: SessionSigner = {
  session: (activationKey) => ({ type: "session", intent: `intent-${activationKey}`, sealedKeys: "AA" }),
  subIntent: (activationKey, scope) => ({ type: "session", intent: `sub-${scope}-${activationKey}`, sealedKeys: "BB" }),
};

async function connected(request: ServerFrame = make) {
  const sockets: FakeSocket[] = [];
  const store = new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve(TOKEN),
    signer: () => Promise.resolve(device),
    socket: (url, protocols) => {
      const socket = new FakeSocket(url, protocols);
      sockets.push(socket);
      return socket;
    },
    newId: () => "msg-1",
    random: () => 0.5,
    now: () => AT,
  });
  store.start();
  await vi.waitFor(() => expect(sockets.at(-1)?.readyState).toBe(0));
  const socket = sockets.at(-1) as FakeSocket;
  socket.accept();
  socket.receive(
    { type: "welcome", minor: CAPS_MINOR, latestSeq: 0, serverMinor: CAPS_MINOR, activationKey: "act-1", caps: ["vault_make"] },
    { type: "presence", state: "idle", since: AT },
    { type: "pong" },
    request,
  );
  const after = () => socket.sent.slice(socket.sent.findIndex((frame) => frame.type === "session") + 1);
  return { store, socket, after };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "setInterval", "clearTimeout", "clearInterval", "Date"] });
  vi.setSystemTime(AT);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the yes to a login your Sylo is making", () => {
  it("signs `logins` and answers `done`, in that order, after the check said ok and the chain lists the epoch", async () => {
    const { store, socket, after } = await connected();
    const order: string[] = [];
    store.setLoginsEpoch(async () => {
      order.push("epoch");
      return true;
    });
    const result = await store.grantLogins("vault-request-01", async () => {
      order.push("check");
      return "ok";
    });
    expect(result).toBe("done");
    expect(order).toEqual(["check", "epoch"]);
    await vi.advanceTimersByTimeAsync(0);
    expect(after().filter((frame) => frame.type === "session" || frame.type === "vault_answer")).toEqual([
      { type: "session", intent: "sub-logins-act-1", sealedKeys: "BB" },
      { type: "vault_answer", requestId: "vault-request-01", outcome: "done" },
    ]);
    expect(socket.sent.filter((frame) => frame.type === "vault_answer")).toHaveLength(1);
  });

  it("sends nothing when the check is cancelled or fails, and signs nothing", async () => {
    for (const checked of ["cancelled", "failed"] as const) {
      const { store, after } = await connected();
      const epoch = vi.fn(async () => true);
      store.setLoginsEpoch(epoch);
      expect(await store.grantLogins("vault-request-01", async () => checked)).toBe(checked);
      await vi.advanceTimersByTimeAsync(0);
      expect(epoch).not.toHaveBeenCalled();
      expect(after().filter((frame) => frame.type === "session" || frame.type === "vault_answer")).toEqual([]);
    }
  });

  it("answers `unable` and signs nothing on a device with no check", async () => {
    const { store, after } = await connected();
    store.setLoginsEpoch(async () => true);
    expect(await store.grantLogins("vault-request-01", async () => "unable")).toBe("unable");
    await vi.advanceTimersByTimeAsync(0);
    expect(after().filter((frame) => frame.type === "session" || frame.type === "vault_answer")).toEqual([
      { type: "vault_answer", requestId: "vault-request-01", outcome: "unable" },
    ]);
  });

  it("sends nothing when the Vault cannot list an epoch of `logins`", async () => {
    const { store, after } = await connected();
    store.setLoginsEpoch(async () => false);
    expect(await store.grantLogins("vault-request-01", async () => "ok")).toBe("failed");
    await vi.advanceTimersByTimeAsync(0);
    expect(after().filter((frame) => frame.type === "session" || frame.type === "vault_answer")).toEqual([]);
  });

  it("does nothing for a request that is not an open make, or one that ended while the check was up", async () => {
    const level: ServerFrame = {
      type: "vault_request",
      requestId: "vault-request-02",
      state: "open",
      ask: { what: "autonomy", level: "proactive" },
      expires: AT + 300_000,
    };
    const { store, socket, after } = await connected(level);
    const check = vi.fn(async () => "ok" as const);
    expect(await store.grantLogins("vault-request-02", check)).toBe("gone");
    expect(check).not.toHaveBeenCalled();
    socket.receive(make);
    store.setLoginsEpoch(async () => true);
    const asking = store.grantLogins("vault-request-01", async () => {
      socket.receive({ ...make, state: "closed" });
      return "ok";
    });
    expect(await asking).toBe("gone");
    await vi.advanceTimersByTimeAsync(0);
    expect(after().filter((frame) => frame.type === "session" || frame.type === "vault_answer")).toEqual([]);
  });

  it("never signs `logins` for a request of your Sylo's with no lease held", async () => {
    const { socket, after } = await connected();
    socket.receive({ type: "intent_request", requestId: "r-1", state: "open", scope: "logins", reason: "use" });
    await vi.advanceTimersByTimeAsync(0);
    expect(after().filter((frame) => frame.type === "session")).toEqual([]);
  });
});
