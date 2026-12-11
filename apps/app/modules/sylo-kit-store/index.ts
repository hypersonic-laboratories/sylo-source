/**
 * sylo-kit-store (iOS and Android): the Emergency Kit's words kept in the platform's end-to-end-encrypted, synced credential store, one item per
 * account, so a lost or replaced phone can still recover. iOS: an iCloud Keychain item (a generic password, synchronizable, readable
 * only while the phone is unlocked; it survives deleting the app). Android: Google Block Store, backed up to the cloud where that is end-to-end encrypted (the phone
 * has a screen lock); with Google's backup on for the phone it survives an uninstall and restores onto a new phone set up from the backup.
 * `setSecure` keeps the screen out of screenshots and recents while words are showing (Android's FLAG_SECURE; iOS covers the app switcher in
 * JavaScript, and has no flag to stop a screenshot; `isCaptured` and `onCaptureChange` tell it when the screen is being recorded or mirrored).
 * src/core/device reaches it through platform-kit.native.ts, never directly.
 *
 * null on the web, and in a binary built before this module existed.
 */
import { type NativeModule, requireOptionalNativeModule } from "expo";

declare class SyloKitStoreModule extends NativeModule<{ onCaptureChange(change: { captured: boolean }): void }> {
  /** "synced" where the store backs up end to end, "local" where it keeps the item on this phone only, "none" where there is no store. */
  availability(): Promise<string>;
  /** Stores `words` under `account` (replacing any), answering "synced" or "local" as `availability` does. Rejects when it could not. */
  save(account: string, words: string): Promise<string>;
  /** The words stored under `account`, or null. */
  find(account: string): Promise<string | null>;
  /** Deletes the item under `account`; nothing to delete is not an error. */
  forget(account: string): Promise<void>;
  /** Keeps the window out of screenshots, screen recordings and the recents list (Android); no effect elsewhere. */
  setSecure(on: boolean): void;
  /** iOS: gives the file at `uri` complete file protection (readable only while the phone is unlocked). Absent on Android, whose cache is private to the app. */
  protectFile?(uri: string): Promise<void>;
  /** iOS: whether the screen is being recorded or mirrored now (UIScreen.isCaptured); `onCaptureChange` fires when that changes. Absent on Android. */
  isCaptured?(): Promise<boolean>;
}

export const SyloKitStore = requireOptionalNativeModule<SyloKitStoreModule>("SyloKitStore");
