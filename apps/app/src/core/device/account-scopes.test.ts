// The scopes every account lists an epoch of, against the real crypto core and a backend that checks heads as ours does (test-backend.ts): a
// new account's genesis lists `profile` and `workspace` with the others; an account made before them gains one epoch of each in one head, once,
// two devices racing to add them included, no other scope's epochs changing; a head the backend doesn't take leaves the device as it was; and
// the `profile` and `workspace` sub-intents a phone then signs without asking, which open in your Sylo's activation once its chain holds the
// newer head.
import { type DevDevice, SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import type { BackendTarget } from "../recovery/backend.ts";
import { completeScopes } from "./account-scopes.ts";
import { AppDevice } from "./app-device.ts";
import type { FetchFn } from "./enroll.ts";
import { fakeBackend } from "./test-backend.ts";
import { fakeKeys } from "./test-keys.ts";

const NOW = Date.UTC(2026, 9, 16, 12, 0, 0);
const ORIGIN = "https://api.example.com";
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });
const checker = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
const OLD_SCOPES = ["connectors", "conversation", "core"];
/** What an account made that long ago gains: the scopes added since, in scope order. */
const ADDED = ["files", "profile", "workspace"];

/** A desktop's dev device kept from before `profile`: its account's genesis, made a day ago, lists the other scopes. */
async function olderAccount() {
  const store = memoryStore();
  const dev: DevDevice = (await crypto()).createDevDevice();
  const at = NOW - 86_400_000;
  const made = dev.genesis({ at, epochs: OLD_SCOPES.map((scope) => ({ scope, epoch: 1, from: at })) });
  if (!made.ok) {
    throw new Error(made.code);
  }
  await store.set("sylo.device", JSON.stringify({ file: encodeBase64url(dev.export()), heads: [encodeBase64url(made.head)] }));
  const device = await AppDevice.open(store, "staging", { now: () => NOW, crypto, keys: null });
  return { store, device, genesis: made.head, server: fakeBackend(checker, made.head) };
}

/** A phone joining `device`'s account with the recovery words, its keys the platform's, its head stored with the backend. */
async function joinedPhone(device: AppDevice, heads: Uint8Array[], clock: () => number) {
  const words = device.recoveryWords();
  if (words === undefined) {
    throw new Error("no words");
  }
  const keys = fakeKeys();
  const joined = await AppDevice.join(memoryStore(), "staging", { heads: [...heads], words: words.words, wrap: words.wrap }, { now: clock, crypto, keys });
  if (!joined.ok) {
    throw new Error(joined.code);
  }
  heads.push(joined.joining.head);
  return { phone: await joined.joining.keep(), keys };
}

function targetOf(fetch: FetchFn): BackendTarget {
  return { origin: ORIGIN, backendToken: async () => "token", fetch };
}

/** The epochs the last head of `heads` lists, as the backend's core reads them. */
function lastScopes(heads: readonly Uint8Array[]) {
  const opened = checker.openChain({ heads: [...heads], pinned: null });
  if (!opened.ok) {
    throw new Error(opened.code);
  }
  return opened.chain.last().scopes;
}

/** `fetch` holding the first `count` heads posted until all of them came: every device signed its head before any landed. */
function racing(fetch: FetchFn, count: number): FetchFn {
  const held: (() => void)[] = [];
  return async (url, init) => {
    if (init.method === "POST" && new URL(url).pathname === "/v1/bundle" && held.length < count) {
      await new Promise<void>((resolve) => {
        held.push(resolve);
        if (held.length === count) {
          for (const release of held) {
            release();
          }
        }
      });
    }
    return fetch(url, init);
  };
}

describe("the scopes every account lists", () => {
  it("come with a new account's genesis, `files`, `profile`, `vault` and `workspace` among them, so there is nothing to add", async () => {
    const device = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto, keys: fakeKeys() });
    expect(lastScopes([device.genesis]).map(({ scope, epoch }) => ({ scope, epoch }))).toEqual([
      { scope: "connectors", epoch: 1 },
      { scope: "conversation", epoch: 1 },
      { scope: "core", epoch: 1 },
      { scope: "files", epoch: 1 },
      { scope: "profile", epoch: 1 },
      { scope: "vault", epoch: 1 },
      { scope: "workspace", epoch: 1 },
    ]);
    expect(device.missingScopes()).toEqual([]);
    const server = fakeBackend(checker, device.genesis);
    expect(await completeScopes(device, targetOf(server.fetch))).toEqual({ ok: true, added: false });
    expect(server.heads).toHaveLength(1);
  });

  it("gain `files`, `profile` and `workspace` on an account made before them, in one head the backend checks and stores, every other epoch as it was", async () => {
    const { store, device, genesis, server } = await olderAccount();
    expect(device.missingScopes()).toEqual(ADDED);
    expect(device.hasEpoch("profile")).toBe(false);
    expect(device.hasEpoch("files")).toBe(false);
    expect(device.hasEpoch("workspace")).toBe(false);
    expect(await completeScopes(device, targetOf(server.fetch))).toEqual({ ok: true, added: true });
    expect(server.heads).toHaveLength(2);
    const before = lastScopes([genesis]);
    const after = lastScopes(server.heads);
    expect(after.filter((entry) => !ADDED.includes(entry.scope))).toEqual(before);
    expect(after.filter((entry) => ADDED.includes(entry.scope))).toMatchObject([
      { scope: "files", epoch: 1, from: NOW - 120_000 },
      { scope: "profile", epoch: 1, from: NOW - 120_000 },
      { scope: "workspace", epoch: 1, from: NOW - 120_000 },
    ]);
    // Kept on the device: it reopens listing it, and asking again adds nothing.
    const reopened = await AppDevice.open(store, "staging", { now: () => NOW, crypto, keys: null });
    expect(reopened.missingScopes()).toEqual([]);
    expect(reopened.hasEpoch("profile")).toBe(true);
    expect(reopened.hasEpoch("files")).toBe(true);
    expect(reopened.hasEpoch("workspace")).toBe(true);
    expect(await completeScopes(reopened, targetOf(server.fetch))).toEqual({ ok: true, added: false });
    expect(server.heads).toHaveLength(2);
  });

  it("gain it once when two devices add it at once: one head lands, the other device takes the backend's chain and adds nothing", async () => {
    const { device: desktop, server } = await olderAccount();
    const { phone } = await joinedPhone(desktop, server.heads, () => NOW + 1000);
    expect(await desktop.adoptChain([...server.heads])).toBe(true);
    expect([desktop.missingScopes(), phone.missingScopes()]).toEqual([ADDED, ADDED]);
    const fetch = racing(server.fetch, 2);
    const outcomes = await Promise.all([completeScopes(desktop, targetOf(fetch)), completeScopes(phone, targetOf(fetch))]);
    expect(outcomes.map((outcome) => JSON.stringify(outcome)).sort()).toEqual([
      JSON.stringify({ ok: true, added: false }),
      JSON.stringify({ ok: true, added: true }),
    ]);
    expect(server.heads).toHaveLength(3);
    expect(lastScopes(server.heads).filter((entry) => ADDED.includes(entry.scope))).toMatchObject([
      { scope: "files", epoch: 1 },
      { scope: "profile", epoch: 1 },
      { scope: "workspace", epoch: 1 },
    ]);
    expect(desktop.headsAfter(-1)).toEqual(server.heads);
    expect(phone.headsAfter(-1)).toEqual(server.heads);
    expect([desktop.missingScopes(), phone.missingScopes()]).toEqual([[], []]);
  });

  it("are left as they were when the backend doesn't take the head, or can't be reached, and say why", async () => {
    const { device, server } = await olderAccount();
    server.answer.bundle = 503;
    expect(await completeScopes(device, targetOf(server.fetch))).toEqual({ ok: false, failure: "post:unavailable" });
    const unreachable: FetchFn = async () => {
      throw new TypeError("Network request failed");
    };
    expect(await completeScopes(device, targetOf(unreachable))).toEqual({ ok: false, failure: "network" });
    expect(server.heads).toHaveLength(1);
    expect(device.missingScopes()).toEqual(ADDED);
    expect(device.isPastGenesis).toBe(false);
  });
});

describe("a `profile`, `files` or `workspace` sub-intent", () => {
  /** Your Sylo's side: an activation in a core instance of its own, holding the account's chain as the backend serves it. */
  function syloOn(heads: readonly Uint8Array[]) {
    const sylo = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
    const opened = sylo.openChain({ heads: [...heads], pinned: null });
    if (!opened.ok) {
      throw new Error(opened.code);
    }
    return { chain: opened.chain, activation: sylo.createActivation() };
  }

  function bytes(text: string | undefined): Uint8Array {
    return decodeBase64url(text ?? "") ?? new Uint8Array();
  }

  it("is signed on a phone without asking, with its background key, and opens in your Sylo's activation naming `profile` alone", async () => {
    const keys = fakeKeys();
    const phone = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto, keys });
    const { chain, activation } = syloOn([phone.genesis]);
    const logged: Uint8Array[] = [];
    const signer = phone.signer((intent) => logged.push(intent));
    const key = encodeBase64url(activation.keyObject);
    const frame = await signer.subIntent?.(key, "profile");
    const opened = activation.openIntentKeys({ chain, intent: bytes(frame?.intent), now: NOW, sealed: bytes(frame?.sealedKeys) });
    expect(opened).toMatchObject({ ok: true, kind: "sub", role: "background", device: phone.id, released: [{ scope: "profile", epoch: 1 }] });
    expect(keys.prompts).toEqual([]);
    expect(logged).toHaveLength(1);
  });

  it("is signed for `files` on a phone without asking, as for `profile`, and a scope the device does not sign silently is left to the person", async () => {
    const keys = fakeKeys();
    const phone = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto, keys });
    const { chain, activation } = syloOn([phone.genesis]);
    const signer = phone.signer();
    const key = encodeBase64url(activation.keyObject);
    const frame = await signer.subIntent?.(key, "files");
    const opened = activation.openIntentKeys({ chain, intent: bytes(frame?.intent), now: NOW, sealed: bytes(frame?.sealedKeys) });
    expect(opened).toMatchObject({ ok: true, kind: "sub", role: "background", device: phone.id, released: [{ scope: "files", epoch: 1 }] });
    expect(keys.prompts).toEqual([]);
    expect(await signer.subIntent?.(key, "vault")).toBeUndefined();
  });

  it("is signed for `workspace` on a phone without asking, and lets your Sylo wrap one backup's key to the box's restore key", async () => {
    const keys = fakeKeys();
    const phone = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto, keys });
    const { chain, activation } = syloOn([phone.genesis]);
    const key = encodeBase64url(activation.keyObject);
    const frame = await phone.signer().subIntent?.(key, "workspace");
    const opened = activation.openIntentKeys({ chain, intent: bytes(frame?.intent), now: NOW, sealed: bytes(frame?.sealedKeys) });
    expect(opened).toMatchObject({ ok: true, kind: "sub", role: "background", device: phone.id, released: [{ scope: "workspace", epoch: 1 }] });
    expect(keys.prompts).toEqual([]);
    // The box seals with the scope's public key alone, and makes the one-time key your Sylo wraps that backup's key to.
    const box = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
    const epoch = chain.currentEpoch("workspace", NOW);
    if (!epoch.ok) {
      throw new Error(epoch.code);
    }
    const begun = box.beginBackup({ kem: epoch.kem, pk: epoch.pk });
    if (!begun.ok) {
      throw new Error(begun.code);
    }
    const restoreKey = box.createRestoreKey();
    const to = { kem: restoreKey.kem, pk: restoreKey.pk };
    const wrapped = activation.rewrapBackup({ chain, header: begun.header, backup: begun.backup, to, now: NOW });
    expect(wrapped.ok && restoreKey.openBackup({ header: wrapped.header }).ok).toBe(true);
  });

  it("isn't signed on an account made before `profile` until it lists it; then your Sylo opens it once it takes the newer head", async () => {
    const { device, genesis, server } = await olderAccount();
    const { chain, activation } = syloOn([genesis]);
    const key = encodeBase64url(activation.keyObject);
    expect(await device.signer().subIntent?.(key, "profile")).toBeUndefined();
    expect(await device.signer().subIntent?.(key, "files")).toBeUndefined();
    expect(await completeScopes(device, targetOf(server.fetch))).toMatchObject({ ok: true });
    const frame = await device.signer().subIntent?.(key, "profile");
    const open = () => activation.openIntentKeys({ chain, intent: bytes(frame?.intent), now: NOW, sealed: bytes(frame?.sealedKeys) });
    // The sub-intent names the head that added `profile`, which your Sylo fetches before it takes the intent (crypto objects spec, rule 66).
    expect(open()).toMatchObject({ ok: false, code: "unknown_bundle_head" });
    expect(chain.extend(server.heads[1] ?? new Uint8Array())).toMatchObject({ ok: true, seq: 1 });
    expect(open()).toMatchObject({ ok: true, kind: "sub", released: [{ scope: "profile", epoch: 1 }] });
    expect(chain.currentEpoch("connectors", NOW)).toMatchObject({ ok: true, epoch: 1 });
  });
});
