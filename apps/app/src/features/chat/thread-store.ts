/**
 * The store the rows of a thread that isn't your Sylo's record read (./thread-scope): a coding session's, a chat with a person. The chat's rows take their
 * messages and a few facts about the link from a chat store; such a thread has no conversation to keep there, so this one holds what the rows ask and
 * nothing else: the items, the things a row can do about a message, what the next words are about (a reply's quote) and which message is being selected.
 * Everything the rows read that does not apply (a computer that is away, a signed-out device) stands at its resting value, and nothing here reaches
 * your Sylo's chat.
 */
import { createStore } from "zustand/vanilla";

import { selectingState } from "./select-start";
import type { ChatItem, ChatStore } from "./store";
import type { ThreadStore } from "./thread-scope";

const nothing = () => undefined;

/** `react` keeps the person's reaction to a reply of this thread, where it takes any; the rows call it from the menu and from the chip. */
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
    // such a thread is read from its own place, not synced: nothing waits on a first sync, a sign-in or a connection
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
