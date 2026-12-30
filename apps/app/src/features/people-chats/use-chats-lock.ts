/**
 * The lock of a browser's chats as a screen reads it (./browser-lock.ts). None on a phone, which has no key page and whose chats open with the device: the
 * web build's (./use-chats-lock.web.ts) reads the browser's key page.
 */
import type { Chats } from "@/core/chats/face";
import type { ChatsLock } from "./browser-lock";

export function useChatsLock(_chats: Pick<Chats, "isBrowser"> | undefined): ChatsLock | undefined {
  return undefined;
}
