// The rows of the chat that hold a Vault hand-over, made anew when its step may have changed (the level moved, a payment began to wait, or the 90 quiet
// seconds ran out: ./vault-step.ts). A row's count of asks is kept with the row object (../../asks.ts), so a row whose answer changed without its items
// changing has to be a new object to be counted again.
import type { ChatItem } from "../../store";

/** Whether the row holds a Vault hand-over still waiting on the person. */
export function holdsVaultHandoff(item: ChatItem): boolean {
  return item.kind === "assistant" && (item.requests ?? []).some((each) => !each.answer && each.request.kind === "handoff" && each.request.vault === true);
}

/** `items` with each such row made anew, or `undefined` when none holds one (nothing to change). */
export function remakeVaultRows(items: readonly ChatItem[]): ChatItem[] | undefined {
  if (!items.some(holdsVaultHandoff)) return undefined;
  return items.map((item) => (holdsVaultHandoff(item) ? { ...item } : item));
}
