// An unlocked key page is a device that can answer a sign-in request (client protocol, rules 915 and 1078): the object counts it as a holder for a
// browser task's `run_update`, and says so the moment a vault connection unlocks, locks, lapses or closes. The desk is driven with a socket that keeps
// its attachment and a stand-in for the keys; what the object does with the callbacks is `#holderMoved`'s, which tells every task waiting on the Vault.
import { encodeBase64url } from "@sylo/protocol/base64url";
import { CAPS_MINOR } from "@sylo/protocol/client/caps";
import { SIGNIN_MINOR } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import object from "./sylo.ts?raw";
import type { SyloKeys } from "./sylo-keys.ts";
import { VaultDesk, type VaultDeskHost } from "./web-vault.ts";

const DEVICE = new Uint8Array(16).fill(1);
const HOUR = 3_600_000;
const AT = 1_000_000_000_000;

interface Kept {
  attachment: unknown;
  open: boolean;
}

/** A vault connection's socket: it keeps its attachment as workerd does and records nothing else. */
function socketOf(kept: Kept = { attachment: null, open: true }): WebSocket {
  return {
    get readyState() {
      return kept.open ? 1 : 3;
    },
    serializeAttachment: (value: unknown) => {
      kept.attachment = JSON.parse(JSON.stringify(value));
    },
    deserializeAttachment: () => kept.attachment,
    send: () => undefined,
    close: () => {
      kept.open = false;
    },
  } as unknown as WebSocket;
}

/** The keys of a Sylo whose chain lists one web entry, `DEVICE`, and takes every proof and statement as that device's. */
const keys = {
  hasChain: true,
  activationKey: "activation",
  loadChain: async () => true,
  verifyVaultProof: async () => ({ ok: true, device: DEVICE, role: "background" }),
  webEntry: () => ({ until: AT + 24 * HOUR }),
  verifyVaultUnlock: () => ({ ok: true, device: DEVICE, id: new Uint8Array(32).fill(5), at: AT, until: AT + 12 * HOUR, be: true, bs: false }),
} as unknown as SyloKeys;

function deskOf(sockets: WebSocket[], told: string[], clock: { now: number }, relayed: string[] = []): VaultDesk {
  const host: VaultDeskHost = {
    serverMinor: CAPS_MINOR,
    sockets: () => sockets,
    keys: () => keys,
    heads: () => async () => [],
    kv: { get: () => undefined, put: () => undefined } as unknown as VaultDeskHost["kv"],
    retired: () => false,
    now: () => clock.now,
    wake: () => undefined,
    opened: async () => [],
    answer: () => undefined,
    lock: (_socket, frame) => void relayed.push(frame.type),
    relocked: () => void told.push("relocked"),
    unlocked: () => void told.push("unlocked"),
    log: () => undefined,
    failed: (error) => {
      throw error;
    },
  };
  return new VaultDesk(host);
}

const send = (desk: VaultDesk, socket: WebSocket, frame: Record<string, unknown>) => desk.receive(socket, JSON.stringify({ v: 1, ...frame }));

/** A connection through its hello and proof, locked. */
async function proved(desk: VaultDesk, socket: WebSocket): Promise<void> {
  await send(desk, socket, { type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps: ["web_vault"] });
  await send(desk, socket, { type: "vault_proof", proof: encodeBase64url(new Uint8Array(64).fill(3)) });
}

const unlockFrame = { type: "vault_unlock", statement: encodeBase64url(new Uint8Array(40).fill(4)), resume: encodeBase64url(new Uint8Array(40).fill(6)) };

function started() {
  const kept: Kept = { attachment: null, open: true };
  const socket = socketOf(kept);
  socket.serializeAttachment({ phase: "hello", role: "vault", minor: CAPS_MINOR });
  const told: string[] = [];
  const relayed: string[] = [];
  const clock = { now: AT };
  return { kept, socket, told, relayed, clock, desk: deskOf([socket], told, clock, relayed) };
}

describe("an unlocked vault connection as a holder", () => {
  it("unlocked_vault_is_a_holder: after its unlock the object counts it, and is told at once", async () => {
    const { desk, socket, told } = started();
    await proved(desk, socket);
    await send(desk, socket, unlockFrame);
    expect(desk.holdsRequests(SIGNIN_MINOR)).toBe(true);
    expect(told).toEqual(["unlocked"]);
  });

  it("locked_vault_is_not: before its unlock, after its lock, and past its statement's end it is no holder, and the object is told each time it stops being one", async () => {
    const { desk, socket, told, clock } = started();
    await proved(desk, socket);
    expect(desk.holdsRequests(SIGNIN_MINOR)).toBe(false);
    expect(told).toEqual([]);
    await send(desk, socket, unlockFrame);
    await send(desk, socket, { type: "vault_lock" });
    expect(desk.holdsRequests(SIGNIN_MINOR)).toBe(false);
    expect(told).toEqual(["unlocked", "relocked"]);

    const next = started();
    await proved(next.desk, next.socket);
    await send(next.desk, next.socket, unlockFrame);
    next.clock.now = AT + 12 * HOUR + 1;
    expect(next.desk.holdsRequests(SIGNIN_MINOR)).toBe(false);
    next.desk.check();
    expect(next.told).toEqual(["unlocked", "relocked"]);
    expect(clock.now).toBe(AT);
  });

  it("a connection that closed while unlocked is no holder, and the object is told", async () => {
    const { desk, socket, told, kept } = started();
    await proved(desk, socket);
    await send(desk, socket, unlockFrame);
    kept.open = false;
    desk.closed(socket);
    expect(desk.holdsRequests(SIGNIN_MINOR)).toBe(false);
    expect(told).toEqual(["unlocked", "relocked"]);
  });

  it("a connection that speaks less than the sign-in minor is no holder", async () => {
    const { desk, socket } = started();
    await proved(desk, socket);
    await send(desk, socket, unlockFrame);
    expect(desk.holdsRequests(CAPS_MINOR + 1)).toBe(false);
  });
});

describe("Locked's frames on a vault connection (the key page's relay)", () => {
  const LockCaps = ["web_vault", "drive_folders", "drive_locked"];
  const lockedList = { type: "locked_list", requestId: "r1" };
  const connect = async (caps: string[]) => {
    const made = started();
    await send(made.desk, made.socket, { type: "hello", minor: CAPS_MINOR, afterSeq: 0, caps });
    await send(made.desk, made.socket, { type: "vault_proof", proof: encodeBase64url(new Uint8Array(64).fill(3)) });
    return made;
  };

  it("relay.unlocked-only: a Locked frame reaches the desk from a proved connection only once it is unlocked, and not after its lock", async () => {
    const { desk, socket, relayed } = await connect(LockCaps);
    await send(desk, socket, lockedList);
    expect(relayed).toEqual([]);
    expect(desk.provedDevice(socket)).toBeUndefined();
    await send(desk, socket, unlockFrame);
    expect(desk.provedDevice(socket)).toEqual(DEVICE);
    // another connection of the object (a companion's or a full device's) has no proved device
    expect(desk.provedDevice(socketOf({ attachment: { phase: "open", role: "companion", minor: CAPS_MINOR }, open: true }))).toBeUndefined();
    expect(desk.deviceOf(socketOf({ attachment: { phase: "open", role: "client", minor: CAPS_MINOR }, open: true }))).toBeUndefined();
    expect(desk.deviceOf(socket)).toBe(encodeBase64url(DEVICE));
    await send(desk, socket, lockedList);
    await send(desk, socket, { type: "lock_delete", opId: "d" });
    await send(desk, socket, { type: "vault_lock" });
    await send(desk, socket, lockedList);
    expect(relayed).toEqual(["locked_list"]);
    expect(desk.provedDevice(socket)).toBeUndefined();
  });

  it("relay.only-locked: a plain file part, a plain move, or a Locked frame on a connection that did not say drive_locked is refused before the desk", async () => {
    const said = await connect(LockCaps);
    await send(said.desk, said.socket, unlockFrame);
    await send(said.desk, said.socket, { type: "items_move", opId: "m", items: ["fAAAAAAAAAAAAAAAAAAAAA"], to: "dAAAAAAAAAAAAAAAAAAAAA" });
    await send(said.desk, said.socket, { type: "file_part", opId: "x" });
    await send(said.desk, said.socket, { type: "files_list", requestId: "q" });
    expect(said.relayed).toEqual([]);
    const silent = await connect(["web_vault"]);
    await send(silent.desk, silent.socket, unlockFrame);
    await send(silent.desk, silent.socket, lockedList);
    expect(silent.relayed).toEqual([]);
  });

  it("relay.sylo-asks: Sylo's request to open Locked goes to an unlocked key page that said drive_locked, and to no locked or silent one", async () => {
    const said = await connect(LockCaps);
    const sent: string[] = [];
    (said.socket as unknown as { send: (text: string) => void }).send = (text) => void sent.push(text);
    const request = { type: "lock_open_request", request: "ask1", said: "open my passport" } as never;
    said.desk.tellSpeaking(request, "drive_locked");
    expect(sent).toEqual([]);
    await send(said.desk, said.socket, unlockFrame);
    sent.length = 0;
    said.desk.tellSpeaking(request, "drive_locked");
    expect(sent.map((text) => JSON.parse(text).type)).toEqual(["lock_open_request"]);
  });

  it("relay.object: the object routes a vault connection's Locked frames on the files order and gives the desk the proved device, and no other connection's", () => {
    expect(object).toContain("lock: (socket, frame) => this.#vaultLock(socket, frame)");
    expect(object).toContain("provedOf: (socket) => this.#vault.provedDevice(socket)");
    expect(object).toContain('this.#vault.tellSpeaking(frame, "drive_locked")');
  });
});

describe("the object's side", () => {
  it("counts the desk's holder and moves the holders on unlock and lock", () => {
    expect(object).toContain("this.#vault.holdsRequests(SIGNIN_MINOR, cap)");
    expect(object).toContain("unlocked: () => this.#holderMoved()");
    expect(object).toContain("this.#autonomy.markedFrame()");
    expect(object).toMatch(/broadcastMarked: \(frame\) => \{\s*this\.#sendToMarked\(frame\);\s*\/\/[^\n]*\n\s*this\.#vault\.tell\(frame\);/);
    expect(object).toMatch(/relocked: \(\) => \{\s*this\.#vaultRelocked\(\);\s*this\.#holderMoved\(\);/);
  });
});
