/**
 * The bar's side inset, so our own bottom chrome (Chat's composer, the approval dock, the call nav) shares its edges.
 *
 *   const inset = useBarInset();   // pt from the screen edge to the bar's capsule
 *
 * - iPhone on iOS 26+ (the system tab bar, nav/NativeShell.ios.tsx): measured live. The accessory's regular copy fills the UITabAccessory capsule,
 *   which UIKit gives the bar's own edges, so (window width − its width) / 2 is the bar's inset on this device (./systemBar.ts insetFromAccessory).
 *   Until the accessory has laid out (a cold launch straight into Chat, where it is hidden) the native shell seeds the value measured on the
 *   iPhone 17 Pro simulator (SYSTEM_BAR.measuredInset).
 * - Everywhere else the shell's bar is SyloNav, which floats `nav.side` in from the screen's edges, and nothing is ever reported.
 */
import { nav } from "@/design";

import { useShell } from "./accessory/store";
import { insetFromAccessory, SYSTEM_BAR } from "./systemBar";

export function useBarInset(): number {
  return useShell((s) => s.barInset) ?? nav.side;
}

/** The native shell, as it mounts: the measured stand-in until the accessory lays out (iOS 26+ iPhone only). */
export function seedSystemBarInset() {
  if (useShell.getState().barInset === null) useShell.setState({ barInset: SYSTEM_BAR.measuredInset });
}

/** Called by the accessory's regular copy with its laid-out width (iOS 26+ iPhone only). */
export function reportAccessoryWidth(width: number, windowWidth: number) {
  const inset = insetFromAccessory(width, windowWidth);
  if (inset !== null && useShell.getState().barInset !== inset) useShell.setState({ barInset: inset });
}
