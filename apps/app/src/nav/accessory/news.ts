/**
 * The words the accessory's News says when a turn ends while you are on another tab: the approval's receipt when it settled one, how many
 * cards it brought to compare, or plainly that a reply is waiting in Chat. Pure, so the store (./store.ts) and its test read the same words.
 */
import { plural, t } from "@lingui/core/macro";
import type { AssistantItem } from "@/features/chat/store";

export function newsLine(turn: Pick<AssistantItem, "decision" | "approval" | "cards">): string {
  if (turn.decision && turn.approval?.receipt) return turn.decision.outcome === "approved" ? turn.approval.receipt.approved : turn.approval.receipt.declined;
  if (turn.cards?.length) return plural(turn.cards.length, { one: "Done: # option to compare", other: "Done: # options to compare" });
  return t`Done: a new reply in Chat`;
}
