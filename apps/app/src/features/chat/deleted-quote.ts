// A reply quotes the words of the message it answers, in its own text (client protocol, rule 261). When that message is deleted for good
// (rules 643 to 648) the reply stays, but the chip over it no longer shows the words: it says "Deleted message". Pure, so the chip, a tap on it
// and the tests share one answer; the live part is `useDeletedMessages`, which the chat's mirror (./link.ts) keeps current.
//
//   quoteGone(quote, whose, deleted)               // main today: the quote is the words of a message deleted, and no message in view has them
//   replyTargetGone({ messageId, quote }, deleted) // once a reply carries the id it answers (the replies lane): that id is among the deleted

import { t } from "@lingui/core/macro";
import { create } from "zustand";

import { plainText, quoteOf } from "./reply";

/** What a chip over a reply says in place of the words of a message that has been deleted. */
export const DELETED_QUOTE = (): string => t`Deleted message`;

/** A message deleted for good, as this device heard of it: its id when the connection said it, and its words. */
export type DeletedWords = { readonly id?: string; readonly words: string };

/** The line over a reply whose target is gone: it cannot say whose it was, so it says only who replied. */
export function deletedHead(side: "you" | "sylo", name: string): string {
  return side === "you" ? t`You replied` : `${name} replied`;
}

/**
 * Whether `quote`, as a reply writes it (`quoteOf` the words it answers), is the words of a message that was deleted. `whose` is what
 * `whoseQuoteBefore` found: a message still in view with those words wins, so deleting one of two identical messages blanks neither chip.
 */
export function quoteGone(quote: string, whose: "you" | "sylo" | null, deleted: readonly DeletedWords[]): boolean {
  if (whose !== null || quote === "") return false;
  return deleted.some((each) => {
    const words = quoteOf(each.words);
    return words !== "" && words === quote;
  });
}

/** Whether the message a reply answers is gone: its id among the deleted, or (a reply with no id) its quote the words of one. */
export function replyTargetGone(
  reply: { readonly messageId?: string | undefined; readonly quote: string },
  deleted: readonly DeletedWords[],
  whose: "you" | "sylo" | null = null,
): boolean {
  if (reply.messageId !== undefined && deleted.some((each) => each.id === reply.messageId)) return true;
  return reply.messageId === undefined && quoteGone(reply.quote, whose, deleted);
}

/** What a message is remembered by once deleted from here: what it said, or what it was when it had no words ("Photo"). */
export function rememberedWords(message: { readonly text: string; readonly quoteAs?: string | undefined }): DeletedWords {
  return { words: plainText(message.text).trim() === "" ? (message.quoteAs ?? "") : message.text };
}

/** What the connection reported, then what was confirmed here and not reported yet: one list, a message in both counted once. */
export function mergeDeleted(heard: readonly DeletedWords[], local: readonly DeletedWords[]): readonly DeletedWords[] {
  return [...heard, ...local.filter((each) => !heard.some((known) => known.words === each.words))];
}

type Deleted = {
  readonly list: readonly DeletedWords[];
  readonly heard: readonly DeletedWords[];
  readonly local: readonly DeletedWords[];
  /** Confirmed here: shown gone before the connection says so. */
  readonly remember: (each: DeletedWords) => void;
  /** The connection's list (the chat snapshot's), on any device's deletion. */
  readonly hear: (heard: readonly DeletedWords[]) => void;
};

/** The messages deleted while this app was open. */
export const useDeletedMessages = create<Deleted>((set, get) => ({
  list: [],
  heard: [],
  local: [],
  remember: (each) => {
    const local = [...get().local, each];
    set({ local, list: mergeDeleted(get().heard, local) });
  },
  hear: (heard) => {
    if (heard === get().heard) return;
    set({ heard, list: mergeDeleted(heard, get().local) });
  },
}));
