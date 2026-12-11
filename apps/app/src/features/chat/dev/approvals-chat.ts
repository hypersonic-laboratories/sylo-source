import type { ChatStore } from "@/core/chat/store";

import type { PretendAutonomyChat } from "../../autonomy/pretend";

/**
 * The pretend chat as the chat the Chat tab's badge and the sidebar read (approval/source.ts): the live chat is one store for its confirm cards
 * and its approvals, so a dev state's card must be in both for the badge to count it as it would a real one. It holds no approvals of its own.
 */
export function asApprovalsChat(chat: PretendAutonomyChat): ChatStore {
  const snapshot = {
    items: [],
    approvals: [],
    cards: [],
    settledCards: new Set<string>(),
    answeredCards: new Map(),
    threads: new Map(),
    threadChanges: new Map(),
    erasing: [],
    erased: [],
    approvalReceipts: [],
    routineCards: [],
    status: { kind: "connecting", attempt: 0 },
    isOpen: true,
    hasSynced: true,
  };
  // the confirm cards ride in the snapshot as the live chat's do (what waits where reads them there), the same array until one changes
  let held: readonly unknown[] = [];
  let shown = { ...snapshot, confirmCards: held };
  return {
    subscribe: chat.subscribe,
    getSnapshot: () => {
      const now = [...chat.confirmCards.values()];
      if (now.length !== held.length || now.some((card, at) => card !== held[at])) {
        held = now;
        shown = { ...snapshot, confirmCards: now };
      }
      return shown;
    },
    get confirmCards() {
      return chat.confirmCards;
    },
  } as unknown as ChatStore;
}
