// The web build gets no notifications in this version: a browser's push subscription isn't an APNs or FCM token, and the backend sends to
// those alone. iOS and Android builds take push-module.native.ts instead: Metro picks it for an import of "./push-module" without an extension.
import type { PushModule } from "./notifications-core.ts";

export function pushModule(): PushModule | undefined {
  return undefined;
}

/** No notice keys on the web: nothing to wipe. */
export function wipeNoticeKeys(): void {}
