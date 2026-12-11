// The word under your message: Sent, Delivered or Read (client protocol, rules 1012 and 1013). The session holds the highest state it was told for each
// message; a thread shows one word, as iMessage does: under the person's latest message, until Sylo answers it. A double text reads "Delivered" under
// the second only; a run of read messages followed by a reply shows none.
import type { ChatItem, UserItem } from "./store";

export type MessageWord = NonNullable<UserItem["receipt"]>;

const WORDS: Readonly<Partial<Record<MessageWord, string>>> = { delivered: "Delivered", read: "Read" };

/** The caption under a message in `state`, or nothing for a state this app does not know. */
export function wordFor(state: string | undefined): string | undefined {
  return state === undefined ? undefined : (WORDS as Readonly<Record<string, string | undefined>>)[state];
}

/** Whether Sylo has answered: words of its own, a card, or a turn that ended. A turn that has only begun (dots, steps) has not. */
function hasAnswered(it: ChatItem): boolean {
  return it.kind === "assistant" && (it.text.trim() !== "" || (it.cards?.length ?? 0) > 0 || it.phase === "done");
}

/**
 * `items` with the word kept on one message at most: the person's latest, and only while Sylo has not answered it (an answer says it was read, as
 * in iMessage). Every older message loses its word; a message with no state, or one this app has no word for, shows nothing. This is the one rule
 * for which message carries a status; the rows only draw what they are given. What stands under a message still on its way or refused (Sending,
 * Waiting for connection, Not sent) is not here: it belongs to each message in that state (./send-foot.ts). The list itself when nothing is taken off.
 */
export function wordsUnderLatest(items: ChatItem[]): ChatItem[] {
  let latest = -1;
  let isAnswered = false;
  for (let at = items.length - 1; at >= 0; at--) {
    const it = items[at];
    if (it === undefined) continue;
    if (it.kind === "user") {
      latest = at;
      break;
    }
    if (hasAnswered(it)) isAnswered = true;
  }
  let next: ChatItem[] | undefined;
  for (let at = 0; at < items.length; at++) {
    const it = items[at];
    if (it?.kind !== "user" || it.receipt === undefined) continue;
    if (at === latest && !isAnswered && wordFor(it.receipt) !== undefined) continue;
    next ??= [...items];
    const { receipt: _unshown, ...bare } = it;
    next[at] = bare;
  }
  return next ?? items;
}
