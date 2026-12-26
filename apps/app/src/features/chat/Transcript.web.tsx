/**
 * Transcript (web twin): the same chat log on Legend List, without the keyboard controller (the browser
 * owns the keyboard). The composer's measured height insets the list. Following the end is the
 * native twin's (./follow.ts), except that the web has no drag phases: a scroll toward the top leaves
 * the end, and one back down into the slop returns to it.
 */

import type { LegendListRef } from "@legendapp/list/react-native";
import { type ComponentRef, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AppState, type NativeScrollEvent, type NativeSyntheticEvent, StyleSheet, useWindowDimensions, View } from "react-native";

import { leave as leavePaint, setChatAtEnd } from "@/boot/paint/link";
import { cssEase, duration, layout, useReducedMotion, useScreenFocused, useTheme } from "@/design";
import { FINE_POINTER } from "@/ui";
import { EdgeFade } from "@/ui/EdgeFade";
import { keyIsAControls } from "@/ui/keyOwner";
import { PlaceList } from "@/ui/list-place/PlaceList";
import { dockMax } from "./column";
import { COMPOSER_CLEAR, COMPOSER_FADE, COMPOSER_TOP_PAD } from "./composer-fade";
import { useListProbe } from "./dev/list-probe";
import { ExitLayer, useDrawn, useEmptyLeaving } from "./emptyLeaving";
import { scrollStart, scrollStep } from "./end-follow";
import {
  AT_END,
  aimSettled,
  endGap,
  type FollowMove,
  followMove,
  freshBelow,
  growMove,
  jumpShown,
  LIVE_TAIL_MS,
  newLastRow,
  PIN_SLOP,
  REVEAL_MS,
  revealed,
  revealOffset,
} from "./follow";
import { type ChatListHandle, SendHostContext } from "./follow-pin";
import { HeldRowsLayer } from "./HeldRowsLayer";
import { handFell, handNear, keyIsHand, pressIsScrollbar, scrollerOfWheelUp, wheelIsHand } from "./hand-on-list";
import { DRAWN_AT_TOP, rowKey } from "./held-rows";
import { hoverRow } from "./hover-row";
import { itemType, noteMeasured } from "./item-type";
import { JumpToLatest } from "./JumpToLatest";
import { JUMP_LINGER_MS, useLinger } from "./linger";
import { placeAnchor } from "./place-anchor";
import { PLACING_MAX_MS } from "./place-watch";
import { messageIdOf } from "./reply";
import { RevealRangeContext, RevealTopContext } from "./reveal";
import type { ChatItem } from "./store";
import type { TranscriptProps } from "./Transcript.types";
import { restingTop, TOP_GAP } from "./top-edge";
import { publishVisibleMessages } from "./ui/card-live";
import { useChatMax } from "./useChatColumn";
import { useComposerFade } from "./useComposerFade";

const RECEIPT_CLEAR = 24; // as on native: where a revealed receipt lands under the header
const SLIDE_MIN = 24; // pt: a list adjust smaller than this (a row measured a little off its guess) is not a row coming in
const REVEAL_CLEAR = 16; // as on native: what a revealed span keeps from the header and the composer
const JUMP_ROOM = 56; // the jump-to-latest circle (40) + its 10 pt margin + 6, above the composer
/** The composer's least room under it (pt): with no bar below (a wide window), it rests 24 above the window's edge, not 12. */
const COMPOSER_FLOOR = 24;
/** The empty state keeps this much under it at least (the main chat's short composer), and the measured composer plus EMPTY_CLEAR once that is taller: the dock is absolute here, so the clearance is the composer's own height, as on native where the composer is the column's next child. */
const EMPTY_FLOOR = 120;
const EMPTY_CLEAR = 16;
const VIEW = { itemVisiblePercentThreshold: 1 };

/** How long (ms) after the last scroll or row measure a list that stands at its end is taken as at rest there. */
const REST_QUIET_MS = 350;
/** A row measured a fraction of a point taller (Android lays text out again at a slightly different height) has not grown. */
const GROW_SLOP = 1;
/** A move that has run this long past its REVEAL_MS has lost its frames: it holds nothing off. */
const EASE_STALE_MS = REVEAL_MS * 3;

export function Transcript({
  items,
  renderItem,
  extraData,
  topInset,
  keepPlace,
  held,
  knownSize,
  startAt,
  onScrolled,
  windowed,
  onLatest,
  live = false,
  topCut,
  onPastTopCut,
  footer,
  restsAtFoot,
  waitsBelow = false,
  composer,
  bottomInset,
  onNearEndChange,
  onAwayChange,
  onVisibleIdsChange,
  listRef,
  listKey,
  empty,
  backdrop,
  onDrawn,
}: TranscriptProps) {
  const { colors, sky } = useTheme();
  const colMax = useChatMax();
  // rows are drawn once and only again when this changes: the widest column is in their style, so a window resized across it must reach them
  const listExtra = useMemo(() => ({ extraData, colMax }), [extraData, colMax]);
  // the list's rows are PAINTED (Legend's `onReady`: its containers laid out and the first scroll done, the commit they turn opaque in, not the first viewable rows,
  // which come before): the empty state may leave. A list that never says ready is shown after PLACING_MAX_MS, as on native.
  const [listShown, setListShown] = useState(false);
  if (!items.length && listShown) setListShown(false);
  // the cards in the thread draw live only while their message is on screen (./ui/card-live)
  useEffect(() => {
    publishVisibleMessages([]);
    return () => publishVisibleMessages(null);
  }, []);
  useEffect(() => {
    if (!items.length || listShown) return;
    const late = setTimeout(() => setListShown(true), PLACING_MAX_MS);
    return () => clearTimeout(late);
  }, [items.length, listShown]);
  const { phase: exit, washed } = useEmptyLeaving(items.length > 0, listShown, empty !== undefined);
  const leaving = exit !== "none";
  // the main chat's rows are on screen, nothing laid over them: the first state the web's painted chat (src/boot/paint) may leave for
  const isDrawn = items.length > 0 && listShown && !leaving;
  // the rows are on screen with nothing laid over them: told once per list, in the commit it happens in (before paint), so whatever the caller held back until now joins the same frame
  // Remote's wait layer (its layout) leaves on this: a fade with nothing drawn in it (no empty state) is not laid over the rows
  useDrawn(isDrawn || (items.length > 0 && listShown && empty === undefined), listKey, onDrawn);
  // the empty state's own top while it leaves (the screen hands a list its header's height)
  const [emptyTop, setEmptyTop] = useState(topInset);
  if (!items.length && emptyTop !== topInset) setEmptyTop(topInset);
  const [composerH, setComposerH] = useState(72);
  // the dock's real height is read before the first paint (the layout effect below), and the list is mounted only then: it is given the room it will keep under its
  // rows, and Legend List's first scroll to the end is made for that room. Mounted with the guess (72) it was re-aimed when the real height came a frame later, and each
  // aim of a list that fits its window waits for its own 100 ms fallback: a short page (a task that ended) showed nothing for 100 to 210 ms.
  const [dockMeasured, setDockMeasured] = useState(false);
  const dims = useWindowDimensions();
  const near = useRef(true);
  // the jump-to-latest circle needs a render when you leave the end (the ref alone wouldn't draw it)
  const [nearState, setNearState] = useState(true);
  // The parent's handle is this list with a pin: `held` says whether the thread follows its end, and its `scrollToEnd` does nothing when it does not, so a mover of
  // the screen (a message arriving, a card's room opening) never takes back a scroll of yours (./follow-pin.ts). This twin's own moves read the pin where they run.
  const innerRef = useRef<LegendListRef>(null);
  const list = () => innerRef.current;
  // a hand on the scrollbar or a finger on the list (./hand-on-list.ts): the follow waits until it lets go
  const hand = useRef(false);
  // when the last input of a hand on the list came (a wheel toward the top, a scroll key, a press on the scrollbar, a finger): what makes a fall of the offset the person's (./hand-on-list.ts handNear)
  const handAt = useRef<number | null>(null);
  const hasList = items.length > 0 && dockMeasured;
  useListProbe(innerRef, listKey, { top: topInset, bottom: composerH }, hasList);
  useImperativeHandle(
    listRef,
    () => {
      const inner = innerRef.current;
      if (!hasList || !inner) return null as unknown as ChatListHandle;
      const extra: Record<PropertyKey, unknown> = {
        held: () => !awayRef.current && !hand.current,
        scrollToEnd: (o?: { animated?: boolean }) => {
          if (awayRef.current || hand.current) return;
          // the screen's scroll for a message written here (instant on the web) is the eased move, not a cut of its own
          if (o?.animated === false) return aiming.current ? undefined : revealRef.current();
          inner.scrollToEnd({ animated: true });
        },
        toLatest: () => {
          setAway(false);
          inner.scrollToEnd({ animated: false });
        },
      };
      return new Proxy(inner, {
        get: (target, key) => {
          if (key in extra) return extra[key];
          const v = (target as unknown as Record<PropertyKey, unknown>)[key];
          return typeof v === "function" ? v.bind(target) : v;
        },
      }) as ChatListHandle;
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [hasList, listKey],
  );
  // following the end (the native twin's note; ./follow.ts)
  const awayRef = useRef(false);
  const [awayShown, setAwayShown] = useState(false);
  const freshRef = useRef(false);
  const [fresh, setFresh] = useState(false);
  // the last scroll event of this list: what the next is compared with (./end-follow.ts scrollStep, the rule the phone's pin keeps on its UI thread)
  const lastScroll = useRef(scrollStart(listKey));
  const setFreshBelow = (next: boolean) => {
    if (next === freshRef.current) return;
    freshRef.current = next;
    setFresh(next);
  };
  const setAway = (away: boolean) => {
    if (away === awayRef.current) return;
    awayRef.current = away;
    setAwayShown(away);
    if (!away) setFreshBelow(false);
    onAwayChange?.(away);
  };
  const setNear = (isNear: boolean) => {
    if (isNear === near.current) return;
    near.current = isNear;
    setNearState(isNear);
    onNearEndChange?.(isNear);
  };
  useEffect(() => {
    setAway(startAt !== undefined);
    lastScroll.current = scrollStart(listKey);
    setFreshBelow(startAt?.fresh === true);
    drawnRows.current = new Set();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listKey, startAt === undefined]);
  // a row added after the last one while you read further up: the dot, whether or not the list has drawn that far down (a row far below
  // is only measured once you reach it). Another chat's rows (the old last row is gone), or a window's newer page, are not new.
  const lastRow = items.at(-1)?.id;
  const seenLast = useRef(lastRow);
  useEffect(() => {
    const seen = seenLast.current;
    seenLast.current = lastRow;
    // a row added at the end of a thread that follows its end is brought up whatever size it measures (./follow.ts newLastRow): the list says nothing of a row measured as guessed
    if (
      newLastRow({ seen, last: lastRow, stillThere: items.some((row) => row.id === seen), away: awayRef.current, windowed: !!windowed, hand: hand.current }) &&
      !aiming.current
    ) {
      aimAtEnd();
    }
    if (seen === undefined || seen === lastRow || !awayRef.current || windowed) return;
    const at = items.findIndex((row) => row.id === seen);
    if (at >= 0 && at < items.length - 1) setFreshBelow(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lastRow]);
  const liveUntil = useRef(live ? Infinity : 0);
  useEffect(() => {
    liveUntil.current = live ? Infinity : Date.now() + LIVE_TAIL_MS;
  }, [live]);
  const followedKey = useRef<string | null>(null);
  // the rows this list has drawn and measured (a chat's list starts over when it comes back)
  const drawnRows = useRef(new Set<string>());
  // a row added or grown while the list follows its end: the end in the next frame, no glide (a message of yours lands in the commit that empties the
  // field, ../../app/(app)/chat: the list goes to it there)
  // The pin is asked again when the frame comes: a scroll of yours that arrives in between (its scroll event is dispatched before the frame's callbacks) has
  // taken the list, and a follow decided a moment earlier must not take it back.
  const reduced = useReducedMotion();
  const reducedRef = useRef(reduced);
  reducedRef.current = reduced;
  const reveal = useRef<number | undefined>(undefined);
  useEffect(() => () => cancelAnimationFrame(reveal.current ?? 0), []);
  // One eased move to the end, shared by everything that brings a new row up (a send, the typing dots, a reply's first line, the screen's own scroll for a message
  // of yours): it starts at the first frame the end is out of reach and aims at the end as it is in every frame, so a row measured a frame later (the dots after the
  // sent bubble) stretches the same motion and is never a step of its own. Far gaps, reduced motion and a finished move are cuts. Returns whether it runs on.
  const ease = useRef<{ from: number; began: number } | null>(null);
  // a send is aiming at the end frame by frame: the screen's own scroll for the message and a row's reveal leave the move to it
  const aiming = useRef(false);
  // the handle above is made once per list: it reaches the current reveal through this
  const revealRef = useRef<() => void>(() => undefined);
  const easeStep = (now: number): boolean => {
    const l = list();
    if (!l || awayRef.current || hand.current) {
      ease.current = null;
      return false;
    }
    const state = l.getState();
    const gap = endGap(state);
    if (gap <= AT_END && !ease.current) return false;
    if (!ease.current && !revealed({ gap, viewport: state.scrollLength, reduced })) {
      l.scrollToEnd({ animated: false });
      return false;
    }
    ease.current ??= { from: state.scroll, began: now };
    const t = Math.min(1, (now - ease.current.began) / REVEAL_MS);
    if (t >= 1) {
      ease.current = null;
      l.scrollToEnd({ animated: false });
      return false;
    }
    l.scrollToOffset({
      offset: revealOffset({ from: ease.current.from, end: Math.max(0, state.contentLength - state.scrollLength), elapsed: now - ease.current.began }),
      animated: false,
    });
    return true;
  };
  const revealEnd = () => {
    cancelAnimationFrame(reveal.current ?? 0);
    const step = (now: number) => {
      if (easeStep(now)) reveal.current = requestAnimationFrame(step);
    };
    reveal.current = requestAnimationFrame(step);
  };
  revealRef.current = revealEnd;
  // The list's own adjust for rows added at the end (Legend List scrolls the offset by their height in the layout pass, which is a cut of the whole list by one
  // frame) is shown as a slide instead: the offset lands where it must, and the rows are drawn where they were and slide to it over REVEAL_MS.
  const slideAdjusts = useCallback((node: HTMLElement | null) => {
    const kept = node as (HTMLElement & { __slideKept?: boolean }) | null;
    if (!kept?.scrollBy || kept.__slideKept) return;
    kept.__slideKept = true;
    const own = kept.scrollBy.bind(kept);
    kept.scrollBy = ((o?: ScrollToOptions | number, y?: number) => {
      (own as (a?: ScrollToOptions | number, b?: number) => void)(o, y);
      const by = typeof o === "object" ? (o.top ?? 0) : 0;
      if (by < SLIDE_MIN || awayRef.current || hand.current || reducedRef.current) return;
      kept.firstElementChild?.animate?.([{ transform: `translateY(${by}px)` }, { transform: "none" }], {
        duration: REVEAL_MS,
        easing: "cubic-bezier(0.4, 0, 0.2, 1)",
      });
    }) as typeof kept.scrollBy;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => {
    // the list answers with its scroll view, which answers with the element
    let node = list()?.getScrollableNode?.() as { getScrollableNode?: () => unknown } | null;
    for (let i = 0; i < 2 && node?.getScrollableNode; i++) node = node.getScrollableNode() as typeof node;
    if (hasList) slideAdjusts(node as unknown as HTMLElement | null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasList, listKey]);
  const follow = (move: FollowMove, smooth = false) => {
    if (move === "none") return;
    if (move === "glide" && smooth) return aiming.current ? undefined : revealEnd();
    // a size change of the row that is being brought up (its dots measured again) is the running move's to take: it aims at the end as it is
    if (ease.current && performance.now() - ease.current.began > EASE_STALE_MS) ease.current = null;
    if (ease.current || aiming.current) return;
    cancelAnimationFrame(reveal.current ?? 0);
    ease.current = null;
    requestAnimationFrame(() => {
      const l = list();
      if (!l || awayRef.current || hand.current) return;
      const state = l.getState();
      // a block that grew at once (a page a reply wrote) comes up over the reveal, not as a cut of all of it in one frame; a streaming reply's line follows at once
      if (growMove({ gap: endGap(state), viewport: state.scrollLength, reduced: reducedRef.current }) === "reveal") revealEnd();
      else l.scrollToEnd({ animated: false });
    });
  };
  // A send takes you to the end: pinned again, at the press. (Provided to the composer this transcript renders, ./follow-pin.ts SendHostContext: a send reaches the
  // list it was written in. The movers outside the transcript, the screen's scroll to the end for a message written here, a card's room opening, a reveal, ask the pin
  // through this list's handle above, as on a phone: none of them takes back a scroll of yours.)
  // aims at the end in every frame until two measures in a row agree (the content stopped changing and the list is at its end), asking the pin each time, so a scroll of yours
  // after the press is never taken back
  const aimAtEnd = () => {
    let last = Number.NaN;
    let agreed = 0;
    ease.current = null;
    aiming.current = true;
    const aim = (frame: number, now: number) => {
      if (awayRef.current || hand.current) {
        aiming.current = false;
        return;
      }
      const l = list();
      if (!l) return;
      easeStep(now);
      const state = l.getState();
      ({ agreed } = aimSettled({ last, content: state.contentLength, gap: endGap(state), agreed, frame }));
      last = state.contentLength;
      if (agreed >= 0) requestAnimationFrame((t) => aim(frame + 1, t));
      else {
        aiming.current = false;
        // settled within reach of the end (a tail of the ease): the move is over, and one left running that nothing steps again would hold every later follow off
        ease.current = null;
      }
    };
    aim(0, performance.now());
  };
  const aimRef = useRef(aimAtEnd);
  aimRef.current = aimAtEnd;
  const sendHere = useCallback(() => {
    setAway(false);
    aimRef.current();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const endMoved = ({ grew, newRow, atEnd, forceLive = false }: { grew: boolean; newRow: boolean; atEnd: boolean; forceLive?: boolean }) => {
    const l = list();
    if (!l) return;
    const gap = endGap(l.getState());
    const away = awayRef.current;
    setFreshBelow(freshBelow({ fresh: freshRef.current, away, grew }));
    const move = followMove({
      away,
      dragging: false,
      live: forceLive || Date.now() < liveUntil.current,
      gap,
      newRow,
      atEnd,
    });
    if (move === "none") setNear(gap <= PIN_SLOP);
    // a return to the tab is a cut: what arrived while it was away is not shown arriving
    follow(move, !forceLive);
  };
  // A list at its end and at rest is not away, and its end is near, whichever scroll event came last: a move toward the top a beat before the end came
  // to meet the offset (a row measured smaller than its guess) leaves the circle standing over the newest bubble, and no further event comes to clear it.
  const restTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const restQuietly = () => {
    clearTimeout(restTimer.current);
    restTimer.current = setTimeout(() => {
      const l = list();
      const state = l?.getState();
      if (!l || !state) return;
      if (endGap(state) <= AT_END) {
        setAway(false);
        setNear(true);
        return;
      }
      // a pinned list that has stopped changing short of its end (a follow that lost its frame, a row measured smaller than its guess) is carried
      // the rest of the way, so the newest message never rests under the composer. Not while you are reading above.
      if (hand.current) return restQuietly();
      if (!awayRef.current) l.scrollToEnd({ animated: false });
    }, REST_QUIET_MS);
  };
  useEffect(() => () => clearTimeout(restTimer.current), []);
  // The web's painted chat (src/boot/paint) leaves when the real chat is laid out at its newest message: a signal of its own, since first-frame's reveal can be ended
  // early by a cap, and the painted chat must never give way to rows that are not yet in place. Only the main chat: another thread's rows are not what was painted.
  const isMain = listKey === "main";
  useEffect(() => {
    if (!isMain || !isDrawn) return;
    // opened at a place in the history, not the end: what was painted is not what shows
    if (startAt !== undefined) return leavePaint("drawn");
    let frame = 0;
    const check = () => {
      const l = list();
      if (l && endGap(l.getState()) <= AT_END) return leavePaint("drawn");
      frame = requestAnimationFrame(check);
    };
    check();
    return () => cancelAnimationFrame(frame);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isMain, isDrawn]);
  // and the keeper (src/boot/paint/keeper.ts) takes its snapshot only while the main chat stands at its newest message
  const atEnd = isMain && isDrawn && startAt === undefined && nearState && !awayShown;
  useEffect(() => {
    setChatAtEnd(atEnd);
  }, [atEnd]);
  useEffect(() => () => setChatAtEnd(false), []);
  // the composer grew (a line typed, a note or a card over the field) and with it the room under the rows: a list that follows its end keeps the newest row above
  // the composer, as the native twin does. Not while you are reading above.
  const composerWas = useRef(composerH);
  useEffect(() => {
    const grew = composerH > composerWas.current + GROW_SLOP;
    composerWas.current = composerH;
    if (grew && items.length > 0 && !awayRef.current) requestAnimationFrame(() => list()?.scrollToEnd({ animated: false }));
  }, [composerH]);
  const onItemSizeChanged = ({
    size,
    previous,
    index,
    itemKey,
    itemData,
  }: {
    size: number;
    previous: number;
    index: number;
    itemKey: string;
    itemData: ChatItem;
  }) => {
    noteMeasured(itemData);
    restQuietly();
    const rows = list()?.getState().data.length ?? 0;
    // the end row, or any row growing (the live turn may sit above your queued follow-ups): rows shrinking above leave the end be
    const atEnd = index >= rows - 1;
    if (!atEnd && size <= previous + GROW_SLOP) return;
    // read further up, a row drawn for the first time (reached as you scroll, or around the place a chat came back to) is not news, however
    // much taller than its guess: no "New messages below" dot for it. A row added at the end says so by itself (`lastRow` above).
    const first = !drawnRows.current.has(itemKey);
    drawnRows.current.add(itemKey);
    if (awayRef.current && first) return;
    const newRow = atEnd && itemKey !== followedKey.current;
    if (atEnd) followedKey.current = itemKey;
    endMoved({ grew: newRow || size > previous + GROW_SLOP, newRow, atEnd });
  };
  // the tab back in front mid-stream: a pinned list stays at its end
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") requestAnimationFrame(() => endMoved({ grew: false, newRow: true, atEnd: true, forceLive: true }));
    });
    return () => sub.remove();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // a card answered from its foot settles into a receipt at its top: scroll up to it if it's above
  // the header (the native twin's note)
  const revealTop = (windowY: number) => {
    const l = list();
    const top = topInset + RECEIPT_CLEAR;
    if (!l || windowY >= top) return;
    l.scrollToOffset({ offset: Math.max(0, l.getState().scroll + windowY - top), animated: true });
  };
  // a row that grew by your hand (a draft opened to edit): its foot above the composer (the native twin's note)
  const composerRef = useRef<ComponentRef<typeof View>>(null);
  const revealRange = (top: number, bottom: number) => {
    const l = list();
    if (!l) return;
    composerRef.current?.measureInWindow((_x, composerTop) => {
      let delta = bottom > composerTop - REVEAL_CLEAR ? bottom - (composerTop - REVEAL_CLEAR) : 0;
      if (top - delta < topInset + REVEAL_CLEAR) delta = Math.max(0, top - (topInset + REVEAL_CLEAR));
      if (delta < 1) return;
      l.scrollToOffset({ offset: l.getState().scroll + delta, animated: true });
    });
  };
  // The composer's real height before the first paint: the rows' room under them is its height, and a list that found it out a frame after its rows were drawn
  // (the guess was 72) moved them all by the difference, in the frame after they first showed.
  useLayoutEffect(() => {
    const h = (composerRef.current as unknown as HTMLElement | null)?.getBoundingClientRect().height;
    if (h && Math.abs(h - composerH) > 0.5) setComposerH(h);
    setDockMeasured(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // a desktop's keys go to the message field, as in Messages: on arrival, and typing anywhere in Chat
  const screenFocused = useScreenFocused();
  useEffect(() => {
    if (!screenFocused || !FINE_POINTER) return;
    const field = () => (composerRef.current as unknown as HTMLElement | null)?.querySelector("textarea");
    const f = requestAnimationFrame(() => {
      if (document.activeElement === document.body) field()?.focus({ preventScroll: true });
    });
    // focus moves during keydown, so the key itself lands in the field
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.metaKey || e.ctrlKey || e.altKey || e.key.length !== 1) return;
      // a dialog, a menu or the chats panel has the keys (each carries aria-modal); so does your Sylo's panel
      if (document.querySelector('[aria-modal="true"]')) return;
      const a = document.activeElement as HTMLElement | null;
      const away = !!a && a !== document.body;
      if (away && a.closest(".yp")) return;
      // a field keeps what is typed in it, and Space presses a focused link or button (ui/keyOwner)
      if (away && keyIsAControls(e)) return;
      // …and so does anything else that can take the focus (a row), as before
      if (away && e.key === " " && a.tabIndex >= 0) return;
      field()?.focus({ preventScroll: true });
    };
    window.addEventListener("keydown", onKey);
    return () => {
      cancelAnimationFrame(f);
      window.removeEventListener("keydown", onKey);
    };
  }, [screenFocused]);
  // The web's twin of a finger landing (a phone's onScrollBeginDrag): one input path for a hand on the list (./hand-on-list.ts). A wheel toward the top, a scroll key
  // and a press on the list's scrollbar break the pin in their own event, ahead of any follow in the same frame; a finger on the list or the scrollbar holds the
  // follow until it lets go. Later events are scrollStep's below; the input only tells it whether a hand is near (handNear), and reaching the end brings the pin back as ever.
  useEffect(() => {
    const node = () => list()?.getScrollableNode?.() as HTMLElement | null | undefined;
    const onWheel = (e: WheelEvent) => {
      const n = node();
      if (!n || !(e.target instanceof Node) || !n.contains(e.target)) return;
      // the rows slide under a pointer at rest while the wheel turns: their actions wait for it to rest or the pointer to move (./hover-row.ts)
      if (FINE_POINTER) hoverRow.wheel();
      // any wheel over the list is a hand near, a slow glide's notches (under HAND_MIN_DY) included: they move the list though they break nothing by themselves
      handAt.current = Date.now();
      const scroller = scrollerOfWheelUp(e.target as HTMLElement, n, (el) => getComputedStyle(el as unknown as Element).overflowY);
      if (wheelIsHand(e, scroller, n)) setAway(true);
    };
    const onKey = (e: KeyboardEvent) => {
      const n = node();
      const t = e.target instanceof HTMLElement ? e.target : null;
      const editable = !!t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
      const inListOrPage = !!n && (t === null || t === document.body || n.contains(t));
      if (keyIsHand(e, { editable, inListOrPage }) && n && n.scrollTop > 0) {
        handAt.current = Date.now();
        setAway(true);
      }
    };
    // a move of the pointer itself (a scroll moves the rows, not the pointer: the place it reports is the same) or a press points at what it is over
    let at = { x: -1, y: -1 };
    const onPointerMove = (e: PointerEvent) => {
      if (e.clientX === at.x && e.clientY === at.y) return;
      at = { x: e.clientX, y: e.clientY };
      hoverRow.moved();
    };
    const onPointerDown = (e: PointerEvent) => {
      hoverRow.moved();
      const n = node();
      if (!n) return;
      const r = n.getBoundingClientRect();
      if (pressIsScrollbar({ targetIsList: e.target === n, clientX: e.clientX }, { left: r.left, right: r.right, clientWidth: n.clientWidth })) {
        hand.current = true;
        handAt.current = Date.now();
      }
    };
    const onTouchStart = (e: TouchEvent) => {
      const n = node();
      if (n && e.target instanceof Node && n.contains(e.target)) hand.current = true;
    };
    // a drag goes on after the browser has cancelled its pointer (a pan takes the touch), so the moves of the finger keep the hand near
    const onTouchMove = (e: TouchEvent) => {
      const n = node();
      if (n && e.target instanceof Node && n.contains(e.target)) handAt.current = Date.now();
    };
    // a glide goes on after the hand lets go: the window of handNear starts again at the lift
    const lift = () => {
      if (hand.current) handAt.current = Date.now();
      hand.current = false;
    };
    window.addEventListener("wheel", onWheel, { passive: true, capture: true });
    window.addEventListener("keydown", onKey, { capture: true });
    window.addEventListener("pointerdown", onPointerDown, { capture: true });
    if (FINE_POINTER) window.addEventListener("pointermove", onPointerMove, { passive: true, capture: true });
    window.addEventListener("touchstart", onTouchStart, { passive: true, capture: true });
    window.addEventListener("touchmove", onTouchMove, { passive: true, capture: true });
    window.addEventListener("pointerup", lift, { capture: true });
    window.addEventListener("pointercancel", lift, { capture: true });
    window.addEventListener("touchend", lift, { capture: true });
    window.addEventListener("touchcancel", lift, { capture: true });
    return () => {
      hoverRow.moved();
      window.removeEventListener("pointermove", onPointerMove, { capture: true });
      window.removeEventListener("wheel", onWheel, { capture: true });
      window.removeEventListener("keydown", onKey, { capture: true });
      window.removeEventListener("pointerdown", onPointerDown, { capture: true });
      window.removeEventListener("touchstart", onTouchStart, { capture: true });
      window.removeEventListener("touchmove", onTouchMove, { capture: true });
      window.removeEventListener("pointerup", lift, { capture: true });
      window.removeEventListener("pointercancel", lift, { capture: true });
      window.removeEventListener("touchend", lift, { capture: true });
      window.removeEventListener("touchcancel", lift, { capture: true });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const pastCut = useRef(false);
  // how much of the composer's fade is drawn: only while content is scrolled under it (./composer-fade.ts)
  const { progress: fadeProgress, follow: followFade } = useComposerFade();
  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, layoutMeasurement, contentSize } = e.nativeEvent;
    const past = topCut !== undefined && contentOffset.y > TOP_GAP + topCut;
    if (past !== pastCut.current) {
      pastCut.current = past;
      onPastTopCut?.(past);
    }
    const gap = endGap({ contentLength: contentSize.height, scrollLength: layoutMeasurement.height, scroll: contentOffset.y });
    followFade(gap);
    restQuietly();
    // the same rule as the phone's pin (./end-follow.ts scrollStep): the offset fell from where it last held and the end moved away, whoever's hands (with a hand near, or with the end unmoved). The
    // browser's own corrections cannot make it (the offset clamping to a shorter content falls with the gap; rows above measured again fall with the content),
    // and the app's own moves on the web only go to the end. Coming back down into the end's reach (PIN_SLOP) follows again. With no hand near (./hand-on-list.ts handNear),
    // a fall that comes with the end moving is the browser's clamp and a reply's growth in one event (the composer shorter as the first lines land), not a scroll up.
    const step = scrollStep({ pinned: !awayRef.current, touch: 0 }, lastScroll.current, listKey, {
      y: contentOffset.y,
      gap,
      at: Date.now(),
      back: PIN_SLOP,
      person: handNear(hand.current, handAt.current, Date.now()),
    });
    // a hand on the scrollbar or a finger on the list (./hand-on-list.ts): a fall of any size is the person's
    const handBroke = handFell(hand.current, lastScroll.current, { y: contentOffset.y, gap });
    lastScroll.current = step.memory;
    setAway(!step.pin.pinned || handBroke);
    setNear(gap <= PIN_SLOP);
    onScrolled?.();
  };
  // pinned but short of the end (a row that has just landed, the frames the list takes to follow it) is no reason for the circle: it must not flash over
  // the bubble it is following. Away, it shows at once.
  const jumpWanted = jumpShown({ gap: nearState ? 0 : PIN_SLOP + 1, away: awayShown, live, hasRows: items.length > 0 });
  const lingered = useLinger(jumpWanted && !awayShown, JUMP_LINGER_MS);
  return (
    <View style={styles.fill}>
      {!items.length || (leaving && washed) ? (
        <ExitLayer fading={exit === "fading"} style={StyleSheet.absoluteFill} pointerEvents="none">
          {backdrop}
        </ExitLayer>
      ) : null}
      {hasList ? (
        <RevealTopContext value={revealTop}>
          <RevealRangeContext value={revealRange}>
            <PlaceList
              key={listKey}
              ref={innerRef}
              // turns differ in kind and hold their own state (a card's pick, a ledger left open): never reused
              recycleItems={false}
              {...(restsAtFoot ? { alignItemsAtEnd: true } : null)}
              data={items}
              extraData={listExtra}
              // the first row's key is its own (./held-rows.ts): a page landing above it makes it a row measured anew
              keyExtractor={rowKey}
              renderItem={({ item, index }) => <View style={[styles.column, { maxWidth: colMax }]}>{renderItem(item, index)}</View>}
              // what waits on you, after the last row in the rows' column (./asks/ChatAsks.tsx)
              // a card there settling into its receipt shortens the list without a scroll of its own: the end is read again once it rests, so a list at
              // its end stays pinned and the jump circle never stands over a receipt
              ListFooterComponent={
                footer ? (
                  <View style={[styles.column, styles.end, { maxWidth: colMax }]} onLayout={restQuietly}>
                    {footer}
                  </View>
                ) : undefined
              }
              estimatedItemSize={120}
              // the list's size is known before it is laid out (the window's, the column's width): its first render draws its rows, where it would wait a frame or two
              // to be measured and show nothing meanwhile
              estimatedListSize={{ height: dims.height, width: Math.min(dims.width, colMax ?? dims.width) }}
              // rows are estimated from the measured ones of their kind and length (./item-type.ts)
              getItemType={itemType}
              // a row read from further back comes with the height it was measured at off screen (./held-rows.ts)
              getFixedItemSize={knownSize}
              // its first rows always drawn, so a page landing above finds them measured (./held-rows.ts)
              alwaysRender={DRAWN_AT_TOP}
              // why paddingLeft/Right, not paddingHorizontal: on web Legend List spreads this style onto a
              // DOM element, where React Native shorthands aren't CSS and are silently dropped (no gutter)
              contentContainerStyle={{
                paddingTop: restingTop(topInset),
                paddingLeft: layout.gutter.compact,
                paddingRight: layout.gutter.compact,
                paddingBottom: composerH + COMPOSER_CLEAR,
              }}
              // rows measured or read above what is read do not move it, whenever the reader is away from the end (./place-anchor.ts)
              maintainVisibleContentPosition={placeAnchor({ away: awayShown, keepPlace })}
              initialScrollIndex={startAt === undefined ? undefined : { index: startAt.index, viewOffset: startAt.offset }}
              initialScrollAtEnd={startAt === undefined}
              onScroll={onScroll}
              onItemSizeChanged={onItemSizeChanged}
              viewabilityConfig={VIEW}
              onViewableItemsChanged={({ viewableItems }) => {
                publishVisibleMessages(viewableItems.map((v) => messageIdOf(v.item as ChatItem)));
                onVisibleIdsChange?.(viewableItems.map((v) => (v.item as ChatItem).id));
              }}
              onReady={() => setListShown(true)}
              scrollEventThrottle={32}
              // a thin thumb on a clear track: the classic bar's grey gutter ran the window's height under the header and composer
              // isolated: a row with a reaction's chip stands over its neighbours (./cell-overflow.web.ts), and must stay under the header and composer
              style={[
                styles.fill,
                {
                  isolation: "isolate",
                  overflowAnchor: "none",
                } as object,
              ]}
            />
            <HeldRowsLayer held={held} />
          </RevealRangeContext>
        </RevealTopContext>
      ) : null}
      {/* its own slot, so the same views fade out over the list as your first message arrives (native's note) */}
      {!items.length || leaving ? (
        <ExitLayer fading={exit === "fading"} pointerEvents={leaving ? "none" : "auto"} style={!items.length ? styles.fill : StyleSheet.absoluteFill}>
          <View style={[styles.fill, styles.emptyBox, { paddingTop: emptyTop, paddingBottom: Math.max(EMPTY_FLOOR, composerH + EMPTY_CLEAR) }]}>{empty}</View>
        </ExitLayer>
      ) : null}
      <View
        ref={composerRef}
        style={[styles.composerDock, { paddingBottom: Math.max(bottomInset, COMPOSER_FLOOR), maxWidth: dockMax(colMax) }]}
        onLayout={(e) => setComposerH(e.nativeEvent.layout.height)}
      >
        {/* prose fades out above the composer, as on native: the ramp ends on the capsule's top, and the page under the capsule is solid (clear when empty, so the wash beneath stays under the glass) */}
        {/* on the sky or a picture the page's colour is no colour at all: the fade and the ground under the capsule are the sky or the picture itself
            (ui/EdgeFade draws it when given no colour), as on native, or the list showed through under the capsule with a hard cut above it */}
        <EdgeFade
          edge="bottom"
          color={sky ? undefined : colors.bg.canvas}
          progress={items.length > 0 ? fadeProgress : undefined}
          shown={false}
          style={styles.fade}
        />
        {sky ? <EdgeFade edge="bottom" solid shown={items.length > 0} style={styles.under} /> : null}
        <View
          pointerEvents="none"
          style={[
            styles.under,
            {
              backgroundColor: colors.bg.canvas,
              opacity: items.length ? 1 : 0,
              transitionProperty: "opacity",
              transitionDuration: duration.quick,
              transitionTimingFunction: cssEase.out,
            } as object,
          ]}
        />
        <View style={styles.jump} pointerEvents="box-none">
          <JumpToLatest
            visible={!!windowed || (jumpWanted && (awayShown || lingered))}
            fresh={fresh || waitsBelow}
            onPress={() => {
              if (windowed && onLatest) return onLatest();
              // you asked for the end: pinned again, and taken there at once (a glide over a long thread is rows drawn and measured on the way, and the end moves under it)
              setAway(false);
              list()?.scrollToEnd({ animated: false });
            }}
          />
        </View>
        <SendHostContext value={sendHere}>{composer}</SendHostContext>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  column: { width: "100%", alignSelf: "center" },
  // the list wraps its footer in a plain <div>, where alignSelf does nothing: auto margins centre it under the rows
  end: { marginHorizontal: "auto" },
  emptyBox: { justifyContent: "center" },
  // why marginHorizontal auto: an absolute box with start/end 0 and a maxWidth sits at the start edge; auto margins centre it (wide windows, beside the rail)
  // the capsule's edges line up with the bubbles and cards above it (the 16 pt gutter, as on native)
  // why start/end 0: an absolute box sits on the dock's padding edge, so it already spans the gutter; pushing it out by the gutter widened the page by 16 px on a phone
  fade: { position: "absolute", top: -COMPOSER_FADE, height: COMPOSER_FADE, start: 0, end: 0 },
  under: { position: "absolute", top: 0, bottom: 0, start: 0, end: 0 },
  jump: { position: "absolute", top: -JUMP_ROOM, height: JUMP_ROOM, start: 0, end: 0, alignItems: "center", justifyContent: "flex-end" },
  composerDock: {
    position: "absolute",
    start: 0,
    end: 0,
    bottom: 0,
    paddingHorizontal: layout.gutter.compact,
    paddingTop: COMPOSER_TOP_PAD,
    alignSelf: "center",
    width: "100%",
    marginHorizontal: "auto",
  },
});
