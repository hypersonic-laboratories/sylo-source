// This device's Remote grant against the real crypto core, with the phone's key module stood in for by Node's P-256 keys (test-keys.ts): turning Remote on is signed
// only with a presence key after the person's check, turning it off with the background key and no check, and each verifies as a computer checks it.
import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { decodeBase64url } from "@sylo/protocol/base64url";
import { describe, expect, it } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import { AppDevice } from "./app-device.ts";
import { fakeKeys } from "./test-keys.ts";

const NOW = Date.UTC(2026, 10, 12, 12, 0, 0);
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });

async function phone(options: Parameters<typeof fakeKeys>[0] = {}) {
  const keys = fakeKeys(options);
  const device = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto, keys });
  const sylo = SyloCrypto.instantiate(cachedModule, { environment: "staging" });
  const opened = sylo.openChain({ heads: [device.genesis], pinned: null });
  if (!opened.ok) {
    throw new Error(opened.code);
  }
  const verify = (signed: string, lastSeq = 0) =>
    opened.chain.verifyRemoteGrant({ grant: decodeBase64url(signed) ?? new Uint8Array(), account: device.account(), lastSeq, now: NOW + 1000 });
  return { keys, device, sylo, verify };
}

describe("this device's Remote grant", () => {
  it("signs a yes with a presence key after the person's check, over the newest head, and a computer verifies it", async () => {
    const { keys, device, sylo, verify } = await phone();
    const signed = await device.remoteGrant().sign(true, 1);
    if (!signed.ok) {
      throw new Error(signed.reason);
    }
    expect(keys.prompts).toHaveLength(1);
    expect(keys.signs).toEqual({ sync: 0, async: 0 });
    const verified = verify(signed.signed);
    expect(verified).toMatchObject({ ok: true, on: true, seq: 1 });
    expect(["biometric", "passcode"]).toContain(verified.ok ? verified.role : "");
    const read = sylo.decodeRemoteGrant(decodeBase64url(signed.signed) ?? new Uint8Array());
    expect(read).toMatchObject({ ok: true, on: true, seq: 1, nbf: NOW });
  });

  it("signs nothing when the person dismisses the check, and when the platform has no check set up", async () => {
    const cancelled = await phone({ checks: ["cancelled"] });
    expect(await cancelled.device.remoteGrant().sign(true, 1)).toEqual({ ok: false, reason: "cancelled" });
    const none = await phone({ checks: ["unavailable", "unavailable"] });
    expect(await none.device.remoteGrant().sign(true, 1)).toEqual({ ok: false, reason: "unavailable" });
  });

  it("signs a no with the background key and asks nobody, even where every check would be dismissed", async () => {
    const { keys, device, verify } = await phone({ checks: ["cancelled", "cancelled", "cancelled"] });
    const signed = await device.remoteGrant().sign(false, 2);
    if (!signed.ok) {
      throw new Error(signed.reason);
    }
    expect(keys.prompts).toEqual([]);
    expect(keys.signs.sync + keys.signs.async).toBe(1);
    expect(verify(signed.signed, 1)).toMatchObject({ ok: true, on: false, seq: 2, role: "background" });
  });

  it("is refused for an older seq by a computer that already took a newer one", async () => {
    const { device, verify } = await phone();
    const signed = await device.remoteGrant().sign(true, 3);
    if (!signed.ok) {
      throw new Error(signed.reason);
    }
    expect(verify(signed.signed, 3)).toMatchObject({ ok: false, code: "stale_item" });
  });
});
