import { describe, expect, it } from "vitest";
import { toBase64url } from "./bytes.ts";
import { activationIdOf, type FillingPage, type FillingVault, startFilling } from "./filling.ts";
import { FakeSocket } from "./socket.fixture.ts";
import { NOW, ORIGIN, RealVault, settle } from "./unlocked.fixture.ts";

const AUDIENCE = new Uint8Array(16).fill(7);
const welcome = {
  type: "welcome",
  minor: 273,
  serverMinor: 273,
  caps: ["web_vault"],
  activationKey: toBase64url(new Uint8Array(32).fill(3)),
  challenge: toBase64url(new Uint8Array(32).fill(9)),
};

function rig() {
  const vault = new RealVault();
  vault.login(ORIGIN);
  const unlocked: ((vault: FillingVault) => void)[] = [];
  const locked: (() => void)[] = [];
  const relays: Parameters<FillingPage["onRelay"]>[0][] = [];
  const finders: Parameters<FillingPage["onLockFinder"]>[0][] = [];
  const forwarded: string[] = [];
  const page: FillingPage = {
    onUnlocked: (listener) => {
      unlocked.push(listener);
      return () => void unlocked.splice(unlocked.indexOf(listener), 1);
    },
    onLocked: (listener) => {
      locked.push(listener);
      return () => void locked.splice(locked.indexOf(listener), 1);
    },
    onRelay: (handler) => {
      relays.push(handler);
      return () => void relays.splice(relays.indexOf(handler), 1);
    },
    onLockFinder: (handler) => {
      finders.push(handler);
      return () => void finders.splice(finders.indexOf(handler), 1);
    },
  };
  const sockets: FakeSocket[] = [];
  const events: string[] = [];
  const crypto = {
    checkFillKey: vault.crypto.checkFillKey.bind(vault.crypto),
    loginMatch: vault.crypto.loginMatch.bind(vault.crypto),
    registrableDomain: vault.crypto.registrableDomain.bind(vault.crypto),
    decodeObject: (() => ({ ok: true, id: AUDIENCE })) as never,
  };
  const stop = startFilling(page, {
    crypto,
    api: "https://api.example",
    edge: "wss://edge.example",
    fetch: vault.fetch,
    createSocket: (url, protocols) => {
      const socket = new FakeSocket(url, protocols);
      sockets.push(socket);
      return socket;
    },
    ask: async () => true,
    forward: (wire) => forwarded.push(wire),
    onRemoved: () => events.push("removed"),
    onLocked: () => events.push("locked"),
    now: () => NOW,
    setTimeout: (run, ms) => setTimeout(run, ms),
    clearTimeout: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
  });
  const unlock = async () => {
    for (const listener of unlocked) {
      listener(vault.vault);
    }
    await settle();
    const socket = sockets.at(-1) as FakeSocket;
    socket.open();
    socket.hear(welcome);
    await settle();
    socket.hear({ type: "vault_state", unlocked: false });
    await settle();
    socket.hear({ type: "vault_state", unlocked: true, until: NOW + 1000 });
    await settle();
    await settle();
    return socket;
  };
  const lock = () => {
    for (const listener of locked) {
      listener();
    }
  };
  return { vault, unlock, lock, stop, events, sockets, relays, finders, forwarded };
}

describe("the fill session", () => {
  it("fills_with_seal: unlocked, the connection opens and a request for the exact login is answered on it", async () => {
    const { vault, unlock } = rig();
    const socket = await unlock();
    socket.hear(vault.request(vault.fillKey()));
    await settle();
    const answers = socket.sent.filter((frame) => frame.type === "signin_answer");
    expect(answers).toHaveLength(1);
    expect(answers[0]).toMatchObject({ requestId: "request-1" });
    expect(String(answers[0]?.sealed).length).toBeGreaterThan(100);
  });

  it("lock_closes_all: the lock tells the server, closes the socket, and a request heard afterwards is answered by nothing", async () => {
    const { vault, unlock, lock, sockets } = rig();
    const socket = await unlock();
    lock();
    expect(socket.sent.at(-1)).toMatchObject({ type: "vault_lock" });
    expect(socket.closedWith).toBe(1000);
    socket.hear(vault.request(vault.fillKey()));
    await settle();
    expect(socket.sent.filter((frame) => frame.type === "signin_answer")).toEqual([]);
    expect(sockets).toHaveLength(1);
  });

  it("unlocking again opens a fresh connection and answers again", async () => {
    const { vault, unlock, lock, sockets } = rig();
    await unlock();
    lock();
    const again = await unlock();
    expect(sockets).toHaveLength(2);
    again.hear(vault.request(vault.fillKey()));
    await settle();
    expect(again.sent.filter((frame) => frame.type === "signin_answer")).toHaveLength(1);
  });

  it("the server ending the unlock locks the page, and removing the device wipes it", async () => {
    const first = rig();
    const ended = await first.unlock();
    ended.hear({ type: "vault_state", unlocked: false });
    expect(first.events).toEqual(["locked"]);
    const second = rig();
    const removed = await second.unlock();
    removed.hear({ type: "device_removed", device: toBase64url(new Uint8Array(16)), at: 1 });
    expect(second.events).toEqual(["removed"]);
    expect(removed.closedWith).toBe(1000);
  });

  it("stopping the session stops everything and leaves no listener", async () => {
    const { unlock, stop, lock } = rig();
    const socket = await unlock();
    stop();
    expect(socket.closedWith).toBe(1000);
    lock();
  });
});

describe("the activation key's id", () => {
  it("is the id the core read from it, and none where it didn't read or has no bytes", () => {
    const id = new Uint8Array(16).fill(1);
    const reading = (result: unknown) => activationIdOf({ decodeObject: () => result } as never);
    expect(reading({ ok: true, id })(new Uint8Array(1))).toEqual(id);
    expect(reading({ ok: false, code: "invalid_object" })(new Uint8Array(1))).toBeUndefined();
  });
});

describe("the Locked relay in the fill session", () => {
  const update = (opId: string) => JSON.stringify({ v: 1, type: "locked_make", opId, id: `d${"B".repeat(21)}`, wrap: "AAAA", sealed: "AAAA", lockPut: "AAAA" });
  const wipe = { type: "files_result", opId: "u-1", outcome: "done" };

  it("the hello names drive_folders, drive_locked and signin_username beside web_vault and signin_hold", async () => {
    const { unlock } = rig();
    const socket = await unlock();
    expect(socket.sent[0]).toMatchObject({
      type: "hello",
      caps: expect.arrayContaining(["web_vault", "signin_hold", "signin_username", "drive_folders", "drive_locked"]),
    });
  });

  it("sends a relayed write frame on the connection, forwards its answer once, and no other frame the connection hears", async () => {
    const { unlock, relays, forwarded, vault } = rig();
    const socket = await unlock();
    expect(relays).toHaveLength(1);
    expect(relays[0]?.(update("u-1"))).toBe("ok");
    expect(socket.sent.at(-1)).toMatchObject({ type: "locked_make", opId: "u-1" });
    expect(relays[0]?.(JSON.stringify({ v: 1, type: "lock_delete", opId: "d-1" }))).toBe("bad_request");
    expect(socket.sent.filter((frame) => frame.type === "lock_delete")).toEqual([]);
    socket.hear(vault.request(vault.fillKey()));
    socket.hear({ type: "files_result", opId: "other", outcome: "done" });
    await settle();
    expect(forwarded).toEqual([]);
    socket.hear(wipe);
    socket.hear(wipe);
    expect(forwarded).toHaveLength(1);
    expect(JSON.parse(forwarded[0] ?? "")).toMatchObject(wipe);
  });

  it("the lock drops what is waiting: nothing is sent after it and no answer to an earlier frame reaches the app on the next unlock", async () => {
    const { unlock, lock, relays, forwarded } = rig();
    const socket = await unlock();
    expect(relays[0]?.(update("u-1"))).toBe("ok");
    lock();
    expect(relays[0]?.(update("u-2"))).toBe("locked");
    socket.hear(wipe);
    const again = await unlock();
    again.hear(wipe);
    expect(forwarded).toEqual([]);
    expect(socket.sent.filter((frame) => frame.type === "locked_make")).toHaveLength(1);
    expect(again.sent.filter((frame) => frame.type === "locked_make")).toEqual([]);
  });

  it("a relay while the connection is not unlocked is refused and sends nothing", async () => {
    const { relays, sockets } = rig();
    expect(relays[0]?.(update("u-1"))).toBe("locked");
    expect(sockets).toEqual([]);
  });

  it("the finder reads the lock records apart from the labels and opens only the one that names the lock and key id", async () => {
    const { vault, unlock, finders } = rig();
    const lock = new Uint8Array(16).fill(1);
    const kid = new Uint8Array(16).fill(2);
    vault.lockItem(lock, kid, new Uint8Array(32).fill(3));
    vault.lockItem(new Uint8Array(16).fill(9), kid, new Uint8Array(32).fill(4));
    await unlock();
    const found = await finders[0]?.({ lock, kid });
    expect(found?.ls).toEqual(new Uint8Array(32).fill(3));
    expect(found?.kid).toEqual(kid);
    expect(await finders[0]?.({ lock, kid: new Uint8Array(16).fill(7) })).toBeUndefined();
    expect(vault.requests.some((request) => request.startsWith("/v1/records/vault/lock"))).toBe(true);
  });
});
