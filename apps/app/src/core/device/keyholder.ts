// Who signs for this device: the crypto core's dev device, whose software keys it holds itself (the web build, tests), or a platform device,
// whose keys the phone holds in hardware. Either way the core makes and checks every object; with platform keys it builds what each key
// signs, the phone signs it, and the core finishes it from the phone's DER signature (crypto objects spec, rules 15 and 31).
import type { BundleChain, DevDevice, DeviceSigned, KeyRole, LogHead, PlatformDevice, ProvenActivation, Result, TapeMap } from "@sylo/crypto";
import { type HeldLockOpen, type HoldPurpose, LOCKED_ANSWER, type PlatformKeys, type PresenceHold } from "./key-store.ts";

/**
 * How a signature with a presence key went: the signed object, or why there is none: the person cancelled the check (nothing is signed),
 * no check is set up on this device (`unavailable`), the check was shown and not passed (`failed`), the key stopped opening (`invalidated`: the screen lock or biometrics
 * changed), or the crypto core refused the object, with its code. A key that failed is never reported as one that was not there.
 */
export type PresenceSigned =
  | { readonly ok: true; readonly signed: Uint8Array }
  | { readonly ok: false; readonly reason: "cancelled" | "unavailable" | "failed" | "invalidated" }
  | { readonly ok: false; readonly reason: "refused"; readonly code: string };

/** The activation an object names, as a proof of the connection proved it (crypto objects spec, rule 369); none names it by its bytes, as before. */
export interface Naming {
  readonly proven?: ProvenActivation;
}

/** A biometric or credential check whose sheet was shown and not passed (a wrong password, a lockout): not the same as having no such check. */
export interface CredentialFailed {
  readonly ok: false;
  readonly reason: "failed";
}

/**
 * One check of the person for an approval's presence signature (key-store.ts `PresenceHold`), which shows `prompt`; where the platform
 * holds none, each signature under it asks with that prompt. Ended once the approval's signature is made or it stopped short.
 */
export interface PresenceCheck {
  readonly prompt: string;
  /** What the check was made for, when for one thing only: `openLock` is carried only by a check made for `locked-answer`. */
  readonly purpose?: HoldPurpose;
  /** The Locked copy under this check's hold, when the platform's hold can carry it (`PresenceHold.openLock`); absent otherwise. */
  openLock?(alias: string | undefined, prompt: string): Promise<HeldLockOpen>;
  end(): void;
}

export interface Keyholder {
  readonly kind: "dev" | "platform";
  /** The tag a platform device's keys were made under (`sylo.<tag>.<purpose>`): what the Mac's own host opens the device by. None for a dev device. */
  readonly tag?: string;
  /** The core's object for what the account's ARK alone does: intent keys, deposits, records, the Unlock Log, heads, recovery. */
  readonly held: DevDevice | PlatformDevice;
  readonly id: Uint8Array;
  readonly identity: Uint8Array;
  /**
   * An object signed silently with the background key, or the core's code for why not. One that names an activation names `proven`'s where it is given,
   * which a marked device takes in place of an activation's bytes (crypto objects spec, rule 369).
   */
  background(type: DeviceSigned, members: TapeMap, options?: Naming): Result<{ readonly signed: Uint8Array }>;
  /**
   * `background` without holding the JavaScript thread: the core prepares and finishes it as ever, and where the phone can, its key signs off
   * that thread. Nothing synchronous runs on the platform's key once the binary has `signBackground`.
   */
  backgroundAsync(type: DeviceSigned, members: TapeMap, options?: Naming): Promise<Result<{ readonly signed: Uint8Array }>>;
  /**
   * An object signed with a presence key, after the check it needs, which shows `prompt`, or under a check an approval holds. One that names an activation (a
   * Locked opening) names `proven`'s where it is given, as `background` does.
   */
  presence(type: DeviceSigned, members: TapeMap, asked: string | PresenceCheck, options?: Naming): Promise<PresenceSigned>;
  /** A check for an approval's presence signature, made by this keyholder alone; with a `purpose` it is made for that one thing. */
  check(prompt: string, purpose?: HoldPurpose): PresenceCheck;
  /**
   * Whether this device's check by its passcode key is of the presence class `passkey` (crypto objects rule 250): the platform says its
   * presence key is kept in secure hardware and signs only after the system's own user-verification dialog, as a Windows PC's TPM key does
   * behind Windows Hello. Never true on a phone or a dev device. The class is device-local: the key's role stays `passcode` everywhere.
   */
  userVerified(): boolean;
  /** The presence key a signature asks with first now, or undefined for a dev device, whose software key asks nobody. */
  presenceRole(): KeyRole | undefined;
  /**
   * An object signed with the biometric presence key alone, after the check it needs, which shows `prompt`: never the passcode key, which
   * the device passcode also opens. `unavailable` where there is none, the phone's biometrics aren't set up, or the key stopped opening.
   */
  biometric(type: DeviceSigned, members: TapeMap, prompt: string): Promise<PresenceSigned | CredentialFailed>;
  /**
   * An object signed with the passcode presence key alone, after the phone's own check (a fingerprint or face enrolled since this device was
   * made, or the device credential), which shows `prompt`. For showing a secret on the person's own screen, and for the check of the class
   * `passkey` before a vault seal (a saved login), never for a purchase. `unavailable` where there is no such key, or it asks nobody (a
   * software fallback key).
   */
  credential(type: DeviceSigned, members: TapeMap, prompt: string): Promise<PresenceSigned | CredentialFailed>;
  /**
   * What the core prepared for the biometric key alone, signed by it (crypto objects spec, rule 357): a line statement, a rotate statement
   * or a rotation's handoff, whose bodies the core builds itself. Under `asked`, a check an act already holds, it goes through on that
   * check where the platform lets one check cover two signatures (iOS), and asks again where it doesn't (Android); a prompt alone asks.
   * Only the signature is given back: the core finishes the object.
   */
  biometricSignature(message: Uint8Array, asked: string | PresenceCheck): Promise<BiometricSignature>;
  /**
   * The Unlock Log entry for an intent this device signed, carrying `pin`, this device's log pin, signed silently with the background key
   * (backend API spec, rule 75). An entry whose pin can't be signed is made without one.
   */
  logEntry(input: LogEntryInput, pin: LogHead | undefined): Promise<Result<{ readonly envelope: Uint8Array }>>;
}

/** What an entry is made from: the chain and the clock are read when it is sealed, which is after the pin's signature. */
export interface LogEntryInput {
  readonly chain: () => BundleChain;
  readonly intent: Uint8Array;
  readonly at: number;
  readonly now: () => number;
}

/** The biometric key's DER signature of a message the core prepared, or why there is none. */
export type BiometricSignature =
  | { readonly ok: true; readonly signature: Uint8Array }
  | { readonly ok: false; readonly reason: "cancelled" | "unavailable" | "failed" | "invalidated" };

/** Why a credential check has no signature: dismissed and failed stay apart from the rest, which is the key not opening. */
function credentialReason(reason: "cancelled" | "unavailable" | "invalidated" | "failed"): "cancelled" | "failed" | "unavailable" {
  return reason === "cancelled" || reason === "failed" ? reason : "unavailable";
}

/** A dev device: its background and passcode keys are software keys in the core, and its passcode key asks nobody. */
export function devKeyholder(device: DevDevice): Keyholder {
  const info = device.info();
  return {
    kind: "dev",
    held: device,
    id: info.id,
    identity: info.identity,
    background: (type, members, options = {}) => device.sign(type, members, "background", options),
    backgroundAsync: async (type, members, options = {}) => device.sign(type, members, "background", options),
    presence: async (type, members, _asked, options = {}) => {
      const signed = device.sign(type, members, "passcode", options);
      return signed.ok ? { ok: true, signed: signed.signed } : { ok: false, reason: "refused", code: signed.code };
    },
    check: (prompt) => ({ prompt, end: () => undefined }),
    presenceRole: () => undefined,
    userVerified: () => false,
    biometric: async () => ({ ok: false, reason: "unavailable" }),
    credential: async () => ({ ok: false, reason: "unavailable" }),
    biometricSignature: async () => ({ ok: false, reason: "unavailable" }),
    logEntry: async ({ chain, intent, at, now }, pin) => device.logEntry({ chain: chain(), intent, at, now: now(), ...(pin === undefined ? {} : { pin }) }),
  };
}

/** The presence keys a signature tries, in order: the biometric key first, while the phone's biometrics are set up. */
const PRESENCE = ["biometric", "passcode"] as const satisfies readonly KeyRole[];

/** The alias of a platform device's key of `purpose`, under the tag its keys were made with. */
export function keyAlias(tag: string, purpose: string): string {
  return `sylo.${tag}.${purpose}`;
}

/**
 * A platform device: the phone signs each message the core prepares with the key of the role it needs. A presence signature tries the
 * biometric key while the phone's biometrics are set up, and the passcode key when they aren't or the biometric key stopped opening (the
 * biometrics changed); a cancelled check ends it, with nothing signed.
 */
export function platformKeyholder(device: PlatformDevice, keys: PlatformKeys, tag: string): Keyholder {
  const info = device.info();
  const roles = new Set(info.keys.map((key) => key.role));
  const signWith = (type: DeviceSigned, role: KeyRole, body: Uint8Array, signature: Uint8Array) => device.finish({ type, role, body, signature });
  /** The background key's signature: the binary's own async one where it has it; only a binary built before it signs on this thread. */
  const signSilently = async (message: Uint8Array): Promise<Uint8Array> => {
    const alias = keyAlias(tag, "background");
    return keys.signBackground === undefined ? keys.signNow(alias, message) : keys.signBackground(alias, message);
  };
  const order = () => PRESENCE.filter((role) => roles.has(role) && (role !== "biometric" || keys.biometrics() === "available"));
  // The platform's hold behind each check this keyholder made: a check from anywhere else holds nothing, and its signatures each ask.
  const holds = new WeakMap<PresenceCheck, PresenceHold>();
  // The checks whose first use has gone: a signature for an approval made under one, so the Locked copy never rides a check that something else spent.
  const spent = new WeakSet<PresenceCheck>();
  return {
    kind: "platform",
    tag,
    held: device,
    id: info.id,
    identity: info.identity,
    background: (type, members, options = {}) => {
      const prepared = device.prepare(type, members, "background", options);
      if (!prepared.ok) {
        return prepared;
      }
      let signature: Uint8Array;
      try {
        signature = keys.signNow(keyAlias(tag, "background"), prepared.message);
      } catch {
        return { ok: false, code: "key_unavailable" };
      }
      return signWith(type, "background", prepared.body, signature);
    },
    backgroundAsync: async (type, members, options = {}) => {
      const prepared = device.prepare(type, members, "background", options);
      if (!prepared.ok) {
        return prepared;
      }
      let signature: Uint8Array;
      try {
        signature = await signSilently(prepared.message);
      } catch {
        return { ok: false, code: "key_unavailable" };
      }
      return signWith(type, "background", prepared.body, signature);
    },
    presence: async (type, members, asked, options = {}) => {
      const hold = typeof asked === "string" ? undefined : holds.get(asked);
      if (typeof asked !== "string") {
        spent.add(asked);
      }
      const prompt = typeof asked === "string" ? asked : asked.prompt;
      const checkedSign = (alias: string, message: Uint8Array) => (hold === undefined ? keys.sign(alias, message, prompt) : hold.sign(alias, message));
      // One key's try: its outcome, or the reason it gave to try the next key (no check set up for this one, it failed, or it stopped opening).
      const attempt = async (role: KeyRole): Promise<PresenceSigned | { readonly next: "unavailable" | "failed" | "invalidated" }> => {
        const prepared = device.prepare(type, members, role, options);
        if (!prepared.ok) {
          return { ok: false, reason: "refused", code: prepared.code };
        }
        const checked = await checkedSign(keyAlias(tag, role), prepared.message);
        if (!checked.ok) {
          return checked.reason === "cancelled" ? { ok: false, reason: "cancelled" } : { next: checked.reason };
        }
        const finished = signWith(type, role, prepared.body, checked.signature);
        return finished.ok ? { ok: true, signed: finished.signed } : { ok: false, reason: "refused", code: finished.code };
      };
      // The last reason a key gave stays: a cancel ends it at once, and a key that did not open is never folded into "no check here".
      let last: "unavailable" | "failed" | "invalidated" = "unavailable";
      for (const role of order()) {
        const outcome = await attempt(role);
        if (!("next" in outcome)) {
          return outcome;
        }
        last = outcome.next;
      }
      return { ok: false, reason: last };
    },
    check: (prompt, purpose) => {
      const hold = keys.hold?.(prompt, purpose);
      const held = hold?.openLock?.bind(hold);
      // Refused, never asked again, for a check of another purpose or one used already: the copy's check is the hold's first, and only a Locked answer's.
      const openLock =
        held === undefined || purpose !== LOCKED_ANSWER
          ? undefined
          : async (alias: string | undefined, lockPrompt: string): Promise<HeldLockOpen> => {
              if (spent.has(check)) {
                return { ok: false, reason: "failed" };
              }
              spent.add(check);
              return held(alias, lockPrompt);
            };
      const check: PresenceCheck = {
        prompt,
        ...(purpose === undefined ? {} : { purpose }),
        ...(openLock === undefined ? {} : { openLock }),
        end: () => hold?.end(),
      };
      if (hold !== undefined) {
        holds.set(check, hold);
      }
      return check;
    },
    presenceRole: () => order()[0],
    userVerified: () => roles.has("passcode") && keys.userVerified?.(keyAlias(tag, "passcode")) === true,
    biometric: async (type, members, prompt): Promise<PresenceSigned | CredentialFailed> => {
      if (!roles.has("biometric") || keys.biometrics() !== "available") {
        return { ok: false, reason: "unavailable" };
      }
      const prepared = device.prepare(type, members, "biometric");
      if (!prepared.ok) {
        return { ok: false, reason: "refused", code: prepared.code };
      }
      const checked = await keys.sign(keyAlias(tag, "biometric"), prepared.message, prompt);
      if (!checked.ok) {
        return { ok: false, reason: credentialReason(checked.reason) };
      }
      const finished = signWith(type, "biometric", prepared.body, checked.signature);
      return finished.ok ? { ok: true, signed: finished.signed } : { ok: false, reason: "refused", code: finished.code };
    },
    biometricSignature: async (message, asked) => {
      if (!roles.has("biometric") || keys.biometrics() !== "available") {
        return { ok: false, reason: "unavailable" };
      }
      const hold = typeof asked === "string" ? undefined : holds.get(asked);
      const prompt = typeof asked === "string" ? asked : asked.prompt;
      const alias = keyAlias(tag, "biometric");
      try {
        return await (hold === undefined ? keys.sign(alias, message, prompt) : hold.sign(alias, message));
      } catch {
        return { ok: false, reason: "unavailable" };
      }
    },
    credential: async (type, members, prompt) => {
      const alias = keyAlias(tag, "passcode");
      if (!roles.has("passcode") || keys.asksPerson?.(alias) !== true) {
        return { ok: false, reason: "unavailable" };
      }
      const prepared = device.prepare(type, members, "passcode");
      if (!prepared.ok) {
        return { ok: false, reason: "refused", code: prepared.code };
      }
      const checked = await keys.sign(alias, prepared.message, prompt);
      if (!checked.ok) {
        return { ok: false, reason: credentialReason(checked.reason) };
      }
      const finished = signWith(type, "passcode", prepared.body, checked.signature);
      return finished.ok ? { ok: true, signed: finished.signed } : { ok: false, reason: "refused", code: finished.code };
    },
    logEntry: async ({ chain, intent, at, now }, pin) => {
      let signed: (LogHead & { readonly signature: Uint8Array }) | undefined;
      if (pin !== undefined) {
        try {
          signed = { ...pin, signature: await signSilently(chain().logPinMessage(pin)) };
        } catch {
          // The key wouldn't sign, or an update over the air runs on a binary whose core has no such call: the entry is logged all the same.
        }
      }
      return device.logEntry({ chain: chain(), intent, at, now: now(), ...(signed === undefined ? {} : { pin: signed }) });
    },
  };
}
