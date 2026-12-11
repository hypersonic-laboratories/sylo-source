/**
 * Where the app runs, as the Keys step's receipt names it (receipt.ts `KeysPlace`): the platform, the device as people say it, whether this
 * is the desktop app's window, and what iOS calls its biometric here.
 */
import { Platform } from "react-native";

import { deviceFamily } from "@/keys/mock";
import { DESKTOP } from "@/nav/desktop";
import { useBiometryName } from "@/ui/useBiometryName";

import type { KeysPlace } from "./receipt";

export function useKeysPlace(): KeysPlace {
  const biometry = useBiometryName();
  const os = Platform.OS === "ios" || Platform.OS === "android" ? Platform.OS : "web";
  return { os, family: deviceFamily(), desktop: DESKTOP, biometry: os === "ios" ? biometry : null };
}
