// That an account this phone was on has been deleted, kept from the purge until the person is told once: a deletion that takes time says
// when it's done. It holds nothing but that, so a phone shared after it says nothing of whose account it was.
import type { DeviceStore } from "../platform/device-store.ts";

const NOTICE_KEY = "sylo.deletion.notice";

/** Keeps that the account was deleted, for wherever the person lands next. */
export function noteDeleted(store: DeviceStore): Promise<void> {
  return store.set(NOTICE_KEY, "deleted").catch(() => undefined);
}

/** Whether a deletion waits to be told, forgotten as it's read: true once, then never again. */
export async function takeDeletedNotice(store: DeviceStore): Promise<boolean> {
  const kept = await store.get(NOTICE_KEY).catch(() => undefined);
  if (kept === undefined) {
    return false;
  }
  await store.delete(NOTICE_KEY).catch(() => undefined);
  return true;
}
