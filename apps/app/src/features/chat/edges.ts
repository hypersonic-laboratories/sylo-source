import type { ChatItem } from "./store";

/** What a row's edge is: words (a bubble, a reply's text, its ledger) or a card (a chip, a call, an ask, a file, options, a receipt). */
export type Edge = "words" | "card";

/** The top and bottom edge of a row: a reply's first and last part (its ledger, call, chip, words, cards, receipts, stopped line or failure line, in the order it draws them). */
export function edgesOf(item: ChatItem): { top: Edge; bottom: Edge } {
  if (item.kind !== "assistant") return { top: "words", bottom: "words" };
  const call = !!item.phoneCall || !!item.started;
  const cards = !!(
    item.cards?.length ||
    item.approval ||
    item.artifacts?.length ||
    item.requests?.length ||
    item.noted?.length ||
    item.paged?.length ||
    item.detailed?.length ||
    item.todoed?.length ||
    item.kept?.say
  );
  const top: Edge = item.steps.length > 0 ? "words" : call || (!item.text && cards) ? "card" : "words";
  const bottom: Edge = item.phase === "failed" || (item.phase === "stopped" && !item.moved) ? "words" : cards || (call && !item.text) ? "card" : "words";
  return { top, bottom };
}
