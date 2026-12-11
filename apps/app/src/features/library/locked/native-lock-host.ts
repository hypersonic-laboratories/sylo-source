/**
 * What a phone or the desktop app brings to the Locked world (./real-world.ts `LockHost`): the device's core, account and platform check, assembled once a signed-in device is ready.
 * Registration is a no-op where the platform has no check that guards the copy of the lock's secret; the web has its own (./web-lock-device.ts, hosted on the key page).
 */
import type { SyloCrypto } from "@sylo/crypto";
import { decodeBase64url } from "@sylo/protocol/base64url";
import type { AppDevice } from "@/core/device/app-device";
import type { LockCustody } from "./lock-custody";
import type { LockVault } from "./lock-vault";
import { type ActivationKey, NativeLockDevice } from "./native-lock-device";
import type { LockHost } from "./real-world";

/** The part of the app's device the Locked world uses. */
export type LockAppDevice = Pick<AppDevice, "account" | "signLock" | "lockCrypto" | "presenceAlias" | "locksWithCheck" | "lockCheck">;

/** The activation key object a `welcome` carried, read to its id (statements name it) and public key (releases are sealed to it). */
export function activationOf(crypto: Pick<SyloCrypto, "decodeObject">, text: string | undefined): ActivationKey | undefined {
  const bytes = text === undefined ? undefined : decodeBase64url(text);
  if (bytes === undefined) return undefined;
  const decoded = crypto.decodeObject("activation-key", bytes);
  const pk = decoded.ok ? decoded.object.pk : undefined;
  return decoded.ok && pk instanceof Uint8Array ? { id: decoded.id, pk } : undefined;
}

/** A custody with no check behind it (a binary built before the module, a window with no presence key): the device opens Locked with the password alone, and sets nothing up. */
const NO_CHECK: LockCustody = {
  available: () => false,
  name: () => "your password",
  keep: async () => false,
  open: async () => ({ ok: false, reason: "none" }),
  forget: async () => undefined,
};

/** The host for `device` with this platform's custody; where the custody has no check (a simulator, no biometrics or passcode set, no module) the host still stands and Locked opens with the password. */
export function nativeLockHost(input: {
  readonly device: LockAppDevice;
  readonly platform: "phone" | "desktop";
  readonly custody: LockCustody | undefined;
  /** The live connection's activation key object, base64url. */
  readonly activationKey: () => string | undefined;
  readonly workerPk?: Uint8Array;
  /** The vault's lock item, where the device has the session to read and write it. */
  readonly vault?: LockVault;
}): LockHost {
  const crypto = input.device.lockCrypto();
  return {
    crypto,
    account: input.device.account(),
    platform: input.platform,
    workerPk: input.workerPk,
    ...(input.vault === undefined ? {} : { keepInVault: input.vault.keep, readFromVault: input.vault.read, forgetInVault: input.vault.forget }),
    device: new NativeLockDevice({
      custody: input.custody ?? NO_CHECK,
      sign: (ask, prompt) => input.device.signLock(ask, prompt),
      check: (prompt) => input.device.lockCheck(prompt),
      activation: () => activationOf(crypto, input.activationKey()),
    }),
  };
}
