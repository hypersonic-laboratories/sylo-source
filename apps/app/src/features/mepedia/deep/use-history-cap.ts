/**
 * Whether the connection takes a full history (capability `history_import`, settled by the welcome): "yes", "no" when the connection is open and did not
 * say it (an older Sylo: the import's button is off and says to update), and "unknown" while there is no open connection to ask, when the import waits for
 * the welcome instead. The sample-data build says "yes" unless a dev link says otherwise (`?cap=none`).
 */
import { useCallback, useSyncExternalStore } from "react";

import { liveChat } from "@/features/chat/live-chat";
import { pasteDev } from "@/features/chat/paste/paste-link";

export type HistoryCap = "yes" | "no" | "unknown";

const none = () => undefined;

export function useHistoryCap(): HistoryCap {
  const chat = liveChat()?.chat;
  const subscribe = useCallback((listener: () => void) => chat?.subscribe(listener) ?? none, [chat]);
  const read = (): HistoryCap => {
    if (chat === undefined) return __DEV__ && pasteDev.history !== undefined ? pasteDev.history : "unknown";
    if (!chat.getSnapshot().isOpen) return "unknown";
    return chat.takesHistoryImport ? "yes" : "no";
  };
  return useSyncExternalStore(subscribe, read, read);
}
