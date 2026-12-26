/**
 * What a Remote thread keeps apart from Chat's: the store its rows read (features/chat/thread-store, one kind for every thread that isn't your Sylo's
 * record) and the words typed in its composer.
 */
import { createDraft, type Draft } from "@/features/chat/draft";
import type { ChatStore } from "@/features/chat/store";

export { createThreadStore } from "@/features/chat/thread-store";

export interface ThreadActions {
  answer: ChatStore["answer"];
}

const drafts = new Map<string, Draft>();

/**
 * The words typed in a session's composer, kept for that session alone, in memory: leaving a session and coming back finds them, and they are never the
 * words typed to your Sylo (Chat's draft), which a Send here would hand to a computer and an outside model provider.
 */
export function draftOf(sessionKey: string): Draft {
  let draft = drafts.get(sessionKey);
  if (draft === undefined) {
    draft = createDraft();
    drafts.set(sessionKey, draft);
  }
  return draft;
}
