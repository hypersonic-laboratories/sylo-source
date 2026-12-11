// A browser's chat with your Sylo as a companion, against a fake server speaking client protocol 1.20 that checks each proof with the real crypto
// core and welcomes it again, as your Sylo does (rules 250 to 255): a live grant connects and chats; an ended, expired or cancelled grant, or one
// naming another browser's key, connects no more, and the browser forgets its login; a refusal for now is tried again; nothing only a device sends.
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { ClientFrame } from "@sylo/protocol/client/frames";
import { describe, expect, it, vi } from "vitest";
import { ChatStore } from "../chat/store.ts";
import { AppDevice, type DeviceSigner } from "../device/app-device.ts";
import { type DeviceStore, memoryStore } from "../platform/device-store.ts";
import { CompanionCore } from "./companion-core.ts";
import { indexedDbShelf } from "./session-key.ts";
import { accountAndSylo, browserCrypto, fakeIndexedDb, HOURS_12, T0 } from "./test-companion.ts";
import { DEVICE_ONLY, FakeSylo } from "./test-sylo.ts";

const subtle = globalThis.crypto.subtle;
const NOW = T0 + 60_000;

/**
 * A browser that kept a login for a grant a device signed, chatting with your Sylo through the fake server; `signer` is handed to its chat
 * besides, as a mistake would.
 */
async function browser(options: { readonly otherKey?: boolean; readonly signer?: () => Promise<DeviceSigner | undefined> } = {}) {
  const indexedDb = fakeIndexedDb();
  const store: DeviceStore = memoryStore();
  const core = new CompanionCore({ store, shelf: indexedDbShelf(indexedDb.factory), crypto: browserCrypto, subtle, now: () => NOW });
  const key = await core.newSessionKey();
  const other = await subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, false, ["sign", "verify"]);
  const named = options.otherKey === true ? new Uint8Array(await subtle.exportKey("raw", other.publicKey)) : key.publicKey;
  const account = accountAndSylo();
  const grant = account.grant(named);
  await core.keep(account.login(grant));
  const sylo = new FakeSylo(account, () => NOW);
  let next = 0;
  const chat = new ChatStore({
    url: "wss://edge.example.com/connect",
    token: () => Promise.resolve("t".repeat(40)),
    companion: { prove: (activationKey, challenge) => core.prove(activationKey, challenge), ended: (how) => void core.end(how) },
    ...(options.signer === undefined ? {} : { signer: options.signer }),
    socket: sylo.socket,
    newId: () => {
      next += 1;
      return `msg-${next}`;
    },
    random: () => 0.5,
    now: () => NOW,
  });
  return { core, chat, sylo, grant, indexedDb, store };
}

const types = (frames: readonly ClientFrame[]) => frames.map((frame) => frame.type);

describe("a browser's chat as a companion", () => {
  it("connects with a live grant, proves itself, then reads and chats; what it wrote before goes after the proof", async () => {
    const { chat, sylo } = await browser();
    chat.send("written before connecting");
    chat.start();
    await vi.waitFor(() => expect(chat.getSnapshot().isSynced).toBe(true));
    expect(types(sylo.received[0] ?? [])).toEqual(["hello", "companion", "ping", "send"]);
    expect(chat.getSnapshot()).toMatchObject({ isOpen: true, isCompanion: true });
    expect(chat.getSnapshot().hasEnded).toBeUndefined();
    chat.send("and now");
    await vi.waitFor(() => expect(chat.getSnapshot().items.filter((item) => item.kind === "person" && item.status === "sent")).toHaveLength(2));
    chat.stop();
  });

  it("connects no more once your Sylo ends the grant, and the browser forgets its login and key", async () => {
    const { chat, sylo, core, indexedDb, store } = await browser();
    chat.start();
    await vi.waitFor(() => expect(chat.getSnapshot().isSynced).toBe(true));
    const socket = sylo.sockets[0];
    socket?.reply({ type: "companion_end", reason: "ended" });
    socket?.end(1008);
    await vi.waitFor(() => expect(core.getSnapshot()).toEqual({ state: "none", ended: { reason: "ended" } }));
    await vi.waitFor(() => expect(chat.getSnapshot().status.kind).toBe("stopped"));
    expect(chat.getSnapshot().hasEnded).toBe(true);
    expect(indexedDb.records()).toHaveLength(0);
    expect(await store.get("sylo.companion")).toBeUndefined();
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(sylo.sockets).toHaveLength(1);
  });

  it("is refused with a grant a device ended, or one naming another browser's key, and connects no more", async () => {
    const ended = await browser();
    ended.sylo.cancelled.push({ intent: ended.grant.id });
    ended.chat.start();
    await vi.waitFor(() => expect(ended.core.getSnapshot()).toEqual({ state: "none", ended: { reason: "refused", code: "cancelled" } }));
    await vi.waitFor(() => expect(ended.chat.getSnapshot().status.kind).toBe("stopped"));

    const stolen = await browser({ otherKey: true });
    stolen.chat.start();
    await vi.waitFor(() => expect(stolen.core.getSnapshot()).toEqual({ state: "none", ended: { reason: "refused", code: "unknown_key" } }));
    expect(types(stolen.sylo.received[0] ?? [])).toEqual(["hello", "companion"]);
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(stolen.sylo.sockets).toHaveLength(1);
  });

  it("tries again after a refusal for now, with a new proof for the new connection", async () => {
    const { chat, sylo, core } = await browser();
    sylo.refuseNext.push("unavailable");
    chat.start();
    await vi.waitFor(() => expect(chat.getSnapshot().isSynced).toBe(true), { timeout: 3000 });
    expect(sylo.sockets).toHaveLength(2);
    const proofs = sylo.received.map((frames) => frames.find((frame) => frame.type === "companion"));
    expect(proofs[0]).toBeDefined();
    expect(proofs[1]).toBeDefined();
    expect(proofs[1]).not.toEqual(proofs[0]);
    expect(core.getSnapshot()).toMatchObject({ state: "kept" });
    chat.stop();
  });

  it("past its grant's end, makes no proof, forgets its login and connects no more", async () => {
    const { chat, sylo, store, indexedDb } = await browser();
    const late = new CompanionCore({ store, shelf: indexedDbShelf(indexedDb.factory), crypto: browserCrypto, subtle, now: () => T0 + HOURS_12 });
    const lateChat = new ChatStore({
      url: "wss://edge.example.com/connect",
      token: () => Promise.resolve("t".repeat(40)),
      companion: { prove: (activationKey, challenge) => late.prove(activationKey, challenge), ended: (how) => void late.end(how) },
      socket: sylo.socket,
      random: () => 0.5,
    });
    lateChat.start();
    await vi.waitFor(() => expect(lateChat.getSnapshot().status.kind).toBe("stopped"));
    expect(late.getSnapshot()).toEqual({ state: "none", ended: { reason: "expired" } });
    expect(types(sylo.received[0] ?? [])).toEqual(["hello"]);
    expect(chat.getSnapshot().isOpen).toBe(false);
  });

  it("sends nothing only a full device sends: not a session, an approval, a routine, an account or the autonomy level", async () => {
    const { chat, sylo } = await browser();
    chat.start();
    await vi.waitFor(() => expect(chat.getSnapshot().isSynced).toBe(true));
    sylo.sockets[0]?.reply({ type: "rekey", activationKey: "A".repeat(40) });
    const results: unknown[] = [];
    chat.onAutonomy((event) => results.push(event));
    chat.setAutonomy("op-1", "proactive", 1, "store-1");
    expect(results).toEqual([{ kind: "autonomy_result", opId: "op-1", outcome: "refused", code: "device_required" }]);
    chat.renewRoutine("R".repeat(22), "r".repeat(80), "I".repeat(43));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(types(sylo.received[0] ?? []).filter((type) => DEVICE_ONLY.has(type))).toEqual([]);
    chat.stop();
  });

  it("answers no ask for the `profile` scope, the browser's logins, even beside a full device's signer that signs one without asking", async () => {
    const device = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto: browserCrypto, keys: null });
    const full = device.signer();
    const asked: string[] = [];
    const signer: DeviceSigner = {
      session: (activationKey) => full.session(activationKey),
      subIntent: (activationKey, scope) => {
        asked.push(scope);
        return full.subIntent?.(activationKey, scope);
      },
    };
    const activation = (await browserCrypto()).createActivation();
    expect(await signer.subIntent?.(encodeBase64url(activation.keyObject), "profile")).toMatchObject({ type: "session" });
    asked.length = 0;
    const { chat, sylo } = await browser({ signer: async () => signer });
    chat.start();
    await vi.waitFor(() => expect(chat.getSnapshot().isSynced).toBe(true));
    sylo.sockets[0]?.reply({ type: "intent_request", requestId: "req-1", state: "open", scope: "profile", reason: "use" });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(types(sylo.received[0] ?? []).filter((type) => DEVICE_ONLY.has(type))).toEqual([]);
    expect(asked).toEqual([]);
    chat.stop();
  });
});
