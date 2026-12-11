/**
 * Conversation history, from the server: the list of stored conversations and what the UI does with it.
 * The signature of `useChatHistory` is the one the release-cut lane's history UI was written against.
 *
 *   const { conversations, activeId, open, startNew } = useChatHistory();
 *   open(id)        // the chat shows that conversation, loaded from the server
 *   startNew()      // an empty chat; the conversation is created with its first message
 *
 * `restore()` runs once after sign-in or launch: it opens the conversation you were last in (kept on
 * this device, so a reload or relaunch never swaps it for whichever was updated most recently), or, when
 * there is none to remember, the most recent one. Someone who left on a new, empty chat comes back to it.
 */
import { useEffect, useMemo } from "react";
import { create } from "zustand";

import { type ApiConversation, api, MOCK } from "@/api";
import { kv } from "@/state/storage";

import { useChat } from "./store";

/** Which conversation Chat was showing, on this device: its id, or '' for a new, empty chat. */
const ACTIVE = "sylo.chat.active";
/** Forget it (signing out: the next person's chat is not this one). */
export const forgetActiveChat = () => kv.remove(ACTIVE);

// every conversation Chat comes to show (opened, or created by its first message) is the one to come back to
useChat.subscribe((s, prev) => {
  if (s.conversationId && s.conversationId !== prev.conversationId) kv.set(ACTIVE, s.conversationId);
});

type HistoryState = {
  conversations: ApiConversation[];
  loading: boolean;
  /** Reload the list (newest first). */
  refresh: () => Promise<void>;
  /** Show a stored conversation. Resolves false when it could not be loaded (the chat stays as it was). */
  open: (id: string) => Promise<boolean>;
  /** An empty chat. */
  startNew: () => void;
  /** Open the latest conversation, if there is one and the chat is empty. */
  restore: () => Promise<void>;
  /** Remove a conversation (and, when it is the open one, start a new chat). */
  remove: (id: string) => Promise<void>;
  clear: () => void;
};

export const useHistory = create<HistoryState>()((set, get) => ({
  conversations: [],
  loading: false,

  refresh: async () => {
    if (MOCK) return;
    set({ loading: true });
    try {
      const list = await api.conversations();
      set({ conversations: [...list].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)) });
    } catch {
      // the list stays as it was; the chat itself does not depend on it
    } finally {
      set({ loading: false });
    }
  },

  open: async (id) => {
    if (MOCK) return false;
    try {
      const messages = await api.messages(id);
      useChat.getState().loadConversation(id, messages);
      return true;
    } catch {
      return false;
    }
  },

  startNew: () => {
    kv.set(ACTIVE, "");
    useChat.getState().reset();
  },

  restore: async () => {
    if (MOCK) return;
    await get().refresh();
    const chat = useChat.getState();
    // never replace a chat that already has words in it, or one that is mid-turn
    if (chat.items.length || chat.activeTurnId || chat.conversationId) return;
    const saved = kv.getString(ACTIVE);
    if (saved === "") return; // they left on a new, empty chat
    const list = get().conversations;
    const target = list.find((c) => c.id === saved) ?? list[0];
    if (target) await get().open(target.id);
  },

  remove: async (id) => {
    await api.deleteConversation(id);
    set((s) => ({ conversations: s.conversations.filter((c) => c.id !== id) }));
    if (useChat.getState().conversationId === id) get().startNew();
  },

  clear: () => set({ conversations: [], loading: false }),
}));

export type ChatSummary = {
  id: string;
  /** What the conversation is called: the server's title. */
  title: string;
  /** ms epoch of the last message. */
  updatedAt: number;
};

/** The interface the history UI (HistoryScreen, Chat's header) reads. */
export type ChatHistory = {
  /** Newest first by `updatedAt`; includes the one on screen once it has a message. */
  conversations: readonly ChatSummary[];
  /** The conversation Chat shows now (null for a new, empty one). */
  activeId: string | null;
  /** True only for the first read of the list. */
  loading: boolean;
  /** No-ops while a turn is running. */
  open: (id: string) => void;
  startNew: () => void;
};

export function useChatHistory(): ChatHistory {
  const list = useHistory((s) => s.conversations);
  const loading = useHistory((s) => s.loading && s.conversations.length === 0);
  const activeId = useChat((s) => s.conversationId);
  const hasMessages = useChat((s) => s.items.length > 0);
  // opening the list reads it fresh (a conversation made since, a title the server wrote)
  useEffect(() => {
    void useHistory.getState().refresh();
  }, []);
  return useMemo<ChatHistory>(
    () => ({
      conversations: list.map((c) => ({ id: c.id, title: c.title, updatedAt: Date.parse(c.updatedAt) || 0 })),
      activeId: hasMessages ? activeId : null,
      loading,
      open: (id) => {
        if (useChat.getState().activeTurnId) return;
        void useHistory.getState().open(id);
      },
      startNew: () => {
        if (useChat.getState().activeTurnId) return;
        useHistory.getState().startNew();
      },
    }),
    [list, activeId, hasMessages, loading],
  );
}
