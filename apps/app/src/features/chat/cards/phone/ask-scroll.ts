/**
 * A tap on a call's card while it asks you: the chat scrolls to the ask block at its foot and marks it for a moment (./CallAskBlock.tsx,
 * features/call/ask-fold.ts), as a tap on a reply's quote goes to the message it answers. With no block in the chat yet (its choice card
 * still on its way), `otherwise` runs: the call's screen, which has its own ask.
 */
import { askRowId } from "@/features/call/ask-fold";
import { useCall } from "@/features/call/store";
import { useSideChats } from "@/features/sidechats/store";

import { useOpenMessage } from "../../open-message-store";
import { useChat } from "../../store";

export function scrollToAsk(callId: string, otherwise: () => void): void {
  const rows = useChat.getState().items;
  const id = askRowId(rows as never, useCall.getState().calls, callId);
  const row = id === null ? undefined : rows.find((each) => each.id === id);
  if (row === undefined || row.kind !== "assistant") {
    otherwise();
    return;
  }
  const thread = useSideChats.getState().current ?? undefined;
  useOpenMessage.getState().open({ seq: row.seq ?? 0, row: row.id, ...(thread === undefined ? null : { thread }) });
}
