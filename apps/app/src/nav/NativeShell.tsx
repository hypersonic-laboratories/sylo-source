/**
 * The system tab bar's shell is iOS's alone (./NativeShell.ios.tsx). Android and the web never draw it (nav/native-tabs.ts is false there), and this stub
 * keeps expo-router/unstable-native-tabs out of their bundles.
 */
import type { ReactNode } from "react";

export function NativeShell(_: { children?: ReactNode }): null {
  return null;
}
