// Making and dropping the reference over the composer (./reference.ts). One at a time: a new one takes the place of the one before.

import { useSideChats } from "@/features/sidechats/store";
import { type Draft, getDraft, setDraft } from "./draft";
import { type Reference, type ReferenceKind, referenceLabel, withoutPrefix } from "./reference";
import { useChat } from "./store";
import type { ThreadStore } from "./thread-scope";

export const MAIN_CHAT = "main";

/** The chat on screen, as a reference keys it. */
export const shownChat = () => useSideChats.getState().current ?? MAIN_CHAT;

export type ReferenceInput = {
  kind: ReferenceKind;
  /** What it is, in the person's words: a title, a line, a quote. It is cut to one line. */
  label: string;
  messageId?: string;
  /** The thing's own key for the wire (`Reference.key`), never shown. */
  key?: string;
  who?: "sylo" | "you";
  /** A reply to the words selected in the message (`Reference.selected`). */
  selected?: string;
  /** Words for the composer to start with, for the person to carry on from: "Edit this routine: ". */
  prefix?: string;
};

/**
 * Where a reference lives: the chat on screen (the default), or a thread of another kind (features/chat/thread-scope: a coding session in Remote), which
 * holds its own, keeps its words in its own draft and is the only thread it is ever made for.
 */
export type ReferenceThread = { readonly store: ThreadStore; readonly chat: string; readonly draft?: Draft };

const CHAT_THREAD = (): ReferenceThread => ({ store: useChat as unknown as ThreadStore, chat: shownChat() });

/** The reference in the shown chat, and its place in the draft cleared if it had put words there that are still untouched. */
export function clearReference(thread: ReferenceThread = CHAT_THREAD()): void {
  const chat = thread.store.getState();
  const { reference } = chat;
  if (reference === null) return;
  if (reference.prefix !== undefined && reference.chat === thread.chat) {
    const draft = thread.draft ?? { get: getDraft, set: setDraft };
    draft.set(withoutPrefix(draft.get(), reference.prefix));
  }
  chat.setReference(null);
}

/** Makes `input` what the next message is about, in the chat on screen, in place of any reference before it. */
export function setReference(input: ReferenceInput, thread: ReferenceThread = CHAT_THREAD()): Reference {
  clearReference(thread);
  const reference: Reference = {
    kind: input.kind,
    label: input.kind === "reply" ? input.label : referenceLabel(input.label),
    chat: thread.chat,
    ...(input.messageId !== undefined ? { messageId: input.messageId } : null),
    ...(input.key !== undefined ? { key: input.key } : null),
    ...(input.who !== undefined ? { who: input.who } : null),
    ...(input.selected !== undefined ? { selected: input.selected } : null),
    ...(input.prefix !== undefined ? { prefix: input.prefix } : null),
  };
  thread.store.getState().setReference(reference);
  return reference;
}
