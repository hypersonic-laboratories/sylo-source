// The presence class `passkey` on a full device (crypto objects spec, rules 31 and 250): a passcode key the computer says is kept in secure hardware
// behind the system's own user verification (a Windows PC's TPM key behind Windows Hello) is checked as `passkey`, which seals a saved login's fill
// and nothing else. Its role stays `passcode`; a card's approval needs the biometric key, which this device does not have.

import { SyloCrypto } from "@sylo/crypto";
import { loadModule } from "@sylo/crypto/node";
import { describe, expect, it } from "vitest";
import { memoryStore } from "../platform/device-store.ts";
import { AppDevice } from "./app-device.ts";
import { type FakeKeysOptions, fakeKeys } from "./test-keys.ts";

const NOW = Date.UTC(2026, 10, 8, 12, 0, 0);
const cachedModule = await loadModule();
const crypto = async () => SyloCrypto.instantiate(cachedModule, { environment: "staging" });

/** A Windows PC's shape: no biometric key, a passcode key that asks a person, and whatever `options` say of user verification. */
const WINDOWS: FakeKeysOptions = { biometrics: "unavailable", asksPerson: true };

/** A device over fake platform keys, with every alias a signature asked, in order. */
async function pc(options: FakeKeysOptions) {
  const keys = fakeKeys(options);
  const signed: string[] = [];
  const sign = keys.sign;
  keys.sign = async (alias, message, prompt) => {
    signed.push(alias.slice(alias.lastIndexOf(".") + 1));
    return sign(alias, message, prompt);
  };
  const device = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto, keys });
  return { device, keys, signed };
}

describe("the presence class passkey", () => {
  it("passcode_key_user_verified_is_passkey", async () => {
    const { device } = await pc({ ...WINDOWS, userVerified: true });
    expect(device.presenceClass()).toBe("passkey");
    expect(device.vaultKeys().presence()).toBe("passkey");
  });

  it("passcode_key_not_user_verified_is_passcode, with the answer false or absent as on a phone", async () => {
    expect((await pc({ ...WINDOWS, userVerified: false })).device.presenceClass()).toBe("passcode");
    expect((await pc(WINDOWS)).device.presenceClass()).toBe("passcode");
    expect((await pc({ biometrics: "not-enrolled" })).device.presenceClass()).toBe("passcode");
  });

  it("biometric_wins_over_user_verified", async () => {
    const { device } = await pc({ biometrics: "available", asksPerson: true, userVerified: true });
    expect(device.presenceClass()).toBe("biometric");
  });

  it("a dev device is none whatever the platform would say", async () => {
    const dev = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto });
    expect(dev.presenceClass()).toBe("none");
  });

  it("check_fill_on_passkey_signs_with_passcode_key, showing its prompt, and never asks the biometric one", async () => {
    const { device, keys, signed } = await pc({ ...WINDOWS, userVerified: true });
    expect(await device.checkFill("Sign in to example.com with your saved login")).toBe("passed");
    expect(signed).toEqual(["passcode"]);
    expect(keys.prompts).toEqual(["Sign in to example.com with your saved login"]);
    keys.options.checks = ["cancelled"];
    expect(await device.vaultKeys().checkFill("Sign in to example.com with your saved login")).toBe("cancelled");
  });

  it("check_fill_on_biometric_asks_the_biometric_key", async () => {
    const { device, signed } = await pc({ biometrics: "available", asksPerson: true, userVerified: true });
    expect(await device.checkFill("Sign in")).toBe("passed");
    expect(signed).toEqual(["biometric"]);
  });

  it("check_fill_on_passcode_asks_nothing", async () => {
    for (const options of [WINDOWS, { ...WINDOWS, userVerified: false }, { biometrics: "not-enrolled" as const }]) {
      const { device, keys, signed } = await pc(options);
      expect(device.presenceClass()).toBe("passcode");
      expect(await device.checkFill("Sign in to example.com with your saved login")).toBe("unavailable");
      expect(signed).toEqual([]);
      expect(keys.prompts).toEqual([]);
    }
    const dev = await AppDevice.open(memoryStore(), "staging", { now: () => NOW, crypto });
    expect(await dev.checkFill("Sign in")).toBe("unavailable");
  });

  it("passkey_approve_card_signs: Windows Hello before the TPM key approves a card's payment as any approval", async () => {
    const { device, keys, signed } = await pc({ ...WINDOWS, userVerified: true });
    const approved = await device.cardKeys().approvePurchase({ id: new Uint8Array(32).fill(7), exp: NOW + 60_000, prompt: "Pay example.com" });
    expect(approved.ok).toBe(true);
    expect(signed).toEqual(["passcode"]);
    expect(keys.prompts).toEqual(["Pay example.com"]);
  });
});
