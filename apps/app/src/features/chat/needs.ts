/**
 * Taking the person to what "Needs you" says waits (the pure side is ./need-find.ts). The capsule, the name pill under the avatar and the Chat
 * badge's count all read the same asks; a tap on the first two comes here.
 *
 *   useNeedSource()          // "Take control on justworks.com": the status's second half, or null when nothing waits
 *   useHasNeed()             // whether the chat on screen holds anything to go to: "Needs you" is drawn only then
 *   goToNeed({ from: tab })  // Chat comes forward, scrolls to the card and marks it; a wheel in your hands opens the live view
 */
import { router } from "expo-router";
import { useEffect } from "react";

import { appLog } from "@/core/diagnostics/app-log";
import { useSideChats } from "@/features/sidechats/store";
import type { AppId } from "@/nav/tabs";

import { asksOutsideNow } from "./approval/source";
import { openBrowser } from "./browser/session";
import { needSource, oldestNeed } from "./need-find";
import { useOpenMessage } from "./open-message-store";
import { useChat } from "./store";

export { needsLine } from "./need-find";

/** The source of the oldest need in the chat on screen, as one string, so a draw that changes nothing in it draws nothing again. */
export function useNeedSource(): string | null {
  return useChat((s) => needSource(oldestNeed(s.items, s.asks > 0)));
}

/** Whether the chat on screen holds a need at all. */
export function useHasNeed(): boolean {
  return useChat((s) => oldestNeed(s.items, s.asks > 0) !== null);
}

/** How long a presence that says "Needs you" over a chat with nothing to go to is waited on before it is logged. */
const AUDIT_MS = 1500;

/**
 * The presence says "Needs you" but the chat holds nothing to go to: the status is not drawn (the callers ask `useHasNeed`), and this says so in
 * the app's log once it has stayed so for a moment (the presence follows the rows a beat after they change, so a short disagreement is only a draw).
 */
export function useNeedAudit(says: boolean, has: boolean): void {
  const flagged = says && !has;
  useEffect(() => {
    if (!flagged) return;
    const timer = setTimeout(() => appLog.record("needs.unfound", { rows: useChat.getState().items.length, presence: true }), AUDIT_MS);
    return () => clearTimeout(timer);
  }, [flagged]);
}

/**
 * Takes the person to what waits on them. A card in a row: Chat comes forward (from `from`, the tab the press was made on, so Back returns
 * there), scrolls to the row and marks the card for a moment (./open-message-host.ts). An approval docks above the composer, so Chat alone
 * shows it. A wheel in your hands opens the live view. An ask waiting in another chat opens that chat. Nothing waiting: Chat, and a line in the app's log (a status with nothing behind it).
 */
export function goToNeed({ from = null }: { from?: AppId | null } = {}): void {
  const items = useChat.getState().items;
  const need = oldestNeed(items);
  if (need === null) {
    // nothing waits in the chat on screen, but something does in another: that chat comes up, where the card (or its dock) is
    const away = asksOutsideNow();
    if (away !== null) {
      useSideChats.getState().open(away.thread);
      router.navigate("/chat");
      return;
    }
    appLog.record("needs.unfound", { rows: items.length });
    router.navigate("/chat");
    return;
  }
  if (need.kind === "wheel") {
    openBrowser(need.turn, { control: true });
    return;
  }
  if (need.ask.dock !== true) {
    const thread = useSideChats.getState().current ?? undefined;
    useOpenMessage
      .getState()
      .open({ seq: need.seq ?? 0, row: need.turn, mark: need.ask.id, ...(thread === undefined ? null : { thread }) }, from === "chat" ? null : from);
  }
  router.navigate("/chat");
}
