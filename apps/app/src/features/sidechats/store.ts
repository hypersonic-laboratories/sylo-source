/**
 * Side chats: threads beside your main chat (release.ts `chat.sideChats`). Chat shows one conversation
 * at a time (features/chat/store `useChat`), so a side chat is a parked copy of it: switching parks
 * what's on screen (its messages, server conversation and draft) and puts the other one back.
 *
 *   useSideChats.getState().compose()       // a new, empty side chat on screen ("New Side Chat")
 *   useSideChats.getState().open(id)        // that side chat on screen; open(null) is the main chat
 *   useSideChats.getState().setDrawer(true) // the sidebar (phone) or the chats panel (web)
 *
 * - Never mid-turn: while Sylo is answering, switching waits (`busy`), as the history list does. A
 *   reply can't keep streaming into a conversation that is no longer on screen.
 * - A side chat is named after its first message, in a few words, until your Sylo names it (live: a short title it makes from that first message, within
 *   seconds and before any reply, edge ./thread-title.ts) or the person renames it; a name the person gave is never replaced.
 * - Pinned side chats sit first; archived ones leave the list (the panel's ⋯ shows them again).
 * - A reply that lands while the sidebar is open (or Chat isn't on screen) marks the chat unread: the
 *   dot on ≡, and on its row.
 * - Prototype: kept for this session only (nothing is stored on the device or the server yet).
 * - Live (signed in): your Sylo is one conversation and a side chat is one of its threads (client protocol,
 *   rules 53 to 56). Switching shows that thread, nothing is parked and nothing waits on a reply; the list
 *   fills from the conversation itself (`syncLive`). Your Sylo keeps each one's name, pin and archive for
 *   every device (rules 89 to 93; ./kept.ts): a change shows here at once and goes to it, and one made on
 *   another device shows here too. Deleting one erases it from your Sylo on every device (rules 61 to 65;
 *   ./erasing.ts), and a chat erased on another device leaves this list too.
 */

import type { ThreadChange } from "@sylo/protocol/client/session";
import { create } from "zustand";
import { markFrame, markStart } from "@/core/perf/marks";
import { newId } from "@/core/platform/random";
import { getDraft, setDraft } from "@/features/chat/draft";
import { beginThread, eraseLive, isLive, liveChat, setThreadLive, showThread } from "@/features/chat/live-chat";
import { type ChatItem, useChat } from "@/features/chat/store";
import type { ThreadSummary } from "@/features/chat/thread-map";
import { useShell } from "@/nav/accessory/store";
import { kv } from "@/state/storage";
import { moveDrawer } from "./drawer-motion";
import { type Erasing, settleErasing } from "./erasing";
import {
  carriedUp,
  cleanTitle,
  firstPaintList,
  firstPaintMainUnread,
  forAccount,
  type Kept,
  launchList,
  ofAccount,
  parse,
  readChanges,
  readKept,
  shownThread,
  type ThreadKeeping,
  withKeeping,
  withShown,
} from "./kept";
import { mergeSummary } from "./merge";
import { RepliesSeen, seenPatch } from "./seen";
import { NEW_TITLE, titleFrom } from "./title";

/** What Chat was showing: enough to put it back exactly. */
export type ChatSnapshot = { items: ChatItem[]; conversationId: string | null; draft: string };

export type SideChat = {
  id: string;
  title: string;
  /** False until its first message names it ("New Side Chat" until then). */
  named: boolean;
  createdAt: number;
  /** ms epoch of the last message (the list's order). */
  updatedAt: number;
  pinned: boolean;
  archived: boolean;
  unread: boolean;
  /** Its conversation while another one is on screen (stale while it is the one on screen). */
  parked: ChatSnapshot;
  /** Your Sylo keeps an entry for it (capability `chats`, client protocol rule 1105): listed whether or not this device has its messages or a name for it. */
  kept?: boolean;
};

export { NEW_TITLE };

type SideChatsState = {
  threads: SideChat[];
  /** The side chat on screen; null: the main chat. */
  current: string | null;
  /** The main chat, parked while a side chat is on screen. */
  main: ChatSnapshot | null;
  mainUnread: boolean;
  /** The sidebar (phone) or chats panel (web) is open. */
  drawer: boolean;
  /** Archived side chats are listed (the panel's ⋯). */
  showArchived: boolean;
  setDrawer: (open: boolean) => void;
  setShowArchived: (show: boolean) => void;
  /** A new, empty side chat on screen. False while a turn is running. */
  compose: () => boolean;
  /** A side chat (or null, the main chat) on screen. False while a turn is running. */
  open: (id: string | null) => boolean;
  rename: (id: string, title: string) => void;
  togglePin: (id: string) => void;
  /** Out of the list (and off screen: the main chat comes back). */
  archive: (id: string) => void;
  unarchive: (id: string) => void;
  remove: (id: string) => void;
  /** Signed out: every side chat goes, and the main chat is on screen. */
  reset: () => void;
};

let seq = 1;
const EMPTY: ChatSnapshot = { items: [], conversationId: null, draft: "" };

/** True while Sylo is answering: switching waits for it. */
export const busy = () => !!useChat.getState().activeTurnId;

function snapshot(): ChatSnapshot {
  const { items, conversationId } = useChat.getState();
  return { items, conversationId, draft: getDraft() };
}

function show(next: ChatSnapshot) {
  // reset first: it clears timers, the live stream and presence the way a new chat does
  useChat.getState().reset();
  useChat.setState({ items: next.items, conversationId: next.conversationId });
  setDraft(next.draft);
}

export const useSideChats = create<SideChatsState>()((set, get) => {
  /** Park what's on screen into the main chat or its side chat. */
  const park = () => {
    const snap = snapshot();
    const { current } = get();
    if (current === null) set({ main: snap });
    else set((s) => ({ threads: s.threads.map((t) => (t.id === current ? { ...t, parked: snap } : t)) }));
  };

  return {
    threads: [],
    current: null,
    main: null,
    mainUnread: false,
    drawer: false,
    showArchived: false,

    setDrawer: (drawer) => {
      // the speed suite's mark: the tap that opens the sidebar (core/perf/marks)
      if (drawer) {
        markStart("sidebar");
        markFrame("sidebar", "paint");
      }
      set({ drawer });
      // in this tick, before React draws what the change shows (./drawer-motion.ts)
      moveDrawer(drawer);
    },
    setShowArchived: (showArchived) => set({ showArchived }),

    compose: () => {
      if (isLive()) {
        const now = Date.now();
        const thread: SideChat = { ...blank(`side-${newId()}`, now) };
        set((s) => ({ threads: [thread, ...s.threads.filter((t) => t.named || t.kept)], current: thread.id }));
        beginThread(thread.id);
        showThread(thread.id);
        return true;
      }
      if (busy()) return false;
      park();
      const now = Date.now();
      const id = `side-${now.toString(36)}-${seq++}`;
      const thread: SideChat = {
        id,
        title: NEW_TITLE,
        named: false,
        createdAt: now,
        updatedAt: now,
        pinned: false,
        archived: false,
        unread: false,
        parked: EMPTY,
      };
      // an earlier New Side Chat you never wrote in goes away: one empty draft thread at a time
      set((s) => ({ threads: [thread, ...s.threads.filter((t) => t.named || t.parked.items.length > 0)], current: id }));
      show(EMPTY);
      return true;
    },

    open: (id) => {
      const { current, threads, main } = get();
      if (id === current) return true;
      if (isLive()) {
        if (id !== null && !threads.some((t) => t.id === id)) return false;
        set((s) => ({
          current: id,
          threads: s.threads.filter((t) => t.id === id || t.named || t.kept).map((t) => (t.id === id ? { ...t, unread: false } : t)),
          ...(id === null ? { mainUnread: false } : null),
        }));
        showThread(id);
        return true;
      }
      if (busy()) return false;
      const target = id === null ? null : threads.find((t) => t.id === id);
      if (id !== null && !target) return false;
      park();
      // leaving a New Side Chat you never wrote in: it goes, nothing to keep
      set((s) => ({ threads: s.threads.filter((t) => t.id === id || t.named || t.parked.items.length > 0) }));
      if (target) {
        set((s) => ({ current: id, threads: s.threads.map((t) => (t.id === id ? { ...t, unread: false } : t)) }));
        show(target.parked);
      } else {
        set({ current: null, mainUnread: false });
        show(get().main ?? main ?? EMPTY);
      }
      return true;
    },

    rename: (id, title) => {
      const t = cleanTitle(title);
      if (!t) return;
      set((s) => ({ threads: s.threads.map((x) => (x.id === id ? { ...x, title: t, named: true } : x)) }));
      tellLive(id, { title: t });
    },

    togglePin: (id) => {
      const pinned = !get().threads.find((x) => x.id === id)?.pinned;
      set((s) => ({ threads: s.threads.map((x) => (x.id === id ? { ...x, pinned } : x)) }));
      tellLive(id, { pinned });
    },

    archive: (id) => {
      if (get().current === id && !get().open(null)) return;
      const pinned = get().threads.find((x) => x.id === id)?.pinned;
      set((s) => ({ threads: s.threads.map((x) => (x.id === id ? { ...x, archived: true, pinned: false } : x)) }));
      tellLive(id, pinned ? { archived: true, pinned: false } : { archived: true });
    },

    unarchive: (id) => {
      set((s) => ({ threads: s.threads.map((x) => (x.id === id ? { ...x, archived: false } : x)) }));
      tellLive(id, { archived: false });
    },

    remove: (id) => {
      if (get().current === id && !get().open(null)) return;
      const written = get().threads.find((x) => x.id === id)?.named;
      set((s) => ({ threads: s.threads.filter((x) => x.id !== id) }));
      // one never written in holds nothing to erase
      if (isLive() && written) {
        // kept until the erasure comes, so a restart before then asks again
        keepErasing([...pendingErasing().filter((x) => x !== id), id]);
        eraseLive(id);
      }
    },

    reset: () => {
      kv.remove(LIVE_KEY);
      kv.remove(LEGACY_KEY);
      kv.remove(CHANGES_KEY);
      kv.remove(MAIN_UNREAD_KEY);
      keepErasing([]);
      replies.clear();
      listed = false;
      shownKeeping = null;
      keptChanges = null;
      set({ threads: [], current: null, main: null, mainUnread: false, drawer: false, showArchived: false });
      showThread(null);
    },
  };
});

function blank(id: string, at: number): SideChat {
  return { id, title: NEW_TITLE, named: false, createdAt: at, updatedAt: at, pinned: false, archived: false, unread: false, parked: EMPTY };
}

/** A change to a live side chat goes to your Sylo, which shows it on every device; the prototype's stay here. */
function tellLive(id: string, change: ThreadChange) {
  if (isLive()) setThreadLive(id, change);
}

// ── Live side chats ──────────────────────────────────────────────────────────────

/** The list as it last showed, so a launch shows it before your Sylo has said anything. Stamped with the account, as the changes are. */
const LIVE_KEY = "sylo.sidechats.list";
/** Names, pins and archives an earlier build kept here alone: they go to your Sylo once (`carryThreads`), then this goes. */
const LEGACY_KEY = "sylo.sidechats";
/** This device's changes your Sylo hasn't shown back yet, so a restart before then still sends them. */
const CHANGES_KEY = "sylo.sidechats.changes";
/** Whether the main chat has a reply not yet seen, stamped with its account, as the list is. */
const MAIN_UNREAD_KEY = "sylo.sidechats.mainUnread";
const ERASING_KEY = "sylo.sidechats.erasing";
let erasingIds: string[] | null = null;

/** The side chats this device asked to erase whose erasure hasn't come yet. */
function pendingErasing(): string[] {
  if (erasingIds === null) {
    try {
      const kept: unknown = JSON.parse(kv.getString(ERASING_KEY) ?? "[]");
      erasingIds = Array.isArray(kept) ? kept.filter((id): id is string => typeof id === "string") : [];
    } catch {
      erasingIds = [];
    }
  }
  return erasingIds;
}

function keepErasing(ids: string[]) {
  erasingIds = ids;
  if (ids.length) kv.set(ERASING_KEY, JSON.stringify(ids));
  else kv.remove(ERASING_KEY);
}
/** Each thread's newest reply seen so far, so a newer one marks it unread (./seen.ts). */
const replies = new RepliesSeen();
/** The list of the last run is in (the first mirror of a launch). */
let listed = false;
/** What your Sylo keeps and this device's changes, as the list last showed them: shown again only when they change. */
let shownKeeping: ThreadKeeping | null = null;
/** The changes kept on the device, as last written there. */
let keptChanges: ThreadKeeping["changes"] | null = null;

/**
 * First paint: the list as it last showed, put in the store before any route draws, as the shell's apps are (state/shell.ts). The sidebar draws from
 * `threads`, which used to fill only at the first sync (`syncLive`), so every launch drew "Side chats you start appear here" or the rows without their
 * pins and names, then jumped. Only this account's list is read (`ofAccount`), and nothing is hydrated over a list that is already there. It is only
 * drawn: the sync still decides what is in the list, and nothing is written back from it (the writer below waits for a live chat).
 */
export function hydrateSideChats(account: string) {
  if (account === "" || useSideChats.getState().threads.length > 0) return;
  const kept = firstPaintList(kv.getString(LIVE_KEY), account);
  const mainUnread = firstPaintMainUnread(kv.getString(MAIN_UNREAD_KEY), account);
  if (kept.length === 0) {
    if (mainUnread) useSideChats.setState({ mainUnread });
    return;
  }
  useSideChats.setState({ threads: kept.map((k) => ({ ...k, unread: k.unread === true, parked: EMPTY })), mainUnread });
}

/** What an earlier build kept on this device alone, until it has gone to your Sylo. */
function legacyKept(): Kept[] {
  return readKept(parse(kv.getString(LEGACY_KEY)));
}

/** Whose side chats the device keeps: the linked chat's account. */
const whose = () => liveChat()?.account ?? "";

/** `account`'s changes your Sylo hadn't shown back when the app last closed: the chat sends them again (features/chat/link.ts). */
export function pendingThreadChanges(account: string): [string, ThreadChange][] {
  return readChanges(ofAccount(kv.getString(CHANGES_KEY), account));
}

/**
 * The side chats from the conversation as it reads now: each side thread is listed (named after its first words
 * unless renamed), ordered by its last message, and a reply that lands in a chat you aren't looking at marks it.
 * Each shows the name, pin and archive your Sylo keeps for it, or this device's change on its way there.
 * One being erased, or erased on any device, is left out.
 */
export function syncLive(
  summaries: readonly ThreadSummary[],
  mainReply: number,
  erasing: Erasing,
  keeping: ThreadKeeping,
  sync: { hasSynced: boolean; newest: number },
) {
  const st = useSideChats.getState();
  let threads = st.threads;
  const pending = pendingErasing();
  const { left, reask, hidden } = settleErasing(pending, erasing);
  if (left.length !== pending.length) keepErasing(left);
  if (keeping.changes !== keptChanges) {
    keptChanges = keeping.changes;
    if (keeping.changes.size) kv.set(CHANGES_KEY, forAccount(whose(), [...keeping.changes]));
    else kv.remove(CHANGES_KEY);
  }
  if (!listed) {
    // first mirror after sign-in or launch: the list as it last showed (or what an earlier build kept)
    listed = true;
    const shown = ofAccount(kv.getString(LIVE_KEY), whose());
    const kept = launchList(shown === undefined ? undefined : readKept(shown), legacyKept());
    threads = [...kept.filter((k) => !threads.some((t) => t.id === k.id)).map((k) => ({ ...k, unread: k.unread === true, parked: EMPTY })), ...threads];
    // asked before the app last closed, and not yet done
    for (const id of reask) eraseLive(id);
  }
  replies.settle(sync.hasSynced, summaries, mainReply, sync.newest);
  if (threads.some((t) => hidden.has(t.id))) threads = threads.filter((t) => !hidden.has(t.id));
  // the chat on screen was erased on another device: the main chat comes back, once this sync is done
  if (st.current !== null && hidden.has(st.current)) queueMicrotask(() => useSideChats.getState().open(null));
  // names, pins and archives: read again only when your Sylo or this device changed one (this runs on every streamed word)
  if (keeping.kept !== shownKeeping?.kept || keeping.changes !== shownKeeping.changes) {
    shownKeeping = keeping;
    threads = withKeeping(threads, keeping, hidden, (id) => blank(id, 0));
  }
  const away = st.drawer || useShell.getState().tab !== "chat";
  const fresh = (id: string | null, seq: number) => replies.isNew(id, seq, away || st.current !== id);
  for (const s of summaries) {
    if (hidden.has(s.id)) continue;
    const at = threads.findIndex((t) => t.id === s.id);
    const base = at >= 0 ? threads[at] : withShown(blank(s.id, s.firstAt), shownThread(keeping, s.id));
    const next = mergeSummary(base, s, fresh(s.id, s.lastReplySeq));
    if (at < 0) threads = [next, ...threads];
    else if (next !== base) threads = threads.map((t, i) => (i === at ? next : t));
    replies.know(s.id, s.lastReplySeq);
  }
  const mainUnread = st.mainUnread || fresh(null, mainReply);
  replies.know(null, mainReply);
  if (threads !== st.threads || mainUnread !== st.mainUnread) useSideChats.setState({ threads, mainUnread });
}

/**
 * The names, pins and archives an earlier build kept on this device alone go to your Sylo once, then live there, on every device: each one
 * your Sylo doesn't have yet is sent, then what was kept here goes. Only once this connection's sync shows what your Sylo keeps.
 */
export function carryThreads(
  send: (thread: string, change: ThreadChange) => void,
  keeping: ThreadKeeping,
  firstWords: ReadonlyMap<string, string | null>,
  erasing: Erasing,
) {
  if (!kv.contains(LEGACY_KEY)) return;
  const { hidden } = settleErasing(pendingErasing(), erasing);
  for (const [thread, change] of carriedUp(legacyKept(), keeping, firstWords, hidden)) send(thread, change);
  kv.remove(LEGACY_KEY);
}

// the list as it shows a live side chat, remembered for the next launch; an unwritten one isn't kept
useSideChats.subscribe((s, prev) => {
  if (!isLive() || s.threads === prev.threads) return;
  const kept: Kept[] = s.threads
    .filter((t) => t.named)
    .map(({ id, title, named, createdAt, updatedAt, pinned, archived, unread }) => ({
      id,
      title,
      named,
      createdAt,
      updatedAt,
      pinned,
      archived,
      ...(unread ? { unread: true } : null),
    }));
  kv.set(LIVE_KEY, forAccount(whose(), kept));
});
// and whether the main chat has a reply not yet seen, which the first frame draws as the rows' dots are
useSideChats.subscribe((s, prev) => {
  if (!isLive() || s.mainUnread === prev.mainUnread) return;
  if (s.mainUnread) kv.set(MAIN_UNREAD_KEY, forAccount(whose(), true));
  else kv.remove(MAIN_UNREAD_KEY);
});

export { listed } from "./rows";

/** The side chat on screen (null on the main chat). */
export function useCurrentSideChat(): SideChat | null {
  return useSideChats((s) => (s.current === null ? null : (s.threads.find((t) => t.id === s.current) ?? null)));
}

/**
 * The chat on screen is read once Chat is in front with the sidebar shut: the dot on its row goes, whichever way you got there (a reply that landed
 * while you were on another tab leaves its chat marked, and the Chat tab shows it without going through the sidebar).
 */
export function settleSeen() {
  const patch = seenPatch(useSideChats.getState(), useShell.getState().tab);
  if (patch) useSideChats.setState(patch);
}
// the tab's own change calls settleSeen (nav/accessory/store setTab): a subscription to useShell here would run while that module, which imports
// this one, hasn't finished loading (an import cycle that is fatal in the production bundle)
useSideChats.subscribe((s, prev) => {
  if (s.drawer !== prev.drawer || s.current !== prev.current) settleSeen();
});

/** Something new waits in a chat you're not looking at (the dot on ≡). */
export function useSideChatsUnread(): boolean {
  return useSideChats((s) => s.mainUnread || s.threads.some((t) => t.unread && !t.archived));
}

// the side chat on screen follows its conversation: named by its first message, ordered by its last (live: syncLive does)
useChat.subscribe((s, prev) => {
  if (isLive()) return;
  const { current } = useSideChats.getState();
  if (current !== null && s.items.length > prev.items.length) {
    const first = s.items.find((it) => it.kind === "user");
    useSideChats.setState((st) => ({
      threads: st.threads.map((t) =>
        t.id === current ? { ...t, updatedAt: Date.now(), ...(!t.named && first?.kind === "user" ? { title: titleFrom(first.text), named: true } : {}) } : t,
      ),
    }));
  }
  // a reply landed while you weren't looking at it: unread until you open that chat
  if (prev.activeTurnId && !s.activeTurnId) {
    const away = useSideChats.getState().drawer || useShell.getState().tab !== "chat";
    if (!away) return;
    if (current === null) useSideChats.setState({ mainUnread: true });
    else useSideChats.setState((st) => ({ threads: st.threads.map((t) => (t.id === current ? { ...t, unread: true } : t)) }));
  }
});
