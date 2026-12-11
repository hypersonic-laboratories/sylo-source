import { t } from "@lingui/core/macro";
// A tap on the quote over a reply goes to the message it answers: Chat scrolls to it and marks it for a moment (./open-message.ts). A message this
// device doesn't hold, because it is older than the latest ones, is looked for in the conversation by the quote's words (client protocol, rules
// 509 to 517) and opened in place around it like any older message. (Chat is on screen, so the ask goes to it without a navigation.)
import { MOCK } from "@/api";
import { announce, haptic } from "@/design";
import { useSideChats } from "@/features/sidechats/store";

import { type MessageTarget, useOpenMessage } from "./open-message-store";
import { repliedRow, wordsToFind } from "./replied";
import { splitReply } from "./reply";
import { readSearch } from "./search/reader";
import { useChat } from "./store";

export const NOT_FOUND_SAID = (): string => t`That message isn’t here anymore.`;

/** The chat is on screen already (the quote is in it): Chat takes the ask where it stands, and no navigation is needed. */
function openHere(target: MessageTarget): void {
  useOpenMessage.getState().open(target);
}

/** Where in the chat the row is: its `seq`, or in the sample-data build its row, which has none. */
function targetFor(row: { id: string; seq?: number }, thread: string | undefined): MessageTarget | null {
  if (row.seq === undefined && !MOCK) return null;
  return { seq: row.seq ?? 0, ...(thread === undefined ? null : { thread }), ...(MOCK ? { row: row.id } : null) };
}

/** Opens the message the reply in the row `id` answers; a calm word when it can't be found. */
export async function jumpToReplied(id: string): Promise<void> {
  const rows = useChat.getState().items;
  const reply = rows.find((row) => row.id === id);
  if (reply === undefined) return;
  const thread = useSideChats.getState().current ?? undefined;
  const held = repliedRow(rows, id);
  if (held !== null) {
    const target = targetFor(held, thread);
    if (target !== null) return openHere(target);
  }
  // not among the rows held: older than them. The words look for it, below the reply.
  const quote = reply.kind === "user" || reply.kind === "assistant" ? splitReply(reply.text).quote : null;
  const words = quote === null ? null : wordsToFind(quote);
  const below = reply.seq;
  if (words === null || below === undefined) return missed();
  const answer = await readSearch({ query: words }).answer;
  if (answer.outcome !== "answered") return missed();
  const hit = answer.page.hits.find((each) => (each.thread ?? undefined) === thread && each.seq < below);
  if (hit === undefined) return missed();
  const sample = (hit as { row?: string }).row;
  openHere({ seq: hit.seq, ...(thread === undefined ? null : { thread }), ...(sample === undefined ? null : { row: sample }) });
}

function missed(): void {
  haptic("warning");
  announce(NOT_FOUND_SAID());
}
