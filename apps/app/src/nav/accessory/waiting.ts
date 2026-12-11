/**
 * What waits on the person in a chat they are not looking at, for the Chat tab's badge: every ask (an approval, a question, a routine card waiting for a
 * signature, a confirm card) in a chat other than the one on screen, as the one list of what waits where places them (core/chat/asks-by-chat.ts), and the
 * shown chat's own routine and confirm cards. Its questions are rows of its thread, counted from it (features/chat/store `waitingCount`), so they are left out here. Facts
 * only: nothing here answers anything.
 */

import { type AskFacts, asksOf, asksOutside, asksOwnedBy, type ReachFacts } from "../../core/chat/asks-by-chat";

/** The part of the chat's snapshot this reads. */
export type WaitingFacts = AskFacts & ReachFacts;

/** How many asks wait beyond the shown chat's own; `shown` is the side chat on screen, null the main chat. */
export function cardsWaiting(facts: WaitingFacts, shown: string | null): number {
  const asks = asksOf(facts, shown);
  // the shown chat's own approvals and questions are in front of the person (a question is a row of its thread, counted there); its routine and confirm cards count
  return asksOutside(asks, shown).length + asksOwnedBy(asks, shown).filter((ask) => ask.kind === "routine" || ask.kind === "confirm").length;
}
