// The web build gets no notifications in this version: a browser's push subscription isn't an APNs or FCM token, and the backend sends to
// those alone. iOS and Android builds take push-module.native.ts instead: Metro picks it for an import of "./push-module" without an extension.
import type { AlertKeysHost } from "./alert-keys.ts";
import type { PushModule } from "./notifications-core.ts";

export function pushModule(_chats = false): PushModule | undefined {
  return undefined;
}

/** No notice keys on the web: nothing to wipe. */
export function wipeNoticeKeys(): void {}

/** No alert keys on the web: no chat's alert reaches a browser. */
export function alertKeysHere(_chats: boolean): AlertKeysHost | undefined {
  return undefined;
}

/** No alert keys on the web: nothing to settle. */
export function settleAlertKeys(_chats: boolean): void {}
