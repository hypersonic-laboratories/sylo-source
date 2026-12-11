/**
 * The presence accessory's state: ONE zustand store, because iOS renders the accessory twice at once
 * (regular + inline placement) and the copies share nothing.
 *
 *   const view = useAccessoryView();                   // what both copies draw, derived, identical
 *   useShell.getState().offerUndo({ label: 'Archived 3 emails', short: 'Archived', undo })
 *
 * Priority: Undo > Needs you > Working > News > Sealed or Offline. With none of them it is idle and nothing is drawn: there is no
 * "Ask Sylo…" pill, because it only jumped to Chat's composer (it was also the web's ⌘K, which now opens the app on show's search).
 * Facts only: Working comes from the running step, Needs you from the oldest open ask in the chat (it names what the ask is, and is drawn only
 * while a card holds it), News from a turn that finished while you were on another tab. Nothing here ever approves anything:
 * Needs you goes to the card, from any tab, and the card has its own Not now.
 *
 * Also owns the Chat badge (and the Tasks badge, a count of tasks in flight): a number for decisions waiting on you (approvals and requests in the chat on screen, and confirm cards, routine
 * cards and approvals anywhere else, ./waiting.ts), a dot for a reply that arrived while you were elsewhere (cleared when Chat shows).
 */

import { t } from "@lingui/core/macro";
import { router } from "expo-router";
import { useMemo, useRef, useSyncExternalStore } from "react";
import { create } from "zustand";
import { useShallow } from "zustand/react/shallow";
import { haptic } from "@/design";
import { isScreenReaderOn } from "@/design/useReducedMotion";
import { elsewhereWords } from "@/features/chat/approval/live";
import { subscribeAsks, useApprovalsChat, useAsksOutside } from "@/features/chat/approval/source";
import { handoffsNow } from "@/features/chat/browser/live/handoffs";
import { oldestNeed } from "@/features/chat/need-find";
import { goToNeed } from "@/features/chat/needs";
import { type AssistantItem, type ChatItem, turnNeedsYou, useChat } from "@/features/chat/store";
import { settleSeen, useSideChats } from "@/features/sidechats/store";
import { useTasksInFlight } from "@/features/things/in-flight";
import { useLanguageUpdates } from "@/i18n/updates";
import { spokenName } from "@/i18n/words";
import { type Mood, moodFor, snapshotForMood, unlockPod, usePresence } from "@/presence";
import { UNNAMED, useOnboarding } from "@/state/onboarding";

import type { AppId } from "../tabs";
import { newsLine } from "./news";
import { accessoryShown, type Held, heldView, NEWS_MS, NEWS_MS_VO, quietOn, restingView } from "./resting";
import { cardsWaiting } from "./waiting";

/** "presence": Sealed or Offline, a state the person must know about; "idle": nothing is happening and nothing shows. */
export { accessoryShown };

export type AccessoryKind = "undo" | "needs" | "working" | "news" | "presence" | "idle";
/** Dev control (?accessory=…): every state renders headlessly. */
export type AccessoryDevState = "idle" | "working" | "news" | "needs" | "undo" | "sealed" | "offline";
export const ACCESSORY_DEV_STATES: readonly AccessoryDevState[] = ["idle", "working", "news", "needs", "undo", "sealed", "offline"];

export type UndoOffer = {
  id: number;
  /** Regular placement: what happened ("Archived 3 emails"). */
  label: string;
  /** Inline placement: the verb only ("Archived"). */
  short: string;
  startedAt: number;
  /** Window length: 6 s, 30 s while VoiceOver runs. */
  ms: number;
  run: () => void;
};

export type News = { label: string; turnId: string | null };

type ShellStore = {
  /** The focused tab (set by the tab layout); null before the first focus. */
  tab: AppId | null;
  undo: UndoOffer | null;
  news: News | null;
  /** A reply or receipt landed while you were away from Chat (the dot badge). */
  unseen: boolean;
  /** Taps on the accessory are ignored until then (700 ms after an Undo leaves, KyKu). */
  guardUntil: number;
  /** Bumped to ask the Chat composer for focus (⌘K on the web, a message's menu, Things). */
  composerFocus: number;
  /** The web: a short note over Chat's composer ("Copied"), where a phone would buzz or speak. */
  chatNote: string | null;
  /** The words a "Tap to copy" on that note writes, when the device refused the first copy; null when the note offers none. */
  chatNoteAgain: string | null;
  /**
   * iOS 26+ on an iPhone: the system tab bar's side inset, measured from the accessory capsule (UIKit gives it the bar's own edges); null where the
   * shell's bar is ours (SyloNav floats `nav.side` in) and until the native shell has mounted. Chat's composer and the docks line up on it (nav/barInset.ts).
   */
  barInset: number | null;
  dev: { accessory?: AccessoryDevState; badge?: string } | null;

  setTab: (tab: AppId | null) => void;
  offerUndo: (o: { label: string; short: string; run: () => void; ms?: number }) => void;
  /** The person pressed Undo. */
  undoNow: () => void;
  setNews: (n: News | null) => void;
  setDev: (d: ShellStore["dev"]) => void;
};

const UNDO_MS = 6000;
const UNDO_MS_VO = 30000;
const TOUCH_GUARD = 700; // why: KyKu's guard; the capsule's next state mustn't catch a late Undo tap

let undoTimer: ReturnType<typeof setTimeout> | null = null;
let newsTimer: ReturnType<typeof setTimeout> | null = null;
let undoSeq = 1;

export const useShell = create<ShellStore>()((set, get) => ({
  tab: null,
  undo: null,
  news: null,
  unseen: false,
  guardUntil: 0,
  composerFocus: 0,
  chatNote: null,
  chatNoteAgain: null,
  barInset: null,
  dev: null,

  setTab: (tab) => {
    if (tab === get().tab) return;
    // arriving on Chat means you've seen what's there: the dot and the News line clear
    set(tab === "chat" ? { tab, unseen: false, news: null } : { tab });
    // the chat on screen is read once Chat is in front (its dot goes)
    settleSeen();
  },

  offerUndo: ({ label, short, run, ms }) => {
    if (undoTimer) clearTimeout(undoTimer);
    const windowMs = ms ?? (isScreenReaderOn() ? UNDO_MS_VO : UNDO_MS);
    const offer: UndoOffer = { id: undoSeq++, label, short, run, startedAt: Date.now(), ms: windowMs };
    set({ undo: offer });
    undoTimer = setTimeout(() => {
      // the window closed: the action stands (server effects would be sent now)
      if (get().undo?.id === offer.id) set({ undo: null, guardUntil: Date.now() + TOUCH_GUARD });
    }, windowMs);
  },

  undoNow: () => {
    const u = get().undo;
    if (!u) return;
    if (undoTimer) clearTimeout(undoTimer);
    haptic("commit");
    u.run();
    set({ undo: null, guardUntil: Date.now() + TOUCH_GUARD });
  },

  setNews: (news) => {
    if (newsTimer) clearTimeout(newsTimer);
    newsTimer = null;
    set({ news });
    if (news === null) return;
    // News lets go by itself (the Chat dot stays): a newer one restarts the wait
    newsTimer = setTimeout(
      () => {
        if (get().news === news) set({ news: null });
      },
      isScreenReaderOn() ? NEWS_MS_VO : NEWS_MS,
    );
  },
  setDev: (dev) => set({ dev }),
}));

// ───────────────────────────────────────── the name the presence speaks with

// The presence store isn't persisted (it defaults to "Sylo"); the name you chose is (onboarding, MMKV,
// hydrated synchronously). Copy it now and on every change, so a launch straight into Today, Mepedia
// or Library (deep link, notification) never says "Sylo is sealed" under a placeholder name before Chat has mounted.
const syncName = (name: string) => {
  const n = name.trim() || UNNAMED;
  if (usePresence.getState().snapshot.agentName !== n) usePresence.getState().setSnapshot({ agentName: n });
};
syncName(useOnboarding.getState().agentName);
useOnboarding.subscribe((s) => syncName(s.agentName));

// ───────────────────────────────────────── chat → shell facts (News, the dot badge)

let lastActive: string | null = null;
useChat.subscribe((s) => {
  const was = lastActive;
  lastActive = s.activeTurnId;
  if (!was || s.activeTurnId === was) return;
  // a turn just ended; if you were elsewhere, it becomes News and Chat gets its dot
  const turn = s.items.find((it): it is AssistantItem => it.kind === "assistant" && it.id === was);
  const shell = useShell.getState();
  if (!turn || shell.tab === "chat" || shell.tab === null) return;
  if (turn.phase !== "done") return; // stopped/failed are not "done"; they wait in Chat, unbadged
  if (turnNeedsYou(turn)) return; // that's Needs you, not News
  useShell.getState().setNews({ label: newsLine(turn), turnId: turn.id });
  useShell.setState({ unseen: true });
});

// ───────────────────────────────────────── the derived view (both copies draw this)

export type AccessoryView = {
  kind: AccessoryKind;
  /** Presence variant (chip ring + copy). */
  variant: "default" | "sealed" | "offline";
  /** Regular placement status line. */
  line: string;
  /** Inline placement: one short word or two. */
  short: string;
  /** VoiceOver: the presence label, then what a tap does. */
  a11yLabel: string;
  a11yHint: string;
  trailing: "undo" | "chevron" | null;
  undo: UndoOffer | null;
  /** The chip's mood (stills only: two copies render at once). */
  mood: Mood;
};

type Inputs = {
  name: string;
  mood: Mood;
  items: ChatItem[];
  activeTurnId: string | null;
  undo: UndoOffer | null;
  news: News | null;
  dev: AccessoryDevState | undefined;
  /** An ask waiting in a chat other than the one on screen (core/chat/asks-by-chat.ts), with that chat's name when it has one; null for none. */
  elsewhere?: { thread: string | null; count: number; title?: string } | null;
  /** The tab in front: Tasks has its own list of what is running, so the capsule leaves Working and News to it (see `quietOn` in ./resting.ts). */
  tab?: AppId | null;
};

const needsYouFor = (name: string, need: string) => t`${name} needs you: ${need}`;
const workingFor = (name: string, doing: string) => t`${name}, working: ${doing}`;
const newsFor = (name: string, news: string) => t`${name}, ${news}`;

/** Pure: the same inputs always draw the same capsule (the two copies can never disagree). */
export function deriveAccessory({ name, mood, items, activeTurnId, undo, news, dev, tab, elsewhere }: Inputs): AccessoryView {
  const base = { undo: null, trailing: null, mood } as const;
  const rest = (): AccessoryView => restingView(name, mood);

  // dev states (headless verification): the mock words a real event would produce
  if (__DEV__ && dev) {
    switch (dev) {
      case "working":
        return {
          ...base,
          kind: "working",
          variant: "default",
          line: "Reading opentable.com…",
          short: "Working…",
          a11yLabel: `${name}, working: reading opentable.com`,
          a11yHint: "Opens Chat",
        };
      case "needs":
        return {
          ...base,
          kind: "needs",
          variant: "default",
          line: `${name} wants to book a flight · $620`,
          short: "Needs you",
          a11yLabel: `${name} needs you: book a flight for $620`,
          a11yHint: "Opens Chat",
        };
      case "news":
        return {
          ...base,
          kind: "news",
          variant: "default",
          trailing: "chevron",
          line: "Done: table for four, Fri 8 PM",
          short: "Done",
          a11yLabel: `${name}, done: table for four, Friday 8 PM`,
          a11yHint: "Opens Chat",
        };
      case "undo":
        if (undo) break; // the dev offer goes through the real Undo store (see setDev in the layout)
        return rest();
      default:
        return rest();
    }
  }

  if (undo)
    return { ...base, kind: "undo", variant: "default", trailing: "undo", undo, line: undo.label, short: undo.short, a11yLabel: undo.label, a11yHint: "" };

  // the oldest thing that waits on you (an approval, a code, a hand-over, a draft to send…): a tap goes to its card (goToNeed)
  const need = oldestNeed(items);
  const open = need?.kind === "ask" ? need.ask : undefined;
  if (open)
    return {
      ...base,
      kind: "needs",
      variant: "default",
      line: `${name} ${open.line}`,
      short: t`Needs you`,
      a11yLabel: needsYouFor(name, open.need),
      a11yHint: t`Goes to it in Chat`,
    };

  // an ask in another chat than the one on screen, off the Chat tab (on it, the dock and the sidebar's dot say where): a tap opens that chat
  if (elsewhere && tab !== "chat") {
    const line = elsewhereWords(name, elsewhere, elsewhere.title);
    return { ...base, kind: "needs", variant: "default", line, short: t`Needs you`, a11yLabel: line, a11yHint: t`Opens that chat` };
  }

  // Tasks says what is going and what is done in its own rows, and Chat is one tap away: nothing to float over its list
  const quiet = quietOn(tab);
  const active = items.find((it): it is AssistantItem => it.kind === "assistant" && it.id === activeTurnId);
  if (!quiet && active && active.trigger !== "first-run") {
    const running = [...active.steps].reverse().find((s) => s.state === "running");
    const doing = running?.label;
    const line = active.phase === "writing" ? t`Writing…` : doing ? t`${doing}…` : t`Working on it…`;
    const spoken = workingFor(name, line.replace(/…$/, ""));
    return {
      ...base,
      kind: "working",
      variant: "default",
      line,
      short: t`Working…`,
      a11yLabel: spoken,
      a11yHint: t`Opens Chat`,
    };
  }

  if (news && !quiet)
    return {
      ...base,
      kind: "news",
      variant: "default",
      trailing: "chevron",
      line: news.label,
      short: t`Done`,
      a11yLabel: newsFor(name, news.label),
      a11yHint: t`Opens Chat`,
    };

  return rest();
}

/** The ask waiting in another chat than the one on screen, with its chat's name; the same object while it reads the same. */
function useElsewhereNeed(): Inputs["elsewhere"] {
  const away = useAsksOutside();
  const title = useSideChats((s) => (away?.thread == null ? undefined : s.threads.find((t) => t.id === away.thread)?.title));
  return useMemo(() => (away === null ? null : { ...away, ...(title ? { title } : null) }), [away, title]);
}

export function useAccessoryView(): AccessoryView {
  useLanguageUpdates();
  const name = spokenName(usePresence((s) => s.snapshot.agentName));
  const mood = usePresence((s) => moodFor(s.snapshot, s.ui));
  const undo = useShell((s) => s.undo);
  const news = useShell((s) => s.news);
  const dev = useShell((s) => s.dev?.accessory);
  const tab = useShell((s) => s.tab);
  const elsewhere = useElsewhereNeed();
  // derived from the chat as it changes and kept while it reads the same: its hosts (the nav among them) don't render again with each
  // streamed draw, only when what they show changes
  return useChat(useShallow((s) => deriveAccessory({ name, mood, items: s.items, activeTurnId: s.activeTurnId, undo, news, dev, tab, elsewhere })));
}

/**
 * What the hosts draw: the live view, or while idle the last one that showed, so a capsule that is fading or collapsing away keeps its words
 * to the end instead of emptying first. Only the hosts that animate out use it; they hide on accessoryShown(useAccessoryView()).
 */
export function useHeldAccessoryView(): AccessoryView {
  const view = useAccessoryView();
  const name = spokenName(usePresence((s) => s.snapshot.agentName));
  const held = useRef<Held>({ view, name });
  held.current = heldView(held.current, view, name);
  return accessoryShown(view) ? view : held.current.view;
}

/**
 * The same, as a boolean: for the shells, which lay content out around the accessory but must not re-render on every streamed token.
 *
 * `front`: the app in front, from a shell that already has it in the render it asks in (the iPhone's system bar: nav/NativeShell.ios.tsx). That shell
 * writes the store's tab after it renders, so reading the tab back from the store drew the shell, and the whole native tab navigator under it, a second
 * time on every switch, and the accessory came or went a render late. A shell that leaves it out reads the store's.
 */
export function useAccessoryShown(front?: AppId | null): boolean {
  useLanguageUpdates();
  const name = spokenName(usePresence((s) => s.snapshot.agentName));
  const mood = usePresence((s) => moodFor(s.snapshot, s.ui));
  const undo = useShell((s) => s.undo);
  const news = useShell((s) => s.news);
  const dev = useShell((s) => s.dev?.accessory);
  const stored = useShell((s) => (front === undefined ? s.tab : null));
  const tab = front === undefined ? stored : front;
  const elsewhere = useElsewhereNeed();
  return useChat((s) => accessoryShown(deriveAccessory({ name, mood, items: s.items, activeTurnId: s.activeTurnId, undo, news, dev, tab, elsewhere })));
}

/**
 * The capsule was tapped. Needs you goes to the card that waits (./features/chat/needs.ts: Chat scrolls to it and marks it, from any tab);
 * every other state opens Chat. Never approves, never sends.
 */
export function pressAccessory(view: AccessoryView) {
  const shell = useShell.getState();
  if (Date.now() < shell.guardUntil) return;
  if (view.kind === "undo") return; // only the Undo control acts; the line itself is a label
  if (view.kind === "presence" && view.variant === "sealed") {
    // sealed: Unlock, where you are (nothing in Chat can run until the pod is open)
    void unlockPod();
    return;
  }
  if (view.kind === "news") shell.setNews(null);
  if (view.kind === "needs") {
    goToNeed({ from: shell.tab });
    return;
  }
  router.navigate("/chat");
}

// ───────────────────────────────────────── Chat badge

/** The Chat tab's badge: "1"…"9", "9+" for decisions waiting; "" (a dot) for an unseen reply; null = none. */
export function useChatBadge(): string | null {
  const dev = useShell((s) => s.dev?.badge);
  const unseen = useShell((s) => s.unseen);
  const chat = useApprovalsChat();
  const shown = useSideChats((s) => s.current);
  // Cards in any chat count, the main chat and side chats alike, so a tab other than Chat still says one waits.
  // and so do the browser tasks waiting on a hand-over: the chat's snapshot does not carry them
  const elsewhere = useSyncExternalStore(subscribeAsks(chat), () =>
    chat === undefined ? 0 : cardsWaiting({ ...chat.getSnapshot(), handoffs: handoffsNow() }, shown),
  );
  const waiting = useChat((s) => s.asks) + elsewhere;
  if (__DEV__ && dev !== undefined) return dev === "dot" ? "" : dev;
  if (waiting > 0) return waiting > 9 ? "9+" : String(waiting);
  return unseen ? "" : null;
}

/**
 * The Tasks tab's badge: "1"…"9", "9+" for the tasks in flight in any chat (running or waiting on you); null = none. Never a dot, and open
 * to-dos never count.
 */
export function useTasksBadge(): string | null {
  return useTasksInFlight();
}

// ───────────────────────────────────────── dev

/** Apply ?accessory= / ?badge= (dev builds only). Presence facts follow, so the chip's ring is truthful to the state. */
export function applyAccessoryDev(accessory: string | undefined, badge: string | undefined, ms?: number) {
  if (!__DEV__) return;
  const state = ACCESSORY_DEV_STATES.includes(accessory as AccessoryDevState) ? (accessory as AccessoryDevState) : undefined;
  if (!state && badge === undefined) return;
  useShell.getState().setDev({ accessory: state, badge });
  const mood: Mood | null =
    state === "working" ? "working" : state === "needs" ? "needsYou" : state === "sealed" ? "sealed" : state === "offline" ? "offline" : state ? "idle" : null;
  if (mood) {
    const { snapshot, ui } = snapshotForMood(mood);
    usePresence.getState().setSnapshot(snapshot);
    usePresence.getState().setUI(ui);
  }
  if (state === "undo") {
    // why 60 s by default: a headless screenshot lands well after launch; `&ms=6000` plays the real window
    useShell.getState().offerUndo({ label: "Archived 3 emails", short: "Archived", run: () => {}, ms: ms ?? 60000 });
  }
}
