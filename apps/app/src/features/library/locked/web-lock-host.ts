/**
 * What a browser tab brings to the Locked world (./real-world.ts `LockHost`): the app's own wasm core, the account (from the web login), the key-release Worker's public lock key and a
 * `LockDevice` that is the key page's passkey when the page holds a joined web device, and no check at all otherwise (Locked then opens with the password alone). No keyed
 * work is here: the core seals and wraps, the key page signs, and the lock's secret is handed over for one open session of Locked only. A browser sets nothing up and keeps nothing in
 * the vault, so the host carries no `keepInVault`, `readFromVault` or `forgetInVault`; the key page adopts the vault's lock itself under the same assertion (`lockedOpen`).
 */
import type { SyloCrypto } from "@sylo/crypto";

import type { KeyFrameClient, KeyState } from "../../web-device/key-frame";
import type { HeldLock, LockDevice, Unsealed } from "./lock-device";
import { activationOf } from "./native-lock-host";
import type { LockHost } from "./real-world";
import { WebLockDevice } from "./web-lock-device";

/** The part of the key page's client the web host uses. */
export type WebLockKeys = Pick<KeyFrameClient, "lockedKeep" | "lockedOpen" | "lockedForget" | "lockedSign" | "onState"> & {
  readonly state: KeyState | undefined;
};

/** The key page holds a joined web device (locked or unlocked): its passkey is a check. Empty or joining: this browser is a companion with no device. */
export const joined = (state: KeyState | undefined): boolean => state === "locked" || state === "unlocked";

/** The web `LockDevice` over whichever the key page is now: its passkey, or nothing but the password. */
class BrowserLockDevice implements LockDevice {
  readonly #keys: WebLockKeys;
  readonly #inner: WebLockDevice;
  #named: { readonly lock: Uint8Array; readonly kid: Uint8Array } | undefined;

  constructor(keys: WebLockKeys, activation: WebLockHostInput["activationKey"], crypto: Pick<SyloCrypto, "decodeObject">) {
    this.#keys = keys;
    this.#inner = new WebLockDevice({ keys, lock: () => this.#named, activation: () => activationOf(crypto, activation()) });
  }

  hasCheck(): boolean {
    return joined(this.#keys.state);
  }

  checkName(): string {
    return this.hasCheck() ? "your passkey" : "your password";
  }

  async unseal(reason: string, named?: { readonly lock: Uint8Array; readonly kid: Uint8Array }): Promise<Unsealed> {
    if (!this.hasCheck()) return { result: "none" };
    const opened = await this.#inner.unseal(reason, named);
    if (opened.result === "passed") this.#named = { lock: opened.held.lock.slice(), kid: opened.held.kid.slice() };
    return opened;
  }

  // a browser sets Locked up from nowhere: nothing is kept behind its passkey here, and the world refuses set-up before it asks
  async keep(_held: HeldLock): Promise<boolean> {
    return false;
  }

  async forget(): Promise<void> {
    this.#named = undefined;
  }

  signOpen(input: Parameters<LockDevice["signOpen"]>[0]): ReturnType<LockDevice["signOpen"]> {
    return this.hasCheck() ? this.#inner.signOpen(input) : Promise.resolve({ ok: false, reason: "unavailable" });
  }

  signPut(input: Parameters<LockDevice["signPut"]>[0]): ReturnType<LockDevice["signPut"]> {
    return this.hasCheck() ? this.#inner.signPut(input) : Promise.resolve({ ok: false, reason: "unavailable" });
  }
}

/** A browser with no key page (no passkey, none offered): Locked lists and opens by the password alone, and every ceremony that needs the page says it is not here. */
export const passwordOnlyKeys: WebLockKeys = {
  state: undefined,
  onState: () => () => undefined,
  lockedKeep: async () => ({ ok: false, code: "not_registered" }),
  lockedOpen: async () => ({ ok: false, code: "not_registered" }),
  lockedForget: async () => ({ ok: false, code: "not_registered" }),
  lockedSign: async () => ({ ok: false, code: "not_registered" }),
};

export interface WebLockHostInput {
  readonly crypto: SyloCrypto;
  /** The account's id, 32 bytes, from the web login. */
  readonly account: Uint8Array;
  readonly keys: WebLockKeys;
  /** The key-release Worker's public lock key (pinned in the build); without it the password cannot open. */
  readonly workerPk: Uint8Array | undefined;
  /** The live connection's activation key object, base64url. */
  readonly activationKey: () => string | undefined;
}

export function webLockHost(input: WebLockHostInput): LockHost {
  return {
    crypto: input.crypto,
    account: input.account,
    platform: "web",
    workerPk: input.workerPk,
    device: new BrowserLockDevice(input.keys, input.activationKey, input.crypto),
    onKeyPageChange: (listener) => input.keys.onState(() => listener()),
    // the key page locking, being wiped or leaving takes Locked with it (spec 2.3.8, W6)
    onKeyPageLeavesUnlocked: (listener) =>
      input.keys.onState((state) => {
        if (state !== "unlocked") listener();
      }),
  };
}
