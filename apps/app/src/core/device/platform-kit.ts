// The web and the desktop app have no credential store the Kit can go to: no "Save it for me" there. Phone builds take platform-kit.native.ts
// instead: Metro picks it for an import of "./platform-kit" without an extension.
import type { PlatformKitStore } from "../recovery/kit-store.ts";

export function platformKit(): PlatformKitStore | undefined {
  return undefined;
}
