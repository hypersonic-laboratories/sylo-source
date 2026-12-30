/**
 * A browser's chats while its key page is locked (the chats spec, rule 55.2): the key page forgets every secret at a lock, so nothing of them is open, and
 * the screens say so with the way to unlock it, the key page's own sheet (features/web-device). Nowhere else is a chat locked so: a phone's and the desktop
 * app's open with the device.
 */
import type { Chats } from "@/core/chats/face";

/** What a locked browser offers: its key page's unlock, and whether that is under way. */
export interface ChatsLock {
  readonly unlock: () => void;
  readonly isUnlocking: boolean;
}

/** Pure: the lock, where these chats are a browser's and its key page says it is locked; none anywhere else. */
export function lockOf(
  chats: Pick<Chats, "isBrowser"> | undefined,
  page: { readonly state: string | undefined; readonly panel: string | undefined; readonly unlock: () => void },
): ChatsLock | undefined {
  return chats?.isBrowser === true && page.state === "locked" ? { unlock: page.unlock, isUnlocking: page.panel === "unlock" } : undefined;
}
