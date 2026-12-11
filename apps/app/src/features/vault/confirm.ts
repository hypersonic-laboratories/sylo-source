/**
 * "Is it you?": the device's own check before a secret leaves the pod (Face ID, Touch ID or the
 * passcode), as the money slide and Unlock do (ui/SlideToApprove, presence/pod).
 *
 *   const r = await confirmItsYou('Show your torontohydro.com password')   // 'ok' | 'failed' | 'cancelled'
 *
 * - A device with no biometrics and no passcode has no check to give: the tap is the consent (the
 *   slide's own rule).
 * - The web: the passkey step-up is a stub for now (as the slide and Unlock on the web).
 * - Dev: `mock` skips the system sheet, which a headless script can't answer.
 */
import { t } from "@lingui/core/macro";
import * as LocalAuthentication from "expo-local-authentication";
import { Platform } from "react-native";

export type CheckResult = "ok" | "failed" | "cancelled";

export async function confirmItsYou(reason: string, mock?: boolean): Promise<CheckResult> {
  if (__DEV__ && mock !== undefined) {
    await new Promise((r) => setTimeout(r, 650));
    return mock ? "ok" : "failed";
  }
  if (Platform.OS === "web") return "ok";
  const level = await LocalAuthentication.getEnrolledLevelAsync().catch(() => LocalAuthentication.SecurityLevel.NONE);
  if (level === LocalAuthentication.SecurityLevel.NONE) return "ok";
  const res = await LocalAuthentication.authenticateAsync({ promptMessage: reason, cancelLabel: t`Not now` }).catch(() => ({
    success: false as const,
    error: "unknown",
  }));
  if (res.success) return "ok";
  return res.error === "user_cancel" || res.error === "system_cancel" || res.error === "app_cancel" ? "cancelled" : "failed";
}
