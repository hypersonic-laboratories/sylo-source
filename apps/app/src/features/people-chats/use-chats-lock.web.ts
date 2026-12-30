/**
 * The lock of a browser's chats as a screen reads it (./browser-lock.ts), from the web app's one key page (features/web-device): none but for a browser's
 * chats, so the desktop window, whose chats open with the device, has none either.
 */
import type { Chats } from "@/core/chats/face";
import { useKeyPage } from "@/features/web-device/use-key-page";
import { type ChatsLock, lockOf } from "./browser-lock";

export function useChatsLock(chats: Pick<Chats, "isBrowser"> | undefined): ChatsLock | undefined {
  return lockOf(chats, useKeyPage());
}
