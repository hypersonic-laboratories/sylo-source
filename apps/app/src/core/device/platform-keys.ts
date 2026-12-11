// The web build's platform keys: in the desktop app's window, this computer's (the Secure Enclave's on a Mac, the TPM's behind Windows Hello,
// or Linux's, kept in software behind the account's password; core/desktop/native-door.ts); in a browser tab none, and its device is the
// crypto core's dev device, kept in the page's storage. Phone builds take platform-keys.native.ts instead: Metro picks it for an import of
// "./platform-keys" without an extension.
import { desktopKeys } from "../desktop/native-door.ts";
import { windowNative } from "../desktop/native-window.ts";
import type { PlatformKeys } from "./key-store.ts";

export function platformKeys(): PlatformKeys | undefined {
  const native = windowNative();
  return native === undefined ? undefined : desktopKeys(native.door, native.invoke);
}
