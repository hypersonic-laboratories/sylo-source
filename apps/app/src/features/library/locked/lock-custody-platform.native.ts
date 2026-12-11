// The phone's custody of the lock's secret (modules/sylo-keys): Metro takes this file on iOS and Android, lock-custody-platform.ts on the web and the desktop app.
import { Platform } from "react-native";
import { SyloKeys } from "../../../../modules/sylo-keys/index.ts";
import { type LockCustody, phoneLockCustody } from "./lock-custody";
import type { LockAppDevice } from "./native-lock-host";

export function platformLockCustody(device: Pick<LockAppDevice, "presenceAlias" | "locksWithCheck">): {
  readonly platform: "phone";
  readonly custody: LockCustody | undefined;
} {
  const name = Platform.OS === "ios" ? "Face ID or your passcode" : "your fingerprint or screen lock";
  return { platform: "phone", custody: phoneLockCustody(SyloKeys, name, () => device.locksWithCheck()) };
}
