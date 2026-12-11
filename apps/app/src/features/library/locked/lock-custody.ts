/**
 * Where a platform keeps the lock's secret behind its own check (spec 2.3.3.2), as the native side offers it: one copy, sealed so that every `open` is a fresh check of the person and
 * a tap alone gives nothing. The phone's Secure Enclave key (`.userPresence`) and Keystore key (auth for every use through `BiometricPrompt`'s `CryptoObject`) live in
 * `modules/sylo-keys`; the desktop's copy sits in the system's keystore behind its presence key's check (`apps/desktop`). This file only adapts each to one shape and never holds the secret
 * past a call: what `open` returns is the caller's to wipe.
 */
import type { DeviceInvoke } from "@/core/desktop/native-door";
import type { LockSigner, LockWhy } from "@/core/device/app-device";
import type { PresenceCheck } from "@/core/device/keyholder";

export type CustodyOpen = { readonly ok: true; readonly bytes: Uint8Array } | { readonly ok: false; readonly reason: "cancelled" | "none" | "failed" };

export interface LockCustody {
  /** Whether this device can ask a person for a check that guards the copy (false: a simulator, no biometrics or passcode, a key that asks nobody). */
  available(): boolean;
  /** Why `available()` is false, where the platform can say (the phone's, spec 2.3.9); absent where it keeps its own words. */
  why?(): LockWhy | undefined;
  /** The check's name for the buttons. */
  name(): string;
  /** Seals `bytes` behind the check and asks it once, which is set-up's fresh check; false when the person cancelled or the copy did not open back. */
  keep(bytes: Uint8Array, prompt: string): Promise<boolean>;
  /** After a fresh check, the copy; under `check` (a hold of one check the person's next signature shares) where the platform can carry it, else on a check of its own. */
  open(prompt: string, check?: PresenceCheck): Promise<CustodyOpen>;
  /** Removes the copy and its key. */
  forget(): Promise<void>;
}

/**
 * The custody a host is given on this device. A phone keeps the copy in one native place that takes no name of ours, so two environments' builds
 * with one app id would share it: while another environment's state is on the phone the build is given none, and so never keeps, replaces,
 * opens or forgets the copy that may be the other's. Locked then opens with its password, as on a phone with no check.
 */
export function custodyBeside<T extends { readonly custody: LockCustody | undefined }>(where: T, sharesPhone: boolean): T {
  return sharesPhone ? { ...where, custody: undefined } : where;
}

/** What `modules/sylo-keys` gives of the lock's custody; absent in a binary built before it. */
export interface PhoneLockNative {
  lockAvailable?(): boolean;
  lockKeep?(secret: Uint8Array, prompt: string): Promise<void>;
  lockOpen?(prompt: string): Promise<Uint8Array>;
  lockForget?(): void;
}

function codeOf(error: unknown): string | undefined {
  const code = typeof error === "object" && error !== null ? Reflect.get(error, "code") : undefined;
  return typeof code === "string" ? code : undefined;
}

/** A native refusal as the world takes it: a dismissed sheet, no copy (or a key that stopped opening), or anything else. */
function reasonOf(code: string | undefined): "cancelled" | "none" | "failed" {
  switch (code) {
    case "ERR_CANCELLED":
      return "cancelled";
    case "ERR_NO_KEY":
    case "ERR_INVALIDATED":
    case "ERR_UNAVAILABLE":
      return "none";
    default:
      return "failed";
  }
}

/**
 * The phone's custody. `locks` is the device's own answer to "can I sign for Locked" (`AppDevice.locksWithCheck`), ANDed with the platform's `lockAvailable`: a phone whose keys can't
 * sign a Locked statement is offered no set-up and keeps no copy, so the offer and `AppDevice.signLock`'s refusal can never disagree (spec 2.3.9).
 */
export function phoneLockCustody(native: PhoneLockNative | null | undefined, name: string, locks: () => LockSigner): LockCustody | undefined {
  if (native?.lockKeep === undefined || native.lockOpen === undefined || native.lockForget === undefined || native.lockAvailable === undefined)
    return undefined;
  const { lockKeep, lockOpen, lockForget, lockAvailable } = native;
  return {
    available: () => lockAvailable.call(native) === true && locks().ok,
    why: () => {
      if (lockAvailable.call(native) !== true) return "no_lock";
      const signer = locks();
      return signer.ok ? undefined : signer.why;
    },
    name: () => name,
    keep: async (bytes, prompt) => {
      if (lockAvailable.call(native) !== true || !locks().ok) return false;
      try {
        await lockKeep.call(native, bytes, prompt);
        return true;
      } catch {
        return false;
      }
    },
    open: async (prompt, check) => {
      // under a held check the platform's own hold carries the copy's check (the statement signed next is the hold's second signature); a phone with none asks here as before
      if (check?.openLock !== undefined) return check.openLock(undefined, prompt);
      try {
        return { ok: true, bytes: await lockOpen.call(native, prompt) };
      } catch (error) {
        return { ok: false, reason: reasonOf(codeOf(error)) };
      }
    },
    forget: async () => {
      try {
        lockForget.call(native);
      } catch {
        // nothing was kept under it
      }
    },
  };
}

/** The desktop window's commands for the same (`lock_keep`, `lock_open`, `lock_forget`), under the presence key `alias()` whose check guards the copy. */
export function desktopLockCustody(
  invoke: DeviceInvoke,
  presence: { alias(): string | undefined; asksPerson(alias: string): boolean },
  name: string,
): LockCustody {
  const asked = async (command: "lock_keep" | "lock_open" | "lock_forget", args: Record<string, unknown>) => {
    try {
      const answer: unknown = await invoke(command, args);
      return typeof answer === "object" && answer !== null && !Array.isArray(answer) ? (answer as Record<string, unknown>) : undefined;
    } catch {
      return undefined;
    }
  };
  return {
    available: () => {
      const alias = presence.alias();
      return alias !== undefined && presence.asksPerson(alias);
    },
    name: () => name,
    keep: async (bytes, prompt) => {
      const alias = presence.alias();
      return alias !== undefined && (await asked("lock_keep", { alias, prompt, bytes: Array.from(bytes) }))?.ok === true;
    },
    open: async (prompt, check) => {
      const alias = presence.alias();
      if (alias === undefined) return { ok: false, reason: "none" };
      if (check?.openLock !== undefined) return check.openLock(alias, prompt);
      const answer = await asked("lock_open", { alias, prompt });
      if (answer?.ok === true && Array.isArray(answer.bytes) && answer.bytes.every((one) => Number.isInteger(one) && one >= 0 && one < 256)) {
        return { ok: true, bytes: Uint8Array.from(answer.bytes as number[]) };
      }
      return { ok: false, reason: reasonOf(typeof answer?.code === "string" ? answer.code : undefined) };
    },
    forget: async () => {
      await asked("lock_forget", {});
    },
  };
}
