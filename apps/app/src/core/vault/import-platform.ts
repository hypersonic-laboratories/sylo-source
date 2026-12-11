// The web build's, which the desktop app runs too. In the desktop app's window the chooser is the app's own (core/desktop/import-picker.ts): the
// crypto core reads the file the person picks, so no password passes through this page. In a browser tab there is no vault and no chooser, and
// the pick reports `unavailable`, which the import ends as `unsupported` and the Vault screen words (features/vault/import-where.ts). iOS and Android take import-platform.native.ts, which Metro picks for "./import-platform".
import { desktopImportPlatform } from "../desktop/import-picker.ts";
import { windowNative } from "../desktop/native-window.ts";
import type { ImportPlatform } from "./import-file.ts";

export function phoneImportPlatform(): ImportPlatform {
  const native = windowNative();
  return native === undefined ? { pick: async () => ({ unavailable: true }), discard: async () => undefined } : desktopImportPlatform(native.invoke);
}
