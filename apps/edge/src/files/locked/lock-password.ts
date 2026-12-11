// The Locked folder's password, the object's side (client protocol change `drive_locked`; crypto objects spec, rule 307; key release spec, rules 73 to 75). The object only relays: a
// request sealed to the key-release Worker's lock key and the Worker's answer sealed to a one-time key of the device's own, neither of which it can open, and a `lock-pw` statement a
// device's presence key signed, which only the Worker checks. It keeps the password's salt and wrap in the lock's public record and nothing else: no password, no hash, no answer.
import type { LockPwResultFrame } from "@sylo/protocol/client/drive-locked-pw";

/** Why the password can't be used now, in the frame's own words. */
export type PwCode = NonNullable<LockPwResultFrame["code"]>;

/** One try at the password, as the key-release Worker answered it. */
export type PwTry =
  | { readonly kind: "ok"; readonly answer: string }
  | { readonly kind: "wrong"; readonly left: number; readonly seconds?: number }
  | { readonly kind: "wait"; readonly seconds: number }
  | { readonly kind: "off" }
  | { readonly kind: "not_set" }
  | { readonly kind: "stale" }
  | { readonly kind: "refused"; readonly code: PwCode };

/** What the Worker said to a set, a change or a removal. */
export type PwSet = { readonly kind: "done"; readonly answer?: string } | { readonly kind: "refused"; readonly code: PwCode };

/** What the Worker keeps of the lock's password: whether it tests one, the number the next statement carries, and how long a wait still runs. */
export type PwState =
  | { readonly kind: "state"; readonly set: boolean; readonly seq: number; readonly generation?: number; readonly off: boolean; readonly seconds?: number }
  | { readonly kind: "refused"; readonly code: PwCode };

/** The lock as the Worker names it: its id and key id. */
export interface PwLock {
  readonly lock: Uint8Array;
  readonly kid: Uint8Array;
}

/** What the files desk needs of the key-release Worker for the password; where there is none (a computer at home) every call says `not_here`. */
export interface LockPasswordPort {
  attempt(input: PwLock & { readonly generation: number; readonly request: Uint8Array }): Promise<PwTry>;
  set(input: PwLock & { readonly generation: number; readonly statement: Uint8Array; readonly request?: Uint8Array }): Promise<PwSet>;
  state(input: PwLock): Promise<PwState>;
}
