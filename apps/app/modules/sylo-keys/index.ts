/**
 * sylo-keys (iOS and Android): the phone's keys for the crypto core, by alias. P-256 keys in the Secure Enclave, StrongBox or the TEE sign
 * and agree without their private halves ever leaving the platform; small blobs are kept on this device only. src/core/device reaches it
 * through platform-keys.native.ts, never directly.
 *
 * null on the web, and in a binary built before this module existed.
 */
import { type NativeModule, requireOptionalNativeModule } from "expo";

declare class SyloKeysModule extends NativeModule {
  generate(alias: string, purpose: string): Promise<{ publicKey: Uint8Array; level: string }>;
  publicKey(alias: string): Uint8Array | null;
  signNow(alias: string, message: Uint8Array): Uint8Array;
  /**
   * Not in a binary built before it: `signNow` on a native background thread, for the background key alone (StrongBox holds the caller for
   * ~300 ms, which must not be the JavaScript thread).
   */
  signBackground?(alias: string, message: Uint8Array): Promise<Uint8Array>;
  /** Rejects with `ERR_CANCELLED`, `ERR_UNAVAILABLE`, `ERR_INVALIDATED`, `ERR_NO_KEY` or another code. */
  sign(alias: string, message: Uint8Array, prompt: string): Promise<Uint8Array>;
  /**
   * iOS only, and not in a binary built before it: one check, which shows `prompt`, for at most two presence signatures, held in native
   * memory under the handle answered. `signHeld` signs under it (asking with `prompt` again once it ended), and `endPresence` ends it.
   */
  beginPresence?(prompt: string, purpose?: string): string;
  signHeld?(handle: string, alias: string, message: Uint8Array, prompt: string): Promise<Uint8Array>;
  endPresence?(handle: string): void;
  /** On a native background thread: StrongBox holds the caller for ~400 ms, which must not be the JavaScript thread. */
  agree(alias: string, point: Uint8Array): Promise<Uint8Array>;
  remove(alias: string): void;
  /** Whole or not at all: where it throws, or the app stops in it, what was under `name` is as it was. */
  store(name: string, bytes: Uint8Array): void;
  load(name: string): Uint8Array | null;
  erase(name: string): void;
  /**
   * The folder `name` that no backup of the phone holds, made when it isn't there, for what JavaScript keeps in files of its own. Not in a binary built before
   * it. Throws when the phone can't leave the folder out of its backups.
   */
  privateFolder?(name: string): string;
  biometrics(): string;
  softwareFallback(): boolean;
  /**
   * The Locked folder's custody (not in a binary built before it): whether this phone can ask the person for the check that guards the copy, sealing `secret` under a
   * hardware key that needs the check for every use (the check asked once, which is set-up's), the copy after a fresh check each time, and removing it.
   */
  lockAvailable?(): boolean;
  lockKeep?(secret: Uint8Array, prompt: string): Promise<void>;
  lockOpen?(prompt: string): Promise<Uint8Array>;
  lockForget?(): void;
  /**
   * iOS only, and not in a binary built before it: `lockOpen` under a held check (`beginPresence`), counted as one of its two signatures, so the presence signature made next under
   * the same handle goes through on the check this one passed. Asks again, as `lockOpen` does, once the hold has ended.
   */
  lockOpenHeld?(handle: string, prompt: string): Promise<Uint8Array>;
  /** Not in a binary built before it: whether the key under `alias` makes the person pass a check before it signs. */
  asksPerson?(alias: string): boolean;
  /**
   * iOS only, and only in a build with the notification extension (plugins/with-sylo-notice-extension.js): the keychain group the app shares
   * with the extension alone, or null where there is none. Nothing of the app's own group (the device record, the vault, its key) is ever put
   * in it: only the extension's Secure Enclave key and the notice keys sealed to it.
   */
  noticeGroup?(): string | null;
  /** The extension key's public half (65 bytes), made in the shared group on first use (`AfterFirstUnlockThisDeviceOnly`, no check); null with no group. */
  noticeKey?(): Promise<Uint8Array | null>;
  /** Keeps the sealed notice keys in the shared group (`AfterFirstUnlockThisDeviceOnly`), in place of what was there. */
  noticeKeep?(sealed: Uint8Array): Promise<void>;
  /** Removes the sealed notice keys and the extension's key from the shared group. */
  noticeWipe?(): void;
  /**
   * iOS only, and only in a build whose extension opens a chat's alert: the alert keys' own key in the shared group (65 bytes), made on first use as
   * the notice key is; null with no group. `alertKeep` keeps the sealed alert keys there in place of what was, and `alertWipe` removes both.
   */
  alertKey?(): Promise<Uint8Array | null>;
  alertKeep?(sealed: Uint8Array): Promise<void>;
  alertWipe?(): void;
}

export const SyloKeys = requireOptionalNativeModule<SyloKeysModule>("SyloKeys");
