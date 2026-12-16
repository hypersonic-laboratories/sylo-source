/**
 * What a device does for Locked that is its own platform's: keeps the lock's secret behind its check, and signs, after a fresh check, the presence statements that open or
 * fill Locked. The shared `LockedWorld` (./real-world) asks only this; each platform fills it. The web fills it here (./web-lock-device.ts); the phone's Secure Enclave /
 * Keystore key and the desktop's presence key are the next slice and fill the same interface. No keyed operation is here: the core does every seal, wrap and signature.
 */
import type { ProvenActivation } from "@sylo/crypto";
import type { LockWhy } from "@/core/device/app-device";
import type { CheckResult } from "./lock-session";

/** The lock's secret as a device holds it while Locked is open: wiped by its holder when Locked closes. */
export type HeldLock = { readonly lock: Uint8Array; readonly kid: Uint8Array; readonly ls: Uint8Array };

/**
 * A statement a presence key signed, or why there is none: `cancelled` (the person dismissed the check: nothing is shown), `failed` (the check was shown and not passed), `invalidated`,
 * `unavailable` (nothing to ask in), a `LockWhy` where the device can't sign for Locked, `closed` (no lock named), or the core's or the connection's code. Never folded into one another.
 */
/**
 * A statement signed, or why not. An opening signed on a proven connection gives back the activation it named (crypto objects spec, rule 369),
 * which its releases are sealed to in place of a key.
 */
export type LockSigned =
  | { readonly ok: true; readonly statement: Uint8Array; readonly proven?: ProvenActivation }
  | { readonly ok: false; readonly reason: string };

/** An opening's statement and the activation key its releases are sealed to, or why there is none. */
export type LockOpenSigned =
  | { readonly ok: true; readonly statement: Uint8Array; readonly activation: Uint8Array; readonly proven?: ProvenActivation }
  | { readonly ok: false; readonly reason: string };

/** The lock's public names, which a statement names: both are in `lock-info`, so signing a write needs no open Locked. */
export interface LockNames {
  readonly lock: Uint8Array;
  readonly kid: Uint8Array;
}

export type Unsealed = { readonly result: "passed"; readonly held: HeldLock } | { readonly result: Exclude<CheckResult, "passed"> };

/**
 * One answer to a request: its check, then its statement, on one platform prompt where the platform lets two operations share a check and on two where it does not. `end` is called
 * once the answer is made or given up; a check that was not used up ends there, so nothing outlives the answer.
 */
export interface LockAnswering {
  unseal: LockDevice["unseal"];
  signOpen: LockDevice["signOpen"];
  end(): void;
}

export interface LockDevice {
  /** Starts one answer to a request, sharing one platform check between `unseal` and `signOpen` where the platform can; absent where each always asks on its own (the web). */
  answering?(reason: string): LockAnswering;
  /** Whether this device has a platform check that opens Locked. */
  hasCheck(): boolean;
  /** The name of the check, for the buttons. */
  checkName(): string;
  /** Why this device has no check, where it can say (a phone, spec 2.3.9); undefined while it has one or says nothing. */
  checkWhy?(): LockWhy | undefined;
  /** After a fresh check (the platform prompt, user verification required), the lock's secret from behind it. A tap alone gives none. */
  unseal(reason: string, named?: { readonly lock: Uint8Array; readonly kid: Uint8Array }): Promise<Unsealed>;
  /** Keeps the secret behind the check, once, at set-up (and the vault item the other full devices read is sealed by the caller of the vault). */
  keep(held: HeldLock): Promise<boolean>;
  /** Forgets what `keep` kept (Locked deleted, or a new lock made). */
  forget(): Promise<void>;
  /** A `lock-open` statement for `items` and `work`, signed with this device's presence key after a fresh check, and the activation key the releases are sealed to. */
  signOpen(input: { items: readonly string[]; work: string; nbf: number; exp: number }): Promise<LockOpenSigned>;
  /** A `lock-put` statement naming `items` in the lock `lock`/`kid` (its public names, from `lock-info`), signed after a fresh check: Locked need not be open to write. */
  signPut(input: { lock: Uint8Array; kid: Uint8Array; items: readonly string[]; nbf: number; exp: number }): Promise<LockSigned>;
  /**
   * A `lock-pw` statement (spec 2.3.6.6) that sets, changes (`set`) or removes the password, signed with this device's presence key after a fresh check. Absent on a device that can't
   * (the web: no connection proves a web device to the key-release Worker).
   */
  signPassword?(input: { op: "set" | "remove"; seq: number; generation: number; request?: Uint8Array; nbf: number; exp: number }): Promise<LockSigned>;
}
