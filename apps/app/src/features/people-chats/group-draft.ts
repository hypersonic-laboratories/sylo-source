/**
 * The words in each group's box, the message they answer and the members picked to mention, in memory alone, as each chat's are (./person-draft.ts): leaving
 * a group and coming back finds them, and they go with the session's groups.
 */
import type { Groups } from "@/core/chats/face";
import { createDraft, type Draft } from "@/features/chat/draft";
import type { GroupWordsRow } from "./group-rows";
import type { Picked } from "./mentions";
import { giveBack } from "./person-draft";

export interface GroupDraft {
  readonly words: Draft;
  answers: GroupWordsRow | undefined;
  picked: readonly Picked[];
}

const kept = new WeakMap<Groups, Map<string, GroupDraft>>();

export function groupDraftFor(groups: Groups, chat: string): GroupDraft {
  let drafts = kept.get(groups);
  if (drafts === undefined) {
    drafts = new Map();
    kept.set(groups, drafts);
  }
  let draft = drafts.get(chat);
  if (draft === undefined) {
    draft = { words: createDraft(), answers: undefined, picked: [] };
    drafts.set(chat, draft);
  }
  return draft;
}

/** As a chat's (./person-draft.ts `giveBack`), with the members it mentioned picked again, so the words put back mention them as they did. */
export function giveGroupBack(draft: GroupDraft, words: string, answers: GroupWordsRow | undefined, picked: readonly Picked[]): void {
  giveBack(draft, words, answers);
  draft.picked = [...draft.picked, ...picked.filter((each) => !draft.picked.some((kept) => kept.account === each.account))];
}
