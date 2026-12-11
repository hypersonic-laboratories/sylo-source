// The desktop app's custody of the lock's secret (its window's commands, apps/desktop); none in a browser tab, whose Locked is the key page's passkey (./web-lock-device.ts).
import { windowNative } from "@/core/desktop/native-window";
import { platformKeys } from "@/core/device/platform-keys";
import { desktopLockCustody, type LockCustody } from "./lock-custody";
import type { LockAppDevice } from "./native-lock-host";

function checkName(): string {
  const system = typeof navigator === "undefined" ? "" : `${navigator.platform} ${navigator.userAgent}`;
  if (/Mac/i.test(system)) return "Touch ID or your Mac's password";
  return /Win/i.test(system) ? "Windows Hello" : "your password";
}

export function platformLockCustody(
  device: Pick<LockAppDevice, "presenceAlias" | "locksWithCheck">,
): { readonly platform: "desktop"; readonly custody: LockCustody | undefined } | undefined {
  const native = windowNative();
  const keys = platformKeys();
  // a browser tab is the web device, whose Locked is the key page's (a later slice): no host
  if (native === undefined) return undefined;
  if (keys === undefined) return { platform: "desktop", custody: undefined };
  return {
    platform: "desktop",
    custody: desktopLockCustody(native.invoke, { alias: () => device.presenceAlias(), asksPerson: (alias) => keys.asksPerson?.(alias) === true }, checkName()),
  };
}
