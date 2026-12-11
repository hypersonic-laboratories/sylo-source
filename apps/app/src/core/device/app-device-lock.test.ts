// A Locked statement signed by the app's device with its presence key (crypto objects spec, rules 305 and 306), on the real crypto core and Node's P-256 keys in place of the phone's:
// each verifies as the Durable Object and the key-release Worker check it, each asks the person first with the prompt it was given, and a device whose keys ask nobody signs none.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { describe, expect, it } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import { AppDevice } from "./app-device.ts";
import { fakeKeys } from "./test-keys.ts";

const NOW = Date.UTC(2026, 10, 12, 12, 0, 0);
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });
const LOCK = new Uint8Array(16).fill(0x22);
const KID = new Uint8Array(16).fill(0x23);
const ACTIVATION = new Uint8Array(32).fill(0x24);

async function phone(options: Parameters<typeof fakeKeys>[0] = {}) {
  const keys = fakeKeys(options);
  const device = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto, keys });
  const sylo = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
  const opened = sylo.openChain({ heads: [device.genesis], pinned: null });
  if (!opened.ok) {
    throw new Error(opened.code);
  }
  return { keys, device, chain: opened.chain };
}

describe("the app's device signing Locked statements", () => {
  it("signs a move in, an opening and a password change with the presence key, each after a check that shows its prompt, and the object and the Worker accept them", async () => {
    const { keys, device, chain } = await phone();
    const window = { nbf: NOW - 1000, exp: NOW + 60_000 };
    const put = await device.signLock({ kind: "put", lock: LOCK, kid: KID, items: ["b", "a"], ...window }, "Put files in Locked");
    const open = await device.signLock(
      { kind: "open", lock: LOCK, kid: KID, items: ["a"], work: "w1", activation: ACTIVATION, ...window },
      "Open files from Locked",
    );
    const request = new Uint8Array(32).fill(5);
    const pw = await device.signLock({ kind: "set", lock: LOCK, kid: KID, seq: 3, generation: 1, request, ...window }, "Change Locked's password");
    if (!put.ok || !open.ok || !pw.ok) {
      throw new Error("not signed");
    }
    expect(keys.prompts).toEqual(["Put files in Locked", "Open files from Locked", "Change Locked's password"]);
    expect(chain.verifyLockPut({ statement: put.statement, now: NOW, lock: LOCK, kid: KID, items: ["a", "b"] })).toMatchObject({ ok: true });
    expect(chain.verifyLockPut({ statement: put.statement, now: NOW, lock: LOCK, kid: KID, items: ["a", "c"] })).toMatchObject({ ok: false });
    expect(chain.verifyLockOpen({ statement: open.statement, now: NOW, lock: LOCK, kid: KID, items: ["a"], activation: ACTIVATION, work: "w1" })).toMatchObject(
      { ok: true },
    );
    expect(chain.verifyLockOpen({ statement: open.statement, now: NOW, lock: LOCK, kid: KID, items: ["a"], activation: ACTIVATION, work: "w2" })).toMatchObject(
      { ok: false },
    );
    expect(chain.verifyLockPw({ statement: pw.statement, now: NOW, lock: LOCK, kid: KID, seq: 3 })).toMatchObject({ ok: true, op: "set", generation: 1 });
    expect(chain.verifyLockPw({ statement: pw.statement, now: NOW, lock: LOCK, kid: KID, seq: 4 })).toMatchObject({ ok: false });
  });

  it("signs nothing, and asks nothing, when the person dismisses the check", async () => {
    const { keys, device } = await phone({ checks: ["cancelled"] });
    const signed = await device.signLock({ kind: "put", lock: LOCK, kid: KID, items: ["a"], nbf: NOW - 1000, exp: NOW + 60_000 }, "Put files in Locked");
    expect(signed).toEqual({ ok: false, reason: "cancelled" });
    expect(keys.prompts).toEqual(["Put files in Locked"]);
  });

  it("signs nothing on a dev device, whose software key asks nobody, and the core refuses a window past ten minutes", async () => {
    const dev = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto, keys: null });
    expect(await dev.signLock({ kind: "put", lock: LOCK, kid: KID, items: ["a"], nbf: NOW, exp: NOW + 1000 }, "Put")).toEqual({
      ok: false,
      reason: "no_hardware",
    });
    const { device } = await phone();
    const long = await device.signLock({ kind: "put", lock: LOCK, kid: KID, items: ["a"], nbf: NOW, exp: NOW + 601_000 }, "Put");
    expect(long.ok).toBe(false);
  });

  it("signs nothing and names no presence key for keys the platform made in software, whose check stops no local process", async () => {
    const { device, keys } = await phone({ level: "software", softwareFallback: true, marksSoftware: true });
    expect(device.presenceAlias()).toBeUndefined();
    expect(device.locksWithCheck()).toEqual({ ok: false, why: "no_hardware" });
    expect(await device.signLock({ kind: "put", lock: LOCK, kid: KID, items: ["a"], nbf: NOW - 1000, exp: NOW + 60_000 }, "Put")).toEqual({
      ok: false,
      reason: "no_hardware",
    });
    expect(keys.prompts).toEqual([]);
  });

  it("answers one check for the offer and the refusal: software keys, keys that ask nobody and keys that stopped opening can't sign for Locked, and a hardware key can", async () => {
    const ask = { kind: "put", lock: LOCK, kid: KID, items: ["a"], nbf: NOW - 1000, exp: NOW + 60_000 } as const;
    // an emulator's keys: software whatever was enrolled, with auth-bound keys that ask
    const soft = await phone({ level: "software", asksPerson: true });
    expect(soft.device.locksWithCheck()).toEqual({ ok: false, why: "no_hardware" });
    expect(await soft.device.signLock(ask, "Put")).toEqual({ ok: false, reason: "no_hardware" });
    // a hardware phone whose presence key asks nobody (made with no screen lock): TEE level, no check
    const nobody = await phone({ level: "tee", asksPerson: false });
    expect(nobody.device.presenceAlias()).toBeUndefined();
    expect(nobody.device.locksWithCheck()).toEqual({ ok: false, why: "asks_nobody" });
    expect(await nobody.device.signLock(ask, "Put")).toEqual({ ok: false, reason: "asks_nobody" });
    expect(nobody.keys.prompts).toEqual([]);
    // a phone with hardware keys that ask signs, and says ok exactly when it names a presence key
    const tee = await phone({ level: "tee", asksPerson: true });
    expect(tee.device.locksWithCheck()).toEqual({ ok: true });
    expect(tee.device.presenceAlias()).toBeDefined();
    expect((await tee.device.signLock(ask, "Put")).ok).toBe(true);
  });

  it("says why a check that was shown and not passed, and the keys that stopped opening, never as the check being absent; the keys stay out afterwards", async () => {
    const ask = { kind: "put", lock: LOCK, kid: KID, items: ["a"], nbf: NOW - 1000, exp: NOW + 60_000 } as const;
    const failing = await phone({ checks: ["failed", "failed"] });
    expect(await failing.device.signLock(ask, "Put")).toEqual({ ok: false, reason: "failed" });
    expect(failing.device.locksWithCheck()).toEqual({ ok: true });
    const invalid = await phone({ checks: ["invalidated", "invalidated"] });
    expect(await invalid.device.signLock(ask, "Put")).toEqual({ ok: false, reason: "invalidated" });
    expect(invalid.device.locksWithCheck()).toEqual({ ok: false, why: "invalidated" });
    expect(invalid.device.presenceAlias()).toBeUndefined();
    const prompts = invalid.keys.prompts.length;
    expect(await invalid.device.signLock(ask, "Put")).toEqual({ ok: false, reason: "invalidated" });
    expect(invalid.keys.prompts).toHaveLength(prompts);
  });

  it("names the presence key whose check guards the desktop's copy, and none for a dev device", async () => {
    const { device } = await phone();
    expect(device.presenceAlias()).toMatch(/^sylo\..+\.(biometric|passcode)$/);
    const dev = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto, keys: null });
    expect(dev.presenceAlias()).toBeUndefined();
  });

  it("keeps the wider reasons to Locked: any other presence signature still reads a check that failed or keys that stopped opening as the check not given", async () => {
    const request = { method: "POST", target: "/v1/deletion", body: new Uint8Array() };
    for (const check of ["failed", "invalidated"] as const) {
      const { device } = await phone({ checks: [check, check] });
      expect(await device.presenceRequestProof(request, "Confirm")).toEqual({ ok: false, reason: "unavailable" });
    }
  });
});
