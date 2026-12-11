/**
 * sylo-pasteboard: puts a secret on the clipboard so it ends there. features/vault/clipboard.ts reaches it, never directly.
 *
 * iOS: the system's own expiry (`expirationDate`) and `localOnly`, which keeps it off Universal Clipboard.
 * Android: a sensitive clip (no preview of it) that Sylo labels, and removes after the time unless the label can be read and is another's, so
 * something the person copied since is left alone while Sylo is in front (Android hides the label from an app behind, and then the clip goes
 * all the same); it works with the app in the background. The clip's content is never read back.
 *
 * null on the web, and in a binary built before this module existed (the copy then goes through expo-clipboard, cleared by a timer).
 */
import { type NativeModule, requireOptionalNativeModule } from "expo";

declare class SyloPasteboardModule extends NativeModule {
  /** Replaces the clipboard with `text`, removed by the system (iOS) or by Sylo (Android) `seconds` from now. Android gives the copy's token. */
  setSecret(text: string, seconds: number): Promise<string | undefined>;
  /** iOS only. */
  clear?(): Promise<void>;
  /** Android only: empties the clipboard unless the clip's label is readable and is not the copy `token` names. False when something else replaced it. */
  clearIfOurs?(token: string): Promise<boolean>;
  /** Android only: empties the clipboard when it holds a Sylo secret older than `seconds`, as after the app's process died before its timer. */
  clearStale?(seconds: number): Promise<boolean>;
}

export const SyloPasteboard = requireOptionalNativeModule<SyloPasteboardModule>("SyloPasteboard");
