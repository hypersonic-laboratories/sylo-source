/**
 * Where the approval dock's cards come from: the chat with your Sylo (session/session.ts), read through src/core's `useApprovalCards`.
 * A dev state can stand a pretend chat in its place (features/chat/dev/asks.ts) to show the dock without signing in; a real chat always
 * wins over it, so nothing pretend can show beside a signed-in session.
 */
import { useMemo, useSyncExternalStore } from "react";
import { create } from "zustand";
import type { ChatStore } from "@/core/chat/store";
import { useSideChats } from "@/features/sidechats/store";
import { useSession } from "@/session/session";
import { type AsksElsewhere, asksOf, elsewhereOf, openThreadsOf, type Reach } from "../../../core/chat/asks-by-chat";

import { useRuns } from "../../things/run-link";
import { handoffsNow } from "../browser/live/handoffs";
import { onBrowserLinked } from "../browser/live/live";
import { browserTasksNow } from "../browser/live/use-task";
import { asksIn, askThreadsKey } from "./live";

/** Dev: the pretend chat a dev state put up, if any. */
export const useStandInChat = create<{ chat: ChatStore | undefined }>()(() => ({ chat: undefined }));

/** The chat whose approval cards the app shows: the signed-in one, else a dev state's stand-in, else none. */
export function useApprovalsChat(): ChatStore | undefined {
  const live = useSession((s) => s.chat);
  const standIn = useStandInChat((s) => s.chat);
  return live ?? standIn;
}

const NO_STORE = (): (() => void) => () => undefined;

const asksSubscriptions = new WeakMap<ChatStore, (listener: () => void) => () => void>();
let noChatSubscription: ((listener: () => void) => () => void) | undefined;

/**
 * The chat, the browser tasks and the run book: a hand-over opens or ends in the last two with no change to the first. One function per chat, so a hook
 * does not resubscribe each render; the tasks are read again at each subscribe and when a chat's browser is linked, so tasks that start later are heard.
 */
export function subscribeAsks(chat: ChatStore | undefined): (listener: () => void) => () => void {
  const kept = chat === undefined ? noChatSubscription : asksSubscriptions.get(chat);
  if (kept !== undefined) return kept;
  const made = (listener: () => void) => {
    let stopTasks = browserTasksNow()?.subscribe(listener);
    const stopLink = onBrowserLinked(() => {
      stopTasks?.();
      stopTasks = browserTasksNow()?.subscribe(listener);
      listener();
    });
    const stops = [chat?.subscribe(listener), useRuns.subscribe(listener), stopLink];
    return () => {
      stopTasks?.();
      for (const stop of stops) stop?.();
    };
  };
  if (chat === undefined) noChatSubscription = made;
  else asksSubscriptions.set(chat, made);
  return made;
}

const NO_THREADS: ReadonlySet<string> = new Set();

/**
 * The side chats the person can open, as the chat's own snapshot says (core/chat/asks-by-chat.ts `openThreadsOf`): the same set, to the same
 * pass, for the dock, the dots, the badge and "Needs you". Never the sidebar's list, which fills a pass later.
 */
export function useOpenThreads(chat: ChatStore | undefined): ReadonlySet<string> {
  const read = () => {
    const snapshot = chat?.getSnapshot();
    return snapshot === undefined ? NO_THREADS : openThreadsOf(snapshot);
  };
  // read the same on a render with no screen (the web build's server pass, a test's): the chat's own snapshot, not nothing
  return useSyncExternalStore(chat?.subscribe ?? NO_STORE, read, read);
}

/**
 * What the chat on screen is, and which chats can be opened: `Reach`, the one thing every reader of "which chat owns this ask" places a card by
 * (core/chat/asks-by-chat.ts `homeOf`). The docks of cards (approvals, routine cards, confirm cards) show the ones that are homed in `shown`.
 */
export function useReach(): Reach {
  const chat = useApprovalsChat();
  const open = useOpenThreads(chat);
  const shown = useSideChats((s) => s.current);
  return useMemo(() => ({ shown, canOpen: (thread: string) => open.has(thread) }), [shown, open]);
}

/**
 * Whether a card or a question waits in a chat: the sidebar's rows mark it with their dot, as they mark a new reply. `null` asks about the main chat.
 * Read again only when the set of chats with a card changes.
 */
export function useAskThreads(): (thread: string | null) => boolean {
  const chat = useApprovalsChat();
  const shown = useSideChats((s) => s.current);
  const key = useSyncExternalStore(subscribeAsks(chat), () => {
    const snapshot = chat?.getSnapshot();
    return snapshot === undefined ? "" : askThreadsKey(asksOf({ ...snapshot, handoffs: handoffsNow() }, shown));
  });
  return (thread) => asksIn(key, thread);
}

/**
 * Whether a card waits in a chat other than the one on screen, one the person can open: the dot on the sidebar's button. A card naming a
 * side chat that can't be opened shows where they are (the dock), so it lights nothing here.
 */
export function useAsksElsewhere(): boolean {
  return useAsksOutside() !== null;
}

/** The chat on screen's asks away from it, as one string that reads the same while they do ("" for none, else "{count}:{thread}"). */
function elsewhereKey(chat: ChatStore | undefined, shown: string | null): string {
  const snapshot = chat?.getSnapshot();
  const away = snapshot === undefined ? null : elsewhereOf(asksOf({ ...snapshot, handoffs: handoffsNow() }, shown), shown);
  return away === null ? "" : `${away.count}:${away.thread ?? ""}`;
}

function elsewhereFrom(key: string): AsksElsewhere | null {
  if (key === "") return null;
  const at = key.indexOf(":");
  return { count: Number(key.slice(0, at)), thread: key.slice(at + 1) || null };
}

/**
 * An ask waiting in a chat other than the one on screen, approval or question alike, with how many: what "Needs you" says on a tab other than
 * Chat, and where it goes. Read again only when that changes.
 */
export function useAsksOutside(): AsksElsewhere | null {
  const chat = useApprovalsChat();
  const shown = useSideChats((s) => s.current);
  const key = useSyncExternalStore(subscribeAsks(chat), () => elsewhereKey(chat, shown));
  return useMemo(() => elsewhereFrom(key), [key]);
}

/** The same, read once, for the press that takes the person there. */
export function asksOutsideNow(): AsksElsewhere | null {
  return elsewhereFrom(elsewhereKey(approvalsChatNow(), useSideChats.getState().current));
}

function approvalsChatNow(): ChatStore | undefined {
  return useSession.getState().chat ?? useStandInChat.getState().chat;
}
