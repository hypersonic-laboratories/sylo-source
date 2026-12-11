import { useEffect } from "react";

import { FILL_STATUS_KEY, type FillChat, fillStatusOf } from "./fill-status";

/**
 * Puts `window.__syloFillStatus.state()` on the page while a browser's companion chat exists: the level the server acts at as this connection last heard it (./fill-status.ts), read when asked. Only a companion's page has it (the runner's companion is the one asker), so no
 * other device's page, and no signed-in person's own tab, can answer for it. It goes with the chat, and cannot be written over from the page.
 */
export function useFillStatus(chat: FillChat | undefined): void {
  useEffect(() => {
    if (chat === undefined || chat.getSnapshot().isCompanion !== true) return;
    Object.defineProperty(window, FILL_STATUS_KEY, { value: Object.freeze({ state: () => fillStatusOf(chat) }), writable: false, configurable: true });
    return () => {
      Reflect.deleteProperty(window, FILL_STATUS_KEY);
    };
  }, [chat]);
}
