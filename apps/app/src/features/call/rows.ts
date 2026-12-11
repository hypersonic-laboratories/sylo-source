/**
 * Each phone call as a row of the chat: one of your Sylo's rows, with no words of its own, carrying the call's card where the chat stood when
 * the call was proposed. The card reads the call from the call store and changes with it (cards/phone/LiveCallCard.tsx).
 */
import type { HeldCall } from "@sylo/protocol/client/call-held";

import type { AssistantItem } from "../chat/store";

const ROW_PREFIX = "phone-call:";

/** The rows of the calls proposed in `thread` (null: the main chat), oldest first. */
export function callRows(calls: Iterable<HeldCall>, thread: string | null): AssistantItem[] {
  return [...calls]
    .filter((held) => (held.call.thread ?? null) === thread)
    .sort((a, b) => a.call.opened - b.call.opened)
    .map(({ call }) => ({
      kind: "assistant",
      id: `${ROW_PREFIX}${call.callId}`,
      trigger: "message",
      startedAt: call.opened,
      firstEventAt: call.opened,
      steps: [],
      text: "",
      textAt: call.opened,
      textDone: true,
      phase: "done",
      completedAt: call.ended ?? null,
      workedMs: null,
      phoneCall: { callId: call.callId },
    }));
}
