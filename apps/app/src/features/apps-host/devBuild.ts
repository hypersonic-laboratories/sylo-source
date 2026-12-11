/**
 * Whether this is a development build: a development bundle (`__DEV__`), or the side-by-side Sylo Dev build, whose release bundle has no `__DEV__` (core/dev-build). The dev
 * probe's bundle (./bundle.ts, `mintDevBundle`) and the probe's screen read it at the moment they act, so a store or production build can neither make that bundle nor show that screen.
 *
 * `expo-application` is required where it is read, not imported: this file is reached from the Hub reader (through ./bundle.ts), which runs in Node tests that have no native modules.
 */
import type * as ApplicationModule from "expo-application";

import { DEV_APPLICATION_ID } from "@/core/dev-build/native-build-gate";

export function isDevBuild(): boolean {
  if (typeof __DEV__ !== "undefined" && __DEV__) return true;
  if (typeof require !== "function") return false;
  try {
    return (require("expo-application") as typeof ApplicationModule).applicationId === DEV_APPLICATION_ID;
  } catch {
    return false;
  }
}
