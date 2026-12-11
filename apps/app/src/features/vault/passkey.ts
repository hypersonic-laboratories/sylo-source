/**
 * The check a change your Sylo asked for needs before it is written (client protocol, rules 821 and 822; AGENTS.md, rail 35): the device
 * confirms it is the person with a passkey. A tap is never enough.
 *
 *   const r = await confirmWithPasskey("Save your netflix.com login");   // 'ok' | 'failed' | 'cancelled' | 'unable'
 *
 * - Native: Face ID, Touch ID or the passcode, through the system sheet. A device with none set up is `unable` (unlike ./confirm, where
 *   the tap is the consent).
 * - The web: a WebAuthn assertion with user verification required, from this browser's platform authenticator (Touch ID, Windows Hello,
 *   the phone's screen lock), against a passkey this browser made for it the first time; the authenticator data must say the person was
 *   verified. A browser with no such authenticator is `unable`. The check is local, as the native one is: nothing of it goes to the server,
 *   whose only proof is this device's answer.
 * - The desktop app: the window's web view offers no WebAuthn, so the computer's own check through this device's key: the Vault's presence key
 *   signs behind Touch ID or the Mac's password, or Windows Hello (core/vault/vault-core.ts `confirm`). The key is this device's, in its
 *   hardware, so the check is bound to this computer as a phone's is. A device whose keys ask nobody is `unable`.
 * - `unable`: the caller answers the request `unable`, which leaves it open for the person's other devices.
 *
 * The money slide and Unlock keep ./confirm, whose web check is still a stub.
 */
import { t } from "@lingui/core/macro";
import * as LocalAuthentication from "expo-local-authentication";
import { Platform } from "react-native";

import { inDesktopApp, webPasskeyAvailable, webPasskeyCheck } from "@/core/platform/web-passkey";
import { type ConfirmLink, desktopCanConfirm, desktopConfirm } from "../../core/vault/desktop-confirm.ts";
import type { CheckResult } from "./confirm";
import { useVault } from "./store";

export type PasskeyResult = CheckResult | "unable";

/** The vault's check as the store links it, for the desktop window. */
const linked: ConfirmLink = {
  current: () => useVault.getState().deviceConfirm,
  subscribe: (listener) => useVault.subscribe(listener),
};

/** Whether this device can confirm it is the person with a passkey at all. */
export async function canConfirmWithPasskey(): Promise<boolean> {
  if (Platform.OS === "web" && inDesktopApp()) return desktopCanConfirm(linked);
  if (Platform.OS === "web") return webPasskeyAvailable();
  const level = await LocalAuthentication.getEnrolledLevelAsync().catch(() => LocalAuthentication.SecurityLevel.NONE);
  return level !== LocalAuthentication.SecurityLevel.NONE;
}

export async function confirmWithPasskey(reason: string): Promise<PasskeyResult> {
  if (Platform.OS === "web" && inDesktopApp()) return desktopConfirm(linked, reason);
  if (!(await canConfirmWithPasskey())) return "unable";
  if (Platform.OS === "web") return webPasskeyCheck();
  const res = await LocalAuthentication.authenticateAsync({ promptMessage: reason, cancelLabel: t`Not now` }).catch(() => ({
    success: false as const,
    error: "unknown",
  }));
  if (res.success) return "ok";
  return res.error === "user_cancel" || res.error === "system_cancel" || res.error === "app_cancel" ? "cancelled" : "failed";
}
