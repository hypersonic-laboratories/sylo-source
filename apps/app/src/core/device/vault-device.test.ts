// The device's part in the vault, against the real crypto core: the vault in a new account's genesis, the head of the core's that adds it
// once to an older account (crypto objects spec, rule 119), every later head carrying its security version (rule 120), and the biometric
// check a saved login is shown or used behind, which never falls back to the passcode (rule 127).
import { type DevDevice, SyloCrypto, type TapeMap } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { type DeviceStore, memoryStore } from "../platform/device-store.ts";
import { heldStore } from "../platform/test-store.ts";
import { AppDevice } from "./app-device.ts";
import { fakeKeys } from "./test-keys.ts";

const NOW = Date.UTC(2026, 9, 19, 12, 0, 0);
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });
const checker = SyloCrypto.instantiate(cachedModule, { environment: "staging" });

function body(head: Uint8Array): TapeMap {
  const decoded = checker.decodeObject("bundle", head);
  if (!decoded.ok) {
    throw new Error(decoded.code);
  }
  return decoded.object;
}

/** A scope an account lists none of: a routine's own, one a head may add. */
const OTHER_SCOPE = `routine:${"A".repeat(22)}`;

/** A device of an account made before the vault: its genesis, a day old, lists the other scopes and no vault security version. */
async function olderAccount(store: DeviceStore = memoryStore()) {
  const dev: DevDevice = (await crypto()).createDevDevice();
  const at = NOW - 86_400_000;
  const made = dev.genesis({
    at,
    epochs: ["connectors", "conversation", "core", "files", "profile", "workspace"].map((scope) => ({ scope, epoch: 1, from: at })),
  });
  if (!made.ok) {
    throw new Error(made.code);
  }
  await store.set("sylo.device", JSON.stringify({ file: encodeBase64url(dev.export()), heads: [encodeBase64url(made.head)] }));
  return AppDevice.open(store, "staging", { now: () => NOW, crypto, keys: null });
}

describe("the vault on the chain", () => {
  it("is in a new account's genesis, and every head the device builds after carries its version on", async () => {
    const device = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto });
    expect(body(device.genesis).ext).toEqual({ vault: 1 });
    expect((body(device.genesis).scopes as TapeMap[]).map((entry) => entry.scope)).toEqual([
      "connectors",
      "conversation",
      "core",
      "files",
      "profile",
      "vault",
      "workspace",
    ]);
    expect(device.vaultKeys().security()).toEqual({ ok: true, security: 1 });
    expect(device.missingScopes()).toEqual([]);
    // the vault is there already: the core makes no second head adding it
    expect(device.headAddingVault()).toBeUndefined();
    const next = device.headAddingEpoch(OTHER_SCOPE);
    if (next === undefined) {
      throw new Error("no head");
    }
    expect(body(next.head).ext).toEqual({ vault: 1 });
    await next.keep();
    expect(device.vaultKeys().security()).toEqual({ ok: true, security: 1 });
  });

  it("is added once to an account made before it, in a head of the core's, and kept on in every head after", async () => {
    const device = await olderAccount();
    expect(device.vaultKeys().security()).toEqual({ ok: true, security: 0 });
    // the vault is added on its own, with its version, never as a missing scope's bare epoch
    expect(device.missingScopes()).toEqual([]);
    const plain = device.headAddingEpoch(OTHER_SCOPE);
    expect(plain === undefined ? "none" : body(plain.head).ext).toBeUndefined();
    const added = device.headAddingVault();
    if (added === undefined) {
      throw new Error("no head");
    }
    const head = body(added.head);
    expect(head.ext).toEqual({ vault: 1 });
    expect((head.scopes as TapeMap[]).filter((entry) => entry.scope === "vault").map((entry) => entry.epoch)).toEqual([1]);
    await added.keep();
    expect(device.vaultKeys().security()).toEqual({ ok: true, security: 1 });
    const next = device.headAddingEpoch(OTHER_SCOPE);
    if (next === undefined) {
      throw new Error("no head");
    }
    expect(body(next.head).ext).toEqual({ vault: 1 });
    await next.keep();
    expect(device.vaultKeys().security()).toEqual({ ok: true, security: 1 });
  });

  it("answers a seal or an open before the vault is added as a refusal, never a throw, saying which of the core's rules it broke", async () => {
    const device = await olderAccount();
    const keys = device.vaultKeys();
    const sealed = keys.sealVault({ id: null, version: 1, contents: { kind: "never-fill", host: "bank.example" }, now: NOW });
    expect(sealed).toEqual({ ok: false, code: "threw:SyloCryptoError", detail: "the_account_has_no_vault_yet" });
    expect(keys.openVault({ kind: "login", id: "AAAAAAAAAAAAAAAAAAAAAA", version: 1 }, undefined, new Uint8Array(8)).ok).toBe(false);
    expect(keys.family()).toBe("dev");
  });

  it("never takes back the head adding the vault for a chain read before it, which lands while the head is kept", async () => {
    const held = heldStore();
    const device = await olderAccount(held.store);
    const before = device.headsAfter(-1);
    const added = device.headAddingVault();
    if (added === undefined) {
      throw new Error("no head");
    }
    const waiting = held.hold();
    const keeping = added.keep();
    await waiting;
    // another reader fetched the account's chain before the backend stored the head: it gets its answer now, mid-keep
    const adopting = device.adoptChain(before);
    held.release();
    await keeping;
    expect(await adopting).toBe(false);
    expect(device.vaultKeys().security()).toEqual({ ok: true, security: 1 });
    expect(device.headsAfter(-1)).toEqual([...before, added.head]);
    // a chain holding the head is taken, and the head kept again stays kept once
    expect(await device.adoptChain([...before, added.head])).toBe(true);
    await added.keep();
    expect(device.headsAfter(-1)).toEqual([...before, added.head]);
    const reopened = await AppDevice.reopen(held.store, "staging", { now: () => NOW, crypto, keys: null });
    expect(reopened?.vaultKeys().security()).toEqual({ ok: true, security: 1 });
  });
});

describe("the biometric check", () => {
  it("passes on the biometric key's signature, showing its prompt", async () => {
    const keys = fakeKeys();
    const device = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto, keys });
    expect(device.presenceClass()).toBe("biometric");
    expect(await device.checkBiometric("Sign in to example.com with your saved login")).toBe("passed");
    expect(keys.prompts).toEqual(["Sign in to example.com with your saved login"]);
  });

  it("says the person dismissed it, and never asks the passcode key in its place", async () => {
    const keys = fakeKeys({ checks: ["cancelled", "invalidated"] });
    const device = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto, keys });
    expect(await device.checkBiometric("Show your example.com password")).toBe("cancelled");
    expect(await device.checkBiometric("Show your example.com password")).toBe("unavailable");
    expect(keys.prompts).toHaveLength(2);
  });

  it("isn't there on a phone whose biometrics aren't set up, which checks with its passcode, nor on a dev device", async () => {
    const keys = fakeKeys({ biometrics: "not-enrolled" });
    const phone = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto, keys });
    expect(phone.presenceClass()).toBe("passcode");
    expect(await phone.checkBiometric("Show your example.com password")).toBe("unavailable");
    expect(keys.prompts).toEqual([]);
    const dev = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto });
    expect(dev.presenceClass()).toBe("none");
    expect(await dev.checkBiometric("Show your example.com password")).toBe("unavailable");
  });
});
