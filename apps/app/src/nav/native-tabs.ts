/**
 * Whether this device draws UIKit's own tab bar (NativeTabs, the system Liquid Glass: nav/NativeShell.ios.tsx) rather than SyloNav.
 *
 * Owner decision (and before it #539 after #507): an iPhone on iOS 26+ draws the system tab bar. It was replaced by a JS bar twice (#507,
 * #1966); nav/ios-native-tabs.guard.test.ts holds it. An iPad, iOS below 26 (no Liquid Glass), Android and the web keep SyloNav, and so does a build
 * with one tab (no bar at all).
 */
import { isLiquidGlassAvailable } from "expo-glass-effect";
import { Platform } from "react-native";

import { HAS_TAB_BAR } from "./tabs";

export const NATIVE_TABS = Platform.OS === "ios" && !Platform.isPad && HAS_TAB_BAR && isLiquidGlassAvailable();
