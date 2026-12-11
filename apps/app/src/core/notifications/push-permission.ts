// The notification permission as the core reads it from expo-notifications. Android 13 and later report a phone that was never asked as
// `denied` (the module answers denied whenever the app's notifications are off, which they are until the person allows them), with
// `canAskAgain` still true: read as it is, the core never sees `undetermined` and never shows the system's prompt. A device that has not
// been asked is told apart from one that said no by whether this app asked before.
import type { PushPermission } from "./notifications-core.ts";

export type PushOs = "ios" | "android";

/** The module's own status and `canAskAgain`, and whether this app has already shown the system's prompt on this device. */
export function permissionRead(raw: { readonly status: string; readonly canAskAgain: boolean }, os: PushOs, askedBefore: boolean): PushPermission {
  if (raw.status === "granted") {
    return "granted";
  }
  if (raw.status === "denied") {
    return os === "android" && raw.canAskAgain && !askedBefore ? "undetermined" : "denied";
  }
  return "undetermined";
}
