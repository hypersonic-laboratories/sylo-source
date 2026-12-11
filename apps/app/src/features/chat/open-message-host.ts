/**
 * Chat's side of opening a message (./open-message.ts): takes the target once Chat is on screen, puts the chat it names on screen, then either
 * scrolls to the message and marks it (it is among the rows this device holds), or reads the page around it (it is older). Used by the Chat route:
 *
 *   const open = useOpenMessageHost({ listRef, items, synced, thread, focused })   // open.page: what ./OpenMessagePage.tsx draws, or null
 */
import type { LegendListRef } from "@legendapp/list/react-native";
import { router } from "expo-router";
import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import { Platform } from "react-native";

import { useReducedMotion } from "@/design";
import { useSideChats } from "@/features/sidechats/store";
import { setMessageLinkOpener } from "@/fx/message-link";
import type { AppId } from "@/nav/tabs";
import { liveChat } from "./live-chat";
import { cardTarget } from "./need-find";
import { openMessage } from "./open-message";
import { chatWaitMs, type Placed, type Placing, placeChat } from "./open-message-chat";
import { hasQuote, placeTarget } from "./open-message-find";
import { clearMark, revealCard, startMark } from "./open-message-mark";
import { type PageState, pageFrom, stateOfRead } from "./open-message-page";
import { type AroundRead, aroundIsPretended, readAround } from "./open-message-reader";
import { type MessageTarget, useOpenMessage } from "./open-message-store";
import { afterSyncWait, waitForOpen } from "./open-message-wait";
import { splitReply } from "./reply";
import { signinHomeOf } from "./signin-tap";
import { type ChatItem, useChat } from "./store";

/** How long a chat that hasn't caught up with its history is waited for before the message is read in place. */
export const SYNC_WAIT_MS = 3000;
/**
 * How long a read of the message in place goes on before the loading page is drawn over the chat. A tap should land on the message, so a read
 * that is about to answer (the connection coming up as the app returns to the front) shows nothing in between.
 */
export const LOADING_SHOWS_AFTER_MS = 2500;
/** How long the rows of a window just read are waited for before the message is read in place. */
const WINDOW_DRAW_MS = 2000;
/** A side chat's rows arrive a beat after it comes on screen: the message is looked for after this. */
const SWITCH_SETTLE_MS = 150;
/** How far under the header the message's top rests when it is scrolled to: room for the lines before it to show. */
const REST_BELOW = 120;
/** When the message is aimed at again, once the rows around it have been drawn and measured. */
const SETTLE_MS = 120;
/** When it is aimed at for the last time, and marked. */
const LAND_MS = 380;
/**
 * When it is aimed at again: a long jump unmounts the rows it passed, and on the web an unmounting row's exit animation puts the scroll back
 * where it was when the jump began (reanimated's layout-animation restore), a few hundred ms after the jump.
 */
const RESTORE_MS = [650, 1200] as const;
/** When a card is brought into view: this long after the row's last aim. */
const REVEAL_AFTER_MS = 120;

/** A tap that named no chat, aimed at the sign-in found for it: its chat (the main chat names none), and the card to find in it. */
function homed(target: MessageTarget, home: ReturnType<typeof signinHomeOf>): MessageTarget {
  if (home === undefined) return target;
  return { ...target, ...(home.thread === null ? null : { thread: home.thread }), card: { id: home.id } };
}

export type OpenedPage = { readonly target: MessageTarget; readonly state: PageState };

export function useOpenMessageHost({
  listRef,
  items,
  synced,
  thread,
  focused,
  topInset,
  onOpenImport,
}: {
  listRef: RefObject<LegendListRef | null>;
  items: readonly ChatItem[];
  synced: boolean;
  /** The side chat on screen; null for the main chat. */
  thread: string | null;
  focused: boolean;
  /** Height of the floating header: the list's rows start below it. */
  topInset: number;
  /** The seam for the import screen: told the source of an import message that was opened, after the chat scrolled to it. */
  onOpenImport?: (source: string) => void;
}) {
  const reduced = useReducedMotion();
  // A link in a reply to an older message (`sylo://message/41`, from `sylo note search`) opens it as any other way of opening a message does.
  useEffect(() => {
    setMessageLinkOpener((link) => openMessage(link));
    return () => setMessageLinkOpener(undefined);
  }, []);
  const asked = useOpenMessage((s) => s.target);
  const [goal, setGoal] = useState<MessageTarget | null>(null);
  const [waited, setWaited] = useState(false);
  const [settled, setSettled] = useState(true);
  /** A tap's chat is not listed yet (a cold start, before the first sync): it is waited for, with the chat as it is on screen. */
  const [waitingChat, setWaitingChat] = useState(false);
  const chatWait = useRef<Placing | null>(null);
  /** The wait for the sync of a tap that names no chat (`signinHomeOf`); stops it. */
  const homing = useRef<(() => void) | null>(null);
  const [page, setPage] = useState<OpenedPage | null>(null);
  /** The tab the ask came from, when not Chat: the page's Back returns there instead of stopping on Chat. */
  const [cameFrom, setCameFrom] = useState<AppId | null>(null);
  const read = useRef<AroundRead | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  const later = (run: () => void, after: number) => {
    timers.current.push(setTimeout(run, after));
  };

  const ask = useCallback((target: MessageTarget) => {
    read.current?.cancel();
    setPage({ target, state: { kind: "loading" } });
    const mine = readAround(target);
    read.current = mine;
    void mine.answer.then((answer) => {
      if (read.current !== mine) return;
      setPage({ target, state: pageFrom(answer, target.seq) });
    });
  }, []);

  // a message older than the rows held: its thread shows the messages around it in place of its live end, and the chat scrolls to it from there
  // (client protocol, rules 387 to 395); only a chat with no connection of its own (the sample data) reads it in a sheet
  const tried = useRef(new Set<number>());
  /** Which read of an older message is the one the person is waiting on: a later ask, or closing the page, lets an earlier one go. */
  const opening = useRef(0);
  /** The message whose window has been read: its rows are drawn a frame after, and until then it is not among the rows. */
  const windowed = useRef<number | null>(null);
  const openOlder = useCallback(
    (target: MessageTarget) => {
      const chat = liveChat()?.chat;
      if (chat === undefined || aroundIsPretended() || tried.current.has(target.seq)) return ask(target);
      tried.current.add(target.seq);
      const mine = ++opening.current;
      const readIt = () => chat.readHistory({ kind: "window", seq: target.seq, ...(target.thread === undefined ? null : { thread: target.thread }) });
      void readIt()
        .then(async (first) => {
          // a tap as the app comes back to the front finds the connection still being made: the read waits for it instead of giving up as offline
          if (first !== "offline") return first;
          if (opening.current !== mine) return first;
          later(() => {
            if (opening.current === mine) setPage((now) => now ?? { target, state: { kind: "loading" } });
          }, LOADING_SHOWS_AFTER_MS);
          return (await waitForOpen(chat)) ? readIt() : first;
        })
        .then((result) => {
          if (opening.current !== mine) return;
          if (result === "added") {
            setPage(null);
            windowed.current = target.seq;
            setGoal(target);
          } else setPage({ target, state: stateOfRead(result) });
        });
    },
    [ask],
  );

  const close = useCallback(() => {
    opening.current++;
    chatWait.current?.cancel();
    chatWait.current = null;
    setWaitingChat(false);
    read.current?.cancel();
    read.current = null;
    setPage(null);
  }, []);

  // where the ask goes: the chat it names first, then the message or card in it
  const land = (target: MessageTarget) => {
    const named = target.thread ?? null;
    if (named === thread) {
      setSettled(true);
      setGoal(target);
      return;
    }
    // another chat first. A chat that isn't listed yet (a tap that started the app is heard before the first sync lists the side chat) is waited
    // for, a bounded while, with a quiet loading state; only when it is still unknown does a card fall back to the main chat and a message to
    // being read in place. This is the one place every notification tap goes through, whatever the card.
    const arrive = (placed: Placed) => {
      if (placed === "none") return ask(target);
      setSettled(false);
      later(() => setSettled(true), SWITCH_SETTLE_MS);
      const { thread: _unlisted, ...inMain } = target;
      setGoal(placed === "main" ? inMain : target);
    };
    const placing = placeChat(useSideChats, target, chatWaitMs(useChat.getState().drewSynced));
    if (placing.now === "side") return arrive("side");
    chatWait.current = placing;
    setWaitingChat(true);
    void placing.later.then((placed) => {
      if (chatWait.current !== placing) return;
      chatWait.current = null;
      setWaitingChat(false);
      arrive(placed);
    });
  };

  // the ask, taken once, when Chat is the screen in front
  useEffect(() => {
    if (asked === null || !focused) return;
    const from = useOpenMessage.getState().from;
    const target = useOpenMessage.getState().take();
    if (target === null) return;
    setCameFrom(from);
    close();
    clearMark();
    setWaited(false);
    // an opening starts from the live end: a window left from an earlier one is let go
    tried.current.clear();
    windowed.current = null;
    liveChat()?.chat.closeHistoryWindow();
    homing.current?.();
    homing.current = null;
    // a tap that names no chat and no card (an iOS notification is one fixed alert) while a sign-in waits lands on the chat that holds it, once this device has it
    const signinHome = () => {
      const snapshot = liveChat()?.chat.getSnapshot();
      return snapshot === undefined ? undefined : signinHomeOf(snapshot, useSideChats.getState().current);
    };
    const nameless = target.card !== undefined && target.card.id === undefined && target.thread === undefined;
    const home = nameless ? signinHome() : undefined;
    if (nameless && home === undefined && !useChat.getState().drewSynced) {
      homing.current = afterSyncWait(liveChat()?.chat, SYNC_WAIT_MS, () => {
        homing.current = null;
        const found = signinHome();
        land(homed(target, found));
      });
      return;
    }
    land(homed(target, home));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [asked, focused]);

  // not caught up with the history yet: waited for a while, then asked for in place
  useEffect(() => {
    if (goal === null || synced) return;
    return afterSyncWait(liveChat()?.chat, SYNC_WAIT_MS, () => setWaited(true));
  }, [goal, synced]);

  // the window's rows never drawn: the message is read in place instead
  useEffect(() => {
    if (goal === null || windowed.current !== goal.seq) return;
    const timer = setTimeout(() => {
      if (windowed.current !== goal.seq) return;
      windowed.current = null;
      setGoal(null);
      ask(goal);
    }, WINDOW_DRAW_MS);
    return () => clearTimeout(timer);
  }, [goal, ask]);

  // the message, once the chat it names is on screen
  useEffect(() => {
    if (goal === null || !settled || (goal.thread ?? null) !== thread) return;
    // a card (a tap on the notification of an ask) is found among the rows by its ask, and then opened as "Needs you" opens it (./needs.ts)
    const found = goal.card === undefined ? goal : cardTarget(items, goal, synced || waited);
    if (found === "wait") return;
    if (found === null) return setGoal(null);
    const target = found;
    const where = placeTarget(items, target, synced || waited);
    if (where.place === "wait" || (where.place === "older" && windowed.current === target.seq)) return;
    windowed.current = null;
    setGoal(null);
    if (where.place === "older") return openOlder(target);
    const row = items[where.index];
    if (row === undefined) return;
    const aim = () => {
      // the list adds its own top room (the header's height) to a row's place: the row's top rests REST_BELOW under the header
      listRef.current?.scrollToIndex({ index: where.index, viewOffset: topInset + REST_BELOW, viewPosition: 0, animated: false });
    };
    // a jump, not a scroll: the rows the list would pass over are only estimated until they are drawn, and an animated scroll lands where the
    // estimates said. Jumped to, the rows around the message are drawn and measured, so it is aimed again (twice) from what they measured
    aim();
    later(aim, SETTLE_MS);
    later(() => {
      aim();
      const words = row.kind === "user" ? splitReply(row.text).body : "";
      startMark(target.mark ?? row.id, hasQuote(words, target.quote) ? target.quote : undefined, reduced);
      if (row.kind === "user" && row.importSource !== undefined) onOpenImport?.(row.importSource);
    }, LAND_MS);
    // a card (a status that points at an ask) is brought into view once the row has settled: its foot is below the screen when the row is tall. On
    // the phones the list keeps the place it was jumped to; the web's restore is aimed at again first (RESTORE_MS), and the card comes after it
    const card = target.mark;
    if (card !== undefined) {
      const after = Platform.OS === "web" ? RESTORE_MS[RESTORE_MS.length - 1] + REVEAL_AFTER_MS : LAND_MS + REVEAL_AFTER_MS;
      if (Platform.OS === "web") for (const t of RESTORE_MS) later(aim, t);
      later(() => revealCard(card), after);
    } else for (const after of RESTORE_MS) later(aim, after);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goal, items, synced, waited, settled, thread]);

  useEffect(
    () => () => {
      homing.current?.();
      chatWait.current?.cancel();
      for (const timer of timers.current) clearTimeout(timer);
      read.current?.cancel();
      clearMark();
    },
    [],
  );

  const retry = () => {
    if (page === null) return;
    // a read the thread itself made is made again; a sheet's own is read again in the sheet
    if (liveChat() === null || aroundIsPretended()) return ask(page.target);
    const { target } = page;
    tried.current.delete(target.seq);
    windowed.current = null;
    setPage(null);
    setGoal(target);
  };
  /** Android's Back on the page: closes it, and where the ask came from another tab, goes back to that tab's screen. */
  const back = useCallback(() => {
    close();
    if (cameFrom !== null) {
      setCameFrom(null);
      router.back();
    }
  }, [close, cameFrom]);
  return { page, close, back, retry: page === null ? undefined : retry, placing: goal !== null || waitingChat };
}
