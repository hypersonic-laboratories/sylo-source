import { t } from "@lingui/core/macro";
/**
 * What the status "Needs you" points at, found from the rows themselves and never from a flag (pure; ./needs.ts draws and goes). The oldest thing
 * in the chat on screen that waits on the person: its first open ask (./open-asks.ts), else a browser whose wheel they hold.
 *
 *   oldestNeed(items)                      // { kind: "ask", turn, seq, ask } | { kind: "wheel", turn } | null
 *   needSource(need)                       // "Take control on justworks.com"
 *   needsLine("Needs you", "Email to Priya")   // "Needs you: Email to Priya"
 */
import { holderOfHold } from "@/core/browser/holder";
import { type OpenAsk, openAsks } from "./open-asks";
import type { MessageTarget } from "./open-message-store";
import type { ChatItem } from "./store";

export type Need =
  | { readonly kind: "ask"; readonly turn: string; readonly seq: number | undefined; readonly ask: OpenAsk }
  /** The person holds a browser's wheel: nothing to answer, but the live view is what they are in the middle of. */
  | { readonly kind: "wheel"; readonly turn: string };

/** What the wheel in your hands says it is. */
export const WHEEL_SOURCE = (): string => t`You have control`;

/**
 * The oldest open ask in `items` (the oldest row, its first ask); with none, the oldest browser whose wheel the person holds; with none, null.
 * `asking` false (the chat's own count of open asks is 0, store `asks`) skips looking for asks: a draw of a streaming reply reads this for every
 * row, and most of the time nothing waits.
 */
export function oldestNeed(items: readonly ChatItem[], asking = true): Need | null {
  let wheel: Need | null = null;
  for (const item of items) {
    if (item.kind !== "assistant") continue;
    const [ask] = asking ? openAsks(item) : [];
    if (ask !== undefined) return { kind: "ask", turn: item.id, seq: item.seq, ask };
    // the wheel is this screen's to go to; a task another screen holds is that screen's need (core/browser/holder.ts is the one place that says whose)
    if (wheel === null && item.browser?.control && !item.browser.closedAt && holderOfHold(item.browser.control) !== "other")
      wheel = { kind: "wheel", turn: item.id };
  }
  return wheel;
}

/** The need in a few words: "Take control on justworks.com", "justworks.com sign-in", "Email to Priya". */
export function needSource(need: Need | null): string | null {
  if (need === null) return null;
  return need.kind === "ask" ? need.ask.source : WHEEL_SOURCE();
}

/** "Needs you: {source}", or the status as it is when there is no source. */
export function needsLine(status: string, source: string | null): string {
  return source === null ? status : `${status}: ${source}`;
}

// A take-control card of a run is `handover-<run>-<n>`, the n digits alone, so a run named for the start of another's is not mistaken for it.
function isHandoverOf(askId: string, runId: string): boolean {
  const prefix = `handover-${runId}-`;
  return askId.startsWith(prefix) && /^\d+$/u.test(askId.slice(prefix.length));
}

/**
 * Where a tap on an ask's notification goes in the chat on screen: the open ask named by `card.id` (a take-control push names its run, whose asks are `handover-<run>-<n>`; with no id, the oldest), as the target
 * `goToNeed` opens for it (its row, and the card to mark). A card that docks above the composer needs no mark, so it is no target; nor is one that is
 * gone, once the chat has caught up with its history (`caughtUp`): the chat just stays open. Until then, `"wait"`.
 *
 * A sign-in's card is one for the task, kept in place while newer requests of the task replace it (core/vault/signin-core.ts), and its notification names the
 * request it was sent for. When no open ask has that id (the card was drawn under a newer request, as a chat that opened after the replacement draws it), the
 * chat's open sign-in is the card the notification was about: the first open ask that is one, as with no id at all.
 */
export function cardTarget(items: readonly ChatItem[], goal: MessageTarget, caughtUp: boolean): MessageTarget | "wait" | null {
  const wanted = goal.card?.id;
  const land = (item: ChatItem, ask: OpenAsk): MessageTarget | null =>
    ask.dock === true ? null : { seq: item.seq ?? 0, row: item.id, mark: ask.id, ...(goal.thread === undefined ? null : { thread: goal.thread }) };
  for (const item of items) {
    if (item.kind !== "assistant") continue;
    const ask = openAsks(item).find((each) => wanted === undefined || each.id === wanted || each.latest === wanted || isHandoverOf(each.id, wanted));
    if (ask === undefined) continue;
    return land(item, ask);
  }
  if (wanted !== undefined) {
    for (const item of items) {
      if (item.kind !== "assistant") continue;
      const ask = openAsks(item).find((each) => each.signin === true);
      if (ask !== undefined) return land(item, ask);
    }
  }
  return caughtUp ? null : "wait";
}
