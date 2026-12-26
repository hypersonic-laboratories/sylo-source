/**
 * The thread a row belongs to. Chat shows your Sylo's conversation, and its rows read it from the chat store (`useChat`). A thread of another kind
 * (a coding session in Remote) is drawn by the very same rows, so it hands them its own store through this context instead of writing into the
 * conversation's:
 *
 *   <ThreadScope value={{ store, trusted: false, resend }}>…rows…</ThreadScope>
 *
 * - `store`: where the rows read `items` and the few facts that go with them (`reach`, `link`, `home`, `synced`, `selecting`). Chat's own store when
 *   no scope is given, so the main chat draws exactly as it did.
 * - `agent`: who writes the replies here, as the rows name them ("Claude Code"); your Sylo's name in Chat.
 * - `chat`: the key the thread's references are made for (a reply's quote never follows the person into another thread). Chat's: the side chat shown, or "main".
 * - `can`: what a message of this thread offers: Chat offers all of it (the menu with Reply, Copy, Select, Share and the reactions, the swipe to reply, Report on
 *   a reply, Delete); a coding session offers the menu and the swipe but no report of a reply to your Sylo's makers and nothing of its record to delete
 *   (`report`, `remove`), and its reactions go to its own store (`react`), never to anyone; the rows of its background tasks are only read (`hold`).
 * - `jump`: what a tap on the words a reply quotes does: Chat scrolls to the message (./jump-to-replied.ts), a thread of another kind to its own.
 * - `focusComposer`: what takes the field's focus after a reply is made (Chat's own screen listens for a signal; another thread's field is its own).
 * - `trusted`: whether the words in the thread were written for the person by their own Sylo. Chat's are. A thread whose words come from elsewhere (a
 *   coding session on the person's computer) is not trusted: its rows never read a `sylo-ui` block or a held call's line out of its words, so nothing
 *   there becomes a button or a card that acts with the person's authority in their chat, and a link in its words opens on a tap with no
 *   question, whatever its address (./ui/AskBeforeOpening, which the thread draws its rows inside).
 * - `draft`: the words in the thread's composer (./draft). A thread of another kind has its own, so what was typed to your Sylo never shows in it, and
 *   words typed there never reach Chat's composer. Chat's own draft when none is given.
 * - `resend`: what "Retry" under a message that did not go does when the thread is not Chat's (a coding session's send): it acts on that send (./send-foot.ts
 *   `pressFor`), never on the main chat's connection.
 * - `passive`: set by a thread that settles its own sends (Remote): "Try now" is never offered under a message on its way.
 * - `actions`: what a hold on a message offers, for a thread that isn't your Sylo's record (a chat with a person): these and nothing else.
 * - `openFile`: what opens a file a link in the thread names (a coding session's reply naming a file in its folders). Only this thread's: no opener is kept
 *   anywhere else, so a link in Chat never fetches a file from a coding session's computer.
 */
import { createContext, use } from "react";
import { type StoreApi, useStore } from "zustand";

import type { FileLinkOpener } from "@/fx/file-link";

import { chatDraft, type Draft } from "./draft";
import type { MessageAction } from "./MessageMenu";
import { type ChatStore, useChat } from "./store";

export type ThreadStore = StoreApi<ChatStore>;

export interface ThreadCan {
  /** A message can be held (the menu, the swipe to reply): a thread whose rows are only read (a coding session's background tasks) has none. */
  readonly hold: boolean;
  /** Report on a reply (the store's policy of AI-generated content): a reply of your Sylo's only. */
  readonly report: boolean;
  /** Delete a message from your Sylo's record. */
  readonly remove: boolean;
}

const CAN: ThreadCan = { hold: true, report: true, remove: true };

export interface ThreadScopeValue {
  readonly store: ThreadStore;
  readonly trusted: boolean;
  readonly agent?: string | undefined;
  readonly chat?: string | undefined;
  readonly can?: ThreadCan | undefined;
  readonly jump?: ((id: string) => void) | undefined;
  readonly focusComposer?: (() => void) | undefined;
  readonly draft?: Draft | undefined;
  readonly resend?: ((id: string) => void) | undefined;
  /** Delete under a message that was not sent: takes its row out of this thread alone. */
  readonly discard?: ((id: string) => void) | undefined;
  /** The thread settles its own sends: a message on its way has no "Try now" (a press could reach no one sooner), and one in doubt is checked, not pressed. */
  readonly passive?: true | undefined;
  readonly actions?: ((id: string) => readonly MessageAction[]) | undefined;
  readonly openFile?: FileLinkOpener | undefined;
}

const CHAT: ThreadScopeValue = { store: useChat as unknown as ThreadStore, trusted: true };

export const ThreadScope = createContext<ThreadScopeValue>(CHAT);

/** The scope the row is in (Chat's own outside any). */
export function useThreadScope(): ThreadScopeValue {
  return use(ThreadScope);
}

/** The draft of the thread the composer is in (Chat's own outside any scope, and in a scope with none). */
export function useThreadDraft(): Draft {
  return use(ThreadScope).draft ?? chatDraft;
}

/** The store the row reads, whichever thread it is in. */
export function useThreadStore(): ThreadStore {
  return use(ThreadScope).store;
}

/** `useChat(selector)` for a row: the selector runs on the thread's own store. */
export function useThread<T>(selector: (s: ChatStore) => T): T {
  return useStore(use(ThreadScope).store, selector);
}

/** What a message of this thread offers (Chat's: everything). */
export function useThreadCan(): ThreadCan {
  return use(ThreadScope).can ?? CAN;
}

/** Whether the thread is Chat's own (no scope of another kind around the row). */
export function useIsChat(): boolean {
  return use(ThreadScope).store === (useChat as unknown as ThreadStore);
}
