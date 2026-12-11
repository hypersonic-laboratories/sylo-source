// What a browser says, once, when it would not promise to keep this login through a full disk: the session key sits in site data the browser may drop,
// and the person is told before it happens, not after (the login's end says `lost` plainly, core/companion/login-words.ts). Kept as a flag on this
// browser alone, so it is said once however often the login is read back.
import { t } from "@lingui/core/macro";
import type { DeviceStore } from "../platform/device-store.ts";

const NOTICE_KEY = "sylo.storage.notice";

export const storageNoticeLine = (): string => t`This browser may forget your login when the disk is full.`;

/** Whether the line is due, taken as it is read: true once on a browser that refused persistence, then never again there. */
export async function takeStorageNotice(store: DeviceStore): Promise<boolean> {
  const told = await store.get(NOTICE_KEY).catch(() => undefined);
  if (told !== undefined) {
    return false;
  }
  await store.set(NOTICE_KEY, "told").catch(() => undefined);
  return true;
}
