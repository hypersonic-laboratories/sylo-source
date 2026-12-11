// What the phone's key module does for the crypto core (modules/sylo-keys), and the desktop app's keys in its window (core/desktop/native-door.ts):
// P-256 keys made and kept by the platform, by alias, in the Secure Enclave, StrongBox, the TEE or a TPM, or where a computer has no secure
// hardware for them, in software kept by the person's account; and small blobs kept on this device only. Nothing here holds a private key:
// JavaScript passes aliases, messages and public points, and gets back public keys, DER signatures and x-coordinates (crypto objects spec,
// rules 15, 31 and 244).

/** What a key is for: a device key of its role, the vault key the device's sealed storage opens with, or a simulator's presence key. */
export type KeyPurpose = "background" | "biometric" | "passcode" | "vault" | "presence-fallback";

/**
 * Where the platform made a key: its Secure Enclave, StrongBox or TEE, a computer's TPM, or in software (a simulator, an emulator in a staging
 * build, or a computer with no secure hardware for it: Linux, a PC without a TPM, a Mac without a Secure Enclave).
 */
export type KeyLevel = "secure-enclave" | "strongbox" | "tee" | "tpm" | "software";

/** Whether the phone can check the person with biometrics now: yes, not set up, or not at all. */
export type Biometrics = "available" | "not-enrolled" | "unavailable";

/**
 * How a presence key's signature went: its DER signature, or why there is none: the person cancelled the check, no check the key needs is
 * set up, the key stopped opening (the biometrics changed), or anything else.
 */
export type CheckedSignature =
  | { readonly ok: true; readonly signature: Uint8Array }
  | { readonly ok: false; readonly reason: "cancelled" | "unavailable" | "invalidated" | "failed" };

/**
 * One check of the person shared by an approval's two presence signatures: the first signature under it asks, the second goes through on
 * the check it passed. The platform ends the hold after its second signature, at the first that fails or is dismissed, at `end()`, and a
 * few seconds after its check passed, whichever comes first; a signature after that asks again.
 */
/** What a hold is made for when for one thing only: one Locked answer's check, which is the only hold the Locked copy opens under. */
export type HoldPurpose = "locked-answer";
export const LOCKED_ANSWER: HoldPurpose = "locked-answer";

export type HeldLockOpen = { readonly ok: true; readonly bytes: Uint8Array } | { readonly ok: false; readonly reason: "cancelled" | "none" | "failed" };

export interface PresenceHold {
  /** A presence key's DER signature of `message` under this hold: after the check the first time, on the same check the second. */
  sign(alias: string, message: Uint8Array): Promise<CheckedSignature>;
  /**
   * The Locked folder's copy of its secret under this hold (one of its two signatures is the copy's check), so the statement signed next is signed on the same check; absent where the
   * copy's check is not one a hold can share. `alias` is the presence key whose check guards the copy where the platform names one.
   */
  openLock?(alias: string | undefined, prompt: string): Promise<HeldLockOpen>;
  end(): void;
}

export interface PlatformKeys {
  /** Makes a key under `alias`, replacing any there: its public half (65 bytes, uncompressed) and where it lives. */
  generate(alias: string, purpose: KeyPurpose): Promise<{ readonly publicKey: Uint8Array; readonly level: KeyLevel }>;
  /** The public half of the key under `alias`, or undefined when there is none. */
  publicKey(alias: string): Uint8Array | undefined;
  /** A background key's DER signature of `message`, hashed once with SHA-256, with no prompt. Throws where the key can't sign. */
  signNow(alias: string, message: Uint8Array): Uint8Array;
  /**
   * `signNow` off the JavaScript thread, for the background key alone: StrongBox holds the caller for ~300 ms. Absent in a binary built before
   * it, where the background key signs with `signNow`.
   */
  signBackground?(alias: string, message: Uint8Array): Promise<Uint8Array>;
  /** A presence key's DER signature of `message`, after the check the key needs, which shows `prompt`. */
  sign(alias: string, message: Uint8Array, prompt: string): Promise<CheckedSignature>;
  /**
   * A hold of one check, which shows `prompt`, for an approval's two presence signatures; undefined where each signature asks on its own:
   * Android, whose presence keys open for one operation per check, and a binary built before holds.
   */
  hold?(prompt: string, purpose?: HoldPurpose): PresenceHold | undefined;
  /**
   * ECDH with the vault key under `alias`: the x-coordinate of its product with `point`. Asynchronous: StrongBox takes ~400 ms for it on some phones,
   * and the JavaScript thread must keep drawing meanwhile.
   */
  agree(alias: string, point: Uint8Array): Promise<Uint8Array>;
  remove(alias: string): void;
  /** Keeps `bytes` under `name` on this device only: never in a cloud backup or another phone's restore. */
  store(name: string, bytes: Uint8Array): void;
  load(name: string): Uint8Array | undefined;
  erase(name: string): void;
  biometrics(): Biometrics;
  /** Whether the key under `alias` makes the person pass a check before it signs; undefined in a binary built before the module said. */
  asksPerson?(alias: string): boolean;
  /**
   * Whether the presence key under `alias` is kept in secure hardware and signs only after the system's own user-verification dialog that the
   * app shows (a Windows PC's TPM key behind Windows Hello): the presence class `passkey` (crypto objects rule 250). Absent where there is no such
   * thing, as on a phone, whose presence is its keys' own (`biometric`) or its device passcode; the class is then never `passkey`.
   */
  userVerified?(alias: string): boolean;
  /** Whether this build takes software keys where the phone has no secure hardware: a simulator's, or an emulator's in a staging build. */
  softwareFallback(): boolean;
  /**
   * Whether keys or blobs from before this store are still kept in files beneath it: the desktop app on a Mac that gained the system's key
   * store while its device's keys were files. Those keep resolving, and a device made under them moves to keys this store makes. Absent where
   * a platform has no such thing.
   */
  legacy?(): boolean;
  /**
   * Whether a device made with this platform's software keys says so in its bundle entry (crypto objects spec, rule 244): the desktop's, whose
   * software keys are a real person's (`soft`), or a development build's when `softwareFallback` (`dev`). A phone's simulator says nothing.
   */
  readonly marksSoftware?: boolean;
}
