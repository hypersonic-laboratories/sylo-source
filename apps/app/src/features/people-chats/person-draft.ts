/**
 * The words in each chat's box and the message they answer, in memory alone: leaving a chat and coming back finds them, and they are never the words typed
 * to your Sylo, nor another chat's. They go with the session's chats, so nothing typed outlives a sign-out.
 */
import { type Chats, MOST_WORDS, type WordsRow } from "@/core/chats/face";
import { createDraft, type Draft } from "@/features/chat/draft";

export interface PersonDraft {
  readonly words: Draft;
  /** The message the next one answers. */
  answers: WordsRow | undefined;
}

const kept = new WeakMap<Chats, Map<string, PersonDraft>>();

export function draftFor(chats: Chats, account: string): PersonDraft {
  let drafts = kept.get(chats);
  if (drafts === undefined) {
    drafts = new Map();
    kept.set(chats, drafts);
  }
  let draft = drafts.get(account);
  if (draft === undefined) {
    draft = { words: createDraft(), answers: undefined };
    drafts.set(account, draft);
  }
  return draft;
}

/** How many characters `words` is over the longest message, counted as the chat counts them; 0 for one that fits. */
export function tooMany(words: string): number {
  // no more code points than units, so words this short are never counted one by one
  return words.length <= MOST_WORDS ? 0 : Math.max(0, [...words].length - MOST_WORDS);
}

/** Whether there is something to send that the chat takes. */
export const isSendable = (words: string): boolean => words.trim() !== "" && tooMany(words) === 0;

/**
 * Puts back in the box the words of a message the store turned back after it took them (`OneChat.send`'s `onLost`): before what was typed since, on a line
 * of their own, and the message they answered where nothing else is answered now. The draft outlives the screen, so they are there when the chat is next
 * opened too.
 */
export function giveBack<T>(draft: { readonly words: Draft; answers: T | undefined }, words: string, answers: T | undefined): void {
  draft.words.set((now) => (now.trim() === "" ? words : `${words}\n${now}`));
  if (draft.answers === undefined) draft.answers = answers;
}
