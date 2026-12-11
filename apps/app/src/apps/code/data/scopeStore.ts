/**
 * The store a Remote thread's rows read (features/chat/thread-scope). The chat's rows take their messages and a few facts about the link from a
 * chat store; a session has no conversation to keep, so this one holds what the rows ask and nothing else: the items, which turn is working, and
 * the things a row can do about a message (send it again, answer a question, react to it), what the next words are about (a reply's quote) and which
 * message is being selected. Everything the rows read that does not apply to a session (a computer that is away, a signed-out device) stands at its
 * resting value.
 */
import { createStore } from "zustand/vanilla";

import { createDraft, type Draft } from "@/features/chat/draft";
import { selectingState } from "@/features/chat/select-start";
import type { ChatItem, ChatStore } from "@/features/chat/store";
import type { ThreadStore } from "@/features/chat/thread-scope";

export interface ThreadActions {
  answer: ChatStore["answer"];
}

const nothing = () => undefined;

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

/** `react` keeps the person's reaction to a reply of this session (theirs alone, on this device); the rows call it from the menu and from the chip. */
export function createThreadStore(items: ChatItem[], react: ChatStore["react"] = nothing): ThreadStore {
  // typed as the whole chat store, with no cast: a member added to it later is a compile error here, never an `undefined` a row calls
  const base: ChatStore = {
    items,
    asks: 0,
    activeTurnId: null,
    conversationId: null,
    queue: [],
    reference: null,
    setReference: nothing,
    selecting: null,
    selectAt: null,
    selectFrom: null,
    setSelecting: nothing,
    // a session is read from its host, not synced: nothing waits on a first sync, a sign-in or a connection
    synced: true,
    drewSynced: true,
    signedOut: false,
    reach: "open",
    link: "online",
    home: null,
    canStop: true,
    send: nothing,
    stop: nothing,
    reset: nothing,
    apply: nothing,
    applyLive: nothing,
    keepStoppedText: nothing,
    loadConversation: nothing,
    choose: nothing,
    decide: nothing,
    undecide: nothing,
    unkeep: nothing,
    react,
    answer: nothing,
    reask: nothing,
    settle: nothing,
    revise: nothing,
    takeWheel: nothing,
    handBack: nothing,
  };
  return createStore<ChatStore>()((set) => ({
    ...base,
    setReference: (reference) => set({ reference }),
    setSelecting: (id, at, from) => set(selectingState(id, at, from)),
  }));
}
