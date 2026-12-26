/**
 * Transcript (native): Legend List v3, bottom-anchored WITHOUT inversion, inside keyboard-controller's
 * KeyboardChatScrollView (`KeyboardAwareLegendList`), with the composer the last child of the chat column (./KeyboardColumn.tsx): the column's bottom edge rises with the keyboard, so the list above the
 * composer is shortened in the same layout pass and nothing can sit over the rows.
 *
 * - A chat log: the list ends at the last message, and nothing is kept below it. What you send lands at the end, and the chat brings the list
 *   there; Sylo's reply grows under it.
 * - Following the end (./follow.ts): pinned at the end (within 80 pt), a reply that grows past the composer carries the list with it, word by
 *   word, and a new row at the end glides up; scrolled up to read, nothing moves under you. Your drags decide which, where they come to rest; a
 *   finger on the list pauses the follow. The keyboard opening or closing, and the app coming back from the background, leave a pinned list at
 *   its end.
 *   When the end is out of view, a glass "jump to latest" circle appears above the composer, with a
 *   dot once something new has come in below.
 * - The keyboard only lifts content when you're at the end, so reading history stays put.
 * - The room under the last row is a 16 pt gap: the composer (which grows to 6 lines) and the keyboard shorten the list itself, so a growing field never
 *   covers the last line. A short canvas fade at the list's foot keeps prose from reading through the glass edge.
 * - A field inside a card (a code, a security code, a sign-in, a draft you edit) is kept in view
 *   while you type into it: the list lifts only when you're at its end, so a field higher up could
 *   sit under the header, or under the composer and keyboard. Once the keyboard settles (or focus
 *   moves to another field while it's up), the list scrolls just enough to show the field whole,
 *   16 pt clear of both. The composer's own field is never chased (it rides the keyboard).
 * - Still while Chat isn't the screen in front (the live browser, a document, Your Sylo over it):
 *   a keyboard raised there would otherwise scroll this hidden list (./useKeyboardRide.ts).
 *
 * Web twin: Transcript.web.tsx (plain Legend List, no keyboard controller).
 */
import { KeyboardAwareLegendList } from "@legendapp/list/keyboard";
import type { LegendListRef } from "@legendapp/list/react-native";
import {
  type ComponentProps,
  type ComponentRef,
  forwardRef,
  use,
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AppState,
  findNodeHandle,
  type LayoutChangeEvent,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  PixelRatio,
  Platform,
  type ScrollViewProps,
  StyleSheet,
  View,
} from "react-native";
import { useKeyboardHandler, useReanimatedFocusedInput, useReanimatedKeyboardAnimation } from "react-native-keyboard-controller";
import Animated, { useAnimatedProps, useAnimatedReaction, useAnimatedRef } from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { firstFrame } from "@/core/chat/first-frame";
import { layout, useTheme } from "@/design";
import { useReducedMotion, useScreenFocused } from "@/design/useReducedMotion";
import { useBarInset } from "@/nav/barInset";
import { EdgeFade } from "@/ui/EdgeFade";
import { type PlaceHandle, type PlaceKeeperOptions, usePlaceKeeper } from "@/ui/list-place/usePlaceKeeper";
import { useScrollKeys } from "@/ui/scroll-keys/useScrollKeys";
import { offsetAtContentLayout } from "../../../modules/sylo-scroll";
import { CHIPS_OMEGA, chipsStepPt, isChipsRow } from "./chips-row";
import { dockMax } from "./column";
import { COMPOSER_CLEAR, COMPOSER_TOP_PAD, composerUnder, phoneFade } from "./composer-fade";
import { composerStep } from "./composer-size";
import { useListProbe } from "./dev/list-probe";
import { ExitLayer, useDrawn, useEmptyLeaving } from "./emptyLeaving";
import {
  AWAY_OMEGA,
  CLEAR_SLOP,
  COLLAPSE_WAIT_MS,
  closeChecked,
  collapseSeen,
  endTarget,
  moveRoute,
  newRowsUnsized,
  noWrites,
  REST_QUIET_MS,
  replyLine,
  restStep,
  SEND_OMEGA,
  scrollStart,
  WINDOW_MAX_MS,
  WINDOW_QUIET_MS,
} from "./end-follow";
import { FollowCommit } from "./FollowCommit";
import { syncFocusedLayout } from "./focus-sync";
import { AT_END, arrivedBelow, type FollowMove, followMove, freshBelow, endGap as gapOf, jumpShown, LIVE_TAIL_MS, newLastRow, PIN_SLOP } from "./follow";
import { type ChatListHandle, SendHostContext } from "./follow-pin";
import { HeldRowsLayer } from "./HeldRowsLayer";
import { DRAWN_AT_TOP, forgetRowSizes, rowKey } from "./held-rows";
import { forgetMeasured, itemType, noteMeasured } from "./item-type";
import { JumpToLatest } from "./JumpToLatest";
import { KeyboardColumn, useComposerPad } from "./KeyboardColumn";
import { NO_KEYBOARD_OFFSET } from "./keyboard-room";
import { placeAnchor } from "./place-anchor";
import { newPlacing, nextAim, PLACE_TIMING, PLACING_MAX_MS, resetPlacing, watchPlace } from "./place-watch";
import { messageIdOf } from "./reply";
import { aimAt } from "./retain-place";
import { RevealRangeContext, RevealTopContext } from "./reveal";
import { shiftToReveal } from "./reveal-range";
import { touchesOutsideSelection } from "./SelectableWords";
import { SwipeReplyGroup } from "./SwipeReply";
import { mover, PROBE, probe } from "./send-probe";
import type { ChatItem } from "./store";
import type { TranscriptProps } from "./Transcript.types";
import { useThreadStore } from "./thread-scope";
import { restingTop, TOP_GAP } from "./top-edge";
import { publishVisibleMessages } from "./ui/card-live";
import { useChatMax } from "./useChatColumn";
import { useComposerFade } from "./useComposerFade";
import { FollowScrollContext, followerHeld, followerState, useEndFollower, usePinLatch } from "./useEndFollower";
import { useKeyboardRide } from "./useKeyboardRide";
import { useListViewport } from "./useListViewport";
import { useRemeasureOnHintsGone } from "./useRemeasureOnHintsGone";

const VIEW = { itemVisiblePercentThreshold: 1 };
/** The most frames a new last row is waited for before the thread follows it anyway (its room reaches the list's totals within a few). */
const ARRIVAL_WAIT_FRAMES = 12;
/** Every height this chat remembered was measured at the old layout (a text size, a width): the list is about to measure its rows again (usePlaceKeeper). */
const forgetHeights = () => {
  forgetRowSizes();
  forgetMeasured();
};
const COMPOSER_GAP = 8; // pt between the composer and the keyboard
// How far past the screen's edge rows are kept drawn (Legend List's `drawDistance`). The list reads it per direction: 1.5 x ahead of a scroll,
// 0.5 x behind, and up to 0.5 x more ahead of a fast fling, so 500 draws about 1,000 pt ahead of a fast fling where 250 draws about 500, a
// few hundred ms of the JS thread at 2-3 pt/ms. The cost that once forced it down from 2,000 (a 2,000-message chat stalled the JS thread over
// 50 ms 14-15 times in 4.6 s on the Xiaomi, apps/app/scripts/chat-stress) was a streamed word asking every drawn row's subscriptions and the
// screen drawing again; both are gone (one shallow subscription per row, ./list-items.ts), so a drawn row now costs one cheap check per store
// write. The default, and Sylo RS's, is 250: go back to it only if perf-rig's scroll-back probe (`blankEv`/`blankPt` in the count build) shows
// no blank flash at 250. Measuring ahead (./held-rows.ts) covers only a page of older messages landing above the first row, not a fling through
// rows already loaded; their height comes from their kind (./item-type.ts) until they are drawn.
const DRAW_DISTANCE = 500;
// the empty state's breathing room above the composer, which is the column's next child and shortens the list on its own
const EMPTY_CLEAR = 16;
const REVEAL_CLEAR = 16; // pt a focused card field keeps from the header and from the composer
// pt under the header where a receipt revealed by its card lands
const RECEIPT_CLEAR = 24;
/** Past this far outside its content, a list's offset is lost (see onScroll). */
const LOST = 100_000;
const JUMP_ROOM = 56; // the jump-to-latest circle (40) + its 10 pt margin + 6, above the composer

type FieldLayout = { absoluteY: number; height: number };

/** A row measured a fraction of a point taller (Android lays text out again at a slightly different height) has not grown. */
const GROW_SLOP = 1;
/** How far (pt) the last row may rest below where it belongs above the composer and still count as placed. */
const PLACE_SLOP = 4;

export function Transcript({
  items,
  renderItem,
  extraData,
  topInset,
  keepPlace,
  onTouched,
  held,
  knownSize,
  onShown,
  startAt,
  onScrolled,
  windowed,
  onLatest,
  topCut,
  onPastTopCut,
  footer,
  restsAtFoot,
  waitsBelow = false,
  composer,
  bottomInset,
  live = false,
  onNearEndChange,
  onAwayChange,
  onVisibleIdsChange,
  listRef,
  listKey,
  empty,
  onDrawn,
  landsInFirstFrame = false,
  backdrop: wash,
}: TranscriptProps) {
  const { colors, sky } = useTheme();
  const barInset = useBarInset();
  // nothing caps the column off the desktop shell (./column.ts), so the composer and the rows share the page's gutters with every tab
  const colMax = useChatMax();
  // Legend draws a row once and again only when its extra data changes, and the widest column is in the row's style: a window that changes size (a fold, a turn, a
  // split screen) must reach them, or they stay at the old width, centred in the new one
  const listExtra = useMemo(() => ({ extraData, colMax }), [extraData, colMax]);
  const threadStore = useThreadStore();
  const innerRef = useRef<LegendListRef>(null);
  useListProbe(innerRef, listKey, { top: topInset, bottom: 0 }, items.length > 0);
  // When the text size or the width changes, or the screen turns, the thread keeps the place it was read at while its rows are measured again
  // (./ui/list-place/usePlaceKeeper.ts): the row at the top and how far into it, which Legend List then holds through the viewport and composer changes of a
  // rotation. The END of the thread is never the keeper's: only the follower and the pin take the thread to its end (one writer), so no hold opens while the thread
  // follows its end, nor while a send's spring has it, nor while the keyboard rides it.
  // the keyboard moving a pinned thread (./useKeyboardRide.ts) is a writer too: no hold opens while it rides
  const keyboardRiding = useRef(false);
  // the app itself scrolled the list up, away from the end (a receipt or a field brought into view) with the pin still on: not following, from the moment the scroll
  // has landed until the reader is near the end again (a touch, or the pin changing, ends it too)
  const revealedAway = useRef<{ target: number; landed: boolean } | null>(null);
  // (destructured: a method called on a hook's result reads as a mutation to the React Compiler)
  const keeperOptions = useRef<PlaceKeeperOptions | null>(null);
  const { scrollRequest: placeScrollRequest } = usePlaceKeeper(innerRef as unknown as { current: PlaceHandle | null }, forgetHeights, keeperOptions);
  const composerRef = useRef<ComponentRef<typeof View>>(null);
  // The one mover of the thread while a message is sent (./end-follow.ts): a spring on the UI thread, retargeted from this thread each frame of the send's window
  const scrollRef = useAnimatedRef<Animated.ScrollView>();
  const focused = useScreenFocused();
  useKeyboardRide(scrollRef, bottomInset - COMPOSER_GAP, `${listKey}|${items.length > 0}`, focused, keyboardRiding);
  // the composer is the column's last child, so the list above it is already as short as the composer and the keyboard make it: only the gap is its own
  // and, on the iPhone, the list runs on under the composer: behind the capsule and, below it, behind the bottom bar, to the window's foot (`under`: the
  // capsule's height and the composer's own padding below it, ./composer-fade.ts `composerUnder`). The room under the last row is that much more, so the
  // last message rests where it did, and the circle stays on the capsule's top
  const dockPad = bottomInset || 12;
  const under = composerUnder(Platform.OS, dockPad);
  const roomBelow = COMPOSER_CLEAR + under;
  const underStyles = useMemo(() => ({ viewport: { flex: 1, marginBottom: -under }, jump: { bottom: under } }), [under]);
  const padLift = useComposerPad(dockPad, dockPad - (bottomInset - COMPOSER_GAP));
  const reduced = useReducedMotion();
  const sendWin = useRef<{
    at: number;
    arrivedAt?: number;
    sent?: number;
    raf?: number;
    cut: boolean;
    /** The end whose rows the list was asked to draw before a far cut (./end-follow.ts moveRoute): the cut is made in a later frame, once they are committed. */
    windowedTo?: number;
    /** The composer's collapse still to come (pt, ./end-follow.ts collapseAt): the end is read less it until a reading shows it has come. */
    pending: number;
    lastContent?: number; // the end the list could reach at the last reading (content less viewport)
    /** The last few pt have been eased to (`settle`). */
    settled?: boolean;
    /** When the last row was read against the composer before closing (./end-follow.ts closeChecked); unset when not reading. */
    checkAt?: number;
    /** The window was kept open once already to bring a row that ended short. */
    extended?: boolean;
    /** How many rows the list held when the window opened: the rows after them are new to it, and aimed at only once measured (./end-follow.ts newRowsUnsized). */
    rows: number;
  } | null>(null);
  // the jump-to-latest circle stays hidden through a send (the follower is taking the thread to its end, which is no reason to offer a way down)
  const [sending, setSending] = useState(false);
  const onArrived = useCallback(() => {
    const w = sendWin.current;
    if (w) w.arrivedAt = Date.now();
  }, []);
  const follower = useEndFollower(scrollRef, onArrived, `${listKey}|${items.length > 0}`);
  // the end within PIN_SLOP of the bottom of what shows (scrolls and growth both move it)
  const [near, setNear] = useState(true);
  // for the jump-to-latest circle: you're away (mirrors awayRef), and something new came in below since you left
  const [awayShown, setAwayShown] = useState(false);
  const [fresh, setFresh] = useState(false);
  const lastGood = useRef(0);
  // The list has come to rest where it opens: its first placement done, and no row's height changed for SETTLE_QUIET_MS. The empty state (a
  // first sync's bones) may leave then. Laid out from guessed heights, a long history's first placement stopped rows short of the end and moved
  // there as they measured, on screen (emulator, filmed).
  const [listShown, setListShown] = useState(false);
  if (!items.length && listShown) setListShown(false);
  // Another thread's list (the main chat and a side chat share this Transcript; the list under it is keyed by `listKey`) that opens at a place is hidden until it is put
  // there, from its first frame: it opens at the place as laid out from guessed heights, and the rows around it measure after.
  const [listShownFor, setListShownFor] = useState(listKey);
  if (listShownFor !== listKey) {
    setListShownFor(listKey);
    if (startAt !== undefined) setListShown(false);
  }
  // A list that mounts with its rows (a chat drawn from what this device kept, core/chat/kept-chat.ts) has no bones over it while it places
  // itself: it stays clear until it is at rest at its end, so its first visible frame is the newest message, not a row short and then moved.
  // A list that never reports ready shows after PLACING_MAX_MS.
  const hasRows = items.length > 0;
  // The room the list fills, read in the commit that mounts it (./useListViewport.ts): the list is given it as its size, so it makes its rows in its first render instead
  // of waiting for the scroll view's layout event to come back to JavaScript. It mounts in the render after the read, before the first paint.
  const viewportRef = useRef<View>(null);
  const viewport = useListViewport(viewportRef, listKey);
  // Everything the placing of the list keeps is one object (place-watch.ts): when it began, when a row last changed size, the pending beat, the last aim, whether it is over.
  // Once placed (or given up on), the list's placing is over: rows that grow or arrive later are followed as any are. A list shown before
  // it reported ready (PLACING_MAX_MS) is still put at its end once it does.
  const placing = useRef(newPlacing());
  // the same fact for what is decided as the rows render (the typing dots' wait, below): a ref is not read while rendering
  const [_placedShown, setPlacedShown] = useState(false);
  const setPlaced = (is: boolean) => {
    placing.current.placed = is;
    setPlacedShown(is);
  };
  // the cards in the thread draw live only while their message is on screen (./ui/card-live)
  useEffect(() => {
    publishVisibleMessages([]);
    return () => publishVisibleMessages(null);
  }, []);
  useEffect(() => {
    if (!hasRows) {
      placing.current.since = undefined;
      setPlaced(false);
    }
    if (hasRows && !listShown) probe(`L rows ${items.length} ${Date.now()}`);
    if (!hasRows || listShown) return;
    // once the list has reported ready, placing it (watchRest) decides when it shows; one that never does is shown by the effect after placedAtEnd
  }, [hasRows, listShown]);
  // the list is at rest where it opens: whoever gave it hints for its first frame (`knownSize`) lets them go
  useEffect(() => {
    if (listShown) onShown?.();
  }, [listShown, onShown]);
  useRemeasureOnHintsGone(innerRef, knownSize);
  const sizeDrift = useRef(0);
  // A list is placed afresh each time the list changes: switching to another thread swaps the rows in one render (they never go empty) and remounts the list under the same
  // Transcript. The pending beat of the list before is cleared with the rest of its placing and never fires into the new one. Only a list that opens at its end after one that
  // was put keeps what the Transcript has (the follower holds it; checking it again moved a Remote session left at its end ~1,400 pt, emulator).
  useLayoutEffect(() => {
    if (startAt === undefined && placing.current.placed) return;
    resetPlacing(placing.current);
    setPlaced(false);
  }, [listKey]);
  // Every beat of the placing is of the list it is for: a timer armed by an earlier render holds that render's closure, so what differs between lists (where this one opens) is
  // read through a ref, never from the closure (a thread opened at its end was shown by the `startAt` of the one left part way up).
  const startAtRef = useRef(startAt);
  useLayoutEffect(() => {
    startAtRef.current = startAt;
  });
  const watchRest = () =>
    watchPlace(
      placing.current,
      () => ({
        atPlace: startAtRef.current !== undefined,
        put: startAtRef.current === undefined ? placedAtEnd : placedAtPlace,
        finish: () => {
          probe(`L shown ${Date.now()}`);
          setPlaced(true);
          setListShown(true);
        },
      }),
      PLACE_TIMING,
    );
  // Before a list that opens at its end shows, its last row is found on screen and must rest just above the composer. Legend scrolls to the
  // end it knows, from rows it has measured so far: when the room under the rows was keyboard-controller's native inset, a launch that placed
  // itself first showed the newest message behind the composer (emulator, filmed). The room is now the list's own padding, but a row can still
  // be measured late, so the check stays: a row resting too low is scrolled up by what's missing; one resting higher (a short chat) is where it belongs.
  const placedAtEnd = (done: (placed: boolean) => void) => {
    const list = innerRef.current;
    const composer = composerRef.current;
    if (!list || !composer || startAtRef.current !== undefined || awayRef.current) return done(true);
    const state = list.getState();
    const last = state.elementAtIndex(state.data.length - 1);
    // a last row drawn but a list that stands short of its end (its rows measured since it opened) is not placed, whatever the row's place against the composer says
    if (!last || gapOf(state) > AT_END) {
      mover("placedAtEnd", "scrollToEnd instant");
      void list.scrollToEnd({ animated: false });
      return done(false);
    }
    last.measureInWindow((_x: number, rowY: number, _w: number, rowH: number) => {
      composer.measureInWindow((_cx, composerY) => {
        const below = rowY + rowH + COMPOSER_CLEAR - composerY;
        if (__DEV__) {
          console.log(`CO place ${Math.round(below)}`);
        }
        if (below <= PLACE_SLOP || touching()) return done(true);
        mover("placedAtEnd", `scrollToOffset +${Math.round(below)}`);
        void list.scrollToOffset({ offset: list.getState().scroll + below, animated: false });
        done(false);
      });
    });
  };
  // A list that never reported ready in time (a slow start) is put at its end first and shown a couple of frames after: shown at once it could stand at wherever its guessed
  // heights left it for a frame (filmed on a phone: the middle of the thread, then the end).
  useEffect(() => {
    if (!hasRows || listShown) return;
    let frame = 0;
    const late = setTimeout(() => {
      if (placing.current.since !== undefined) return;
      placedAtEnd(() => {});
      frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => setListShown(true));
      });
    }, PLACING_MAX_MS);
    return () => {
      clearTimeout(late);
      cancelAnimationFrame(frame);
    };
  }, [hasRows, listShown]);
  // A chat that comes back part way up (`startAt`) is put the same way, hidden until it is: the list opens at the row's place as laid out from the heights it has
  // (`initialScrollIndex`), the rows around it are drawn and measured (the ones above it move it, whatever their guess was, and the header's measured room may differ
  // from the first guess), and each time the list has been quiet the row is read against where it was left and the list is moved by the difference. The list shows
  // when the row stands where it was left (within AIM_SLOP): its first visible frame is the place, and nothing moves it after (the keeper holds it, `placeAnchor`).
  const padTop = useRef(restingTop(topInset));
  useLayoutEffect(() => {
    padTop.current = restingTop(topInset);
  });
  const placedAtPlace = (done: (placed: boolean) => void) => {
    const list = innerRef.current;
    const at = startAtRef.current;
    if (!list || at === undefined || touching()) return done(true);
    const state = list.getState();
    const aim = nextAim(placing.current, state, aimAt(at), padTop.current);
    if (aim === undefined) return done(true);
    mover("placedAtPlace", `scrollToOffset ${aim > state.scroll ? "+" : ""}${Math.round(aim - state.scroll)}`);
    void list.scrollToOffset({ offset: aim, animated: false });
    done(false);
  };
  useEffect(() => () => resetPlacing(placing.current), []);
  const { phase: exit, washed } = useEmptyLeaving(items.length > 0, listShown, empty !== undefined);
  const leaving = exit !== "none";
  // the list is on screen, with its rows: where a slow phone's launch screen may open (core/chat/first-frame.ts)
  useEffect(() => {
    firstFrame.send({ kind: "mounted" });
  }, []);
  // the first frame with rows in place at the newest one, nothing laid over them: the launch screen may leave (core/chat/first-frame.ts)
  const isDrawn = hasRows && listShown && !leaving;
  // the rows are on screen with nothing laid over them: told once per list, in the commit it happens in (before paint), so whatever the caller held back until now joins the same frame
  // Remote's wait layer (its layout) leaves on this: a fade with nothing drawn in it (no empty state) is not laid over the rows
  useDrawn(isDrawn || (hasRows && listShown && empty === undefined), listKey, onDrawn);
  useEffect(() => {
    if (isDrawn) firstFrame.send({ kind: "drawn" });
  }, [isDrawn]);
  // the empty state's own top while it leaves (the screen hands a list its header's height)
  const [emptyTop, setEmptyTop] = useState(topInset);
  if (!items.length && emptyTop !== topInset) setEmptyTop(topInset);
  // the empty state is centred in the list's own room, which the composer and the keyboard shorten from below
  const { height: kb } = useReanimatedKeyboardAnimation();
  // The pin's latch (./useEndFollower.ts usePinLatch). The room under the rows is the list's own padding (above), so the scroll events count it already.
  // what the latch decided reaches this thread late (that is why it is not decided here); `latched` (below) shows it and catches up
  const latchedRef = useRef<(kind: string, pinned: boolean, uiAt: number, gap: number) => void>(() => {});
  const onLatch = useCallback((kind: string, pinned: boolean, uiAt: number, gap: number) => latchedRef.current(kind, pinned, uiAt, gap), []);
  usePinLatch(scrollRef, onLatch);

  // an app-made scroll of the thread to `offset`: one that takes it up, further than the pin's slop from the end, is not the reader following the end
  const scrollApp = (list: LegendListRef, offset: number) => {
    const state = list.getState();
    const target = Math.max(0, offset);
    if (target < state.scroll && gapOf({ contentLength: state.contentLength, scrollLength: state.scrollLength, scroll: target }) > PIN_SLOP) {
      revealedAway.current = { target, landed: false };
    }
    // its scroll events are the app's until it has landed (./end-follow.ts AppWrites: the offsets on its way, until the one it aims at), whether or not it leaves the end
    if (target < state.scroll) follower.glide(state.scroll, target);
    mover("scrollApp", `to ${Math.round(target)} animated`);
    list.scrollToOffset({ offset: target, animated: true });
  };
  // a card's focused field, shown whole between the header and the composer (see the header note)
  const { input, update } = useReanimatedFocusedInput();
  const reveal = (field: FieldLayout, scrollTarget: number): boolean => {
    const list = innerRef.current;
    if (!list) return false;
    const node = list.getScrollableNode?.();
    const tag = typeof node === "number" ? node : findNodeHandle(node);
    // only a field inside the transcript: the composer's own rides the keyboard and is never chased
    if (tag == null || scrollTarget !== tag) return false;
    composerRef.current?.measureInWindow((_x, composerTop) => {
      // the measure answers later: the list it was for may have gone since
      if (innerRef.current !== list) return;
      const top = topInset + REVEAL_CLEAR;
      const bottom = composerTop - REVEAL_CLEAR;
      const a = field.absoluteY;
      const b = a + field.height;
      // below the room: bring its bottom up; never so far its top goes under the header
      let delta = b > bottom ? b - bottom : 0;
      if (a - delta < top) delta = a - top;
      if (Math.abs(delta) < 1) return;
      scrollApp(list, list.getState().scroll + delta);
    });
    return true;
  };
  // a card answered from its foot (a tall card's buttons) settles into a receipt at its top: when
  // that top is above the header, the list scrolls up so the receipt lands in view (RevealTopContext)
  const revealTop = (windowY: number) => {
    const list = innerRef.current;
    const top = topInset + RECEIPT_CLEAR;
    if (!list || windowY >= top) return;
    scrollApp(list, list.getState().scroll + windowY - top);
  };
  // a row that grew (a draft opened to edit, a card that asks for more than it did): its foot above the composer, as a field's is
  const revealRange = (top: number, bottom: number) => {
    const list = innerRef.current;
    if (!list) return;
    composerRef.current?.measureInWindow((_x, composerTop) => {
      if (innerRef.current !== list) return;
      const delta = shiftToReveal({ top, bottom }, { top: topInset + REVEAL_CLEAR, composerTop, clear: REVEAL_CLEAR });
      if (delta === 0) return;
      scrollApp(list, list.getState().scroll + delta);
    });
  };

  // the parent's handle is the list itself, whenever there is one (it mounts with the first item):
  // exposed through its ref, never written into it (a prop is read-only to the React Compiler)
  // (the handle's moves to the end are made by the layout effects below, which keep these current)
  const toEndAsked = useRef<(animated: boolean) => void>(() => {});
  const toLatestAsked = useRef<() => void>(() => {});
  const askToEnd = useCallback((animated: boolean) => toEndAsked.current(animated), []);
  const askToLatest = useCallback(() => toLatestAsked.current(), []);
  const hasList = items.length > 0;
  // What the list scrolls to itself, it says (the patch: patches/@legendapp__list@3.6.0.patch declareScrollTo): its initial scroll to the end it believes in, each retry of it,
  // a maintained end. They land as writes of the app's, so a fall to an end that the rows then measured past is the list's own and never a reader's scroll up. Android only:
  // it is where the list and the scroll view both move the offset (iOS and the web keep their behaviour).
  useEffect(() => {
    if (Platform.OS !== "android" || !hasList) return;
    const list = innerRef.current as unknown as {
      listenScrolls?: (listener: (from: number, to: number, animated: boolean) => void) => () => void;
      yieldWhen?: (check: () => boolean) => () => void;
    } | null;
    // every scroll the list asks for is declared, a rise and a scroll that moves nothing from where the list stands too: the command reaches the scroll view a few frames after the
    // JS thread issues it, and a reader's notch in between moves the offset away from where the command was issued, so it lands as a rise into the end over the reader
    // (SPEC-pin-r4, run 4: an echo of the app's, written back, and never the reader's move into the end)
    const stopListening = list?.listenScrolls?.((from, to, animated) => {
      if (!animated) follower.scrolled(from, to);
    });
    // The list follows the end by itself too (it dispatches its initial scroll to the end again at every change of the data), from the offset the JS thread last heard of: a
    // wheel notch or a key is a few frames behind there, and a row of the live session that came in those frames put the reader back at the end (SPEC-pin-r4). The pin is the
    // UI thread's: once the placement is over, a list that is not followed (the pin is off, or a finger is on it) follows nothing (the patch: readerHoldsTheList).
    const stopYielding = list?.yieldWhen?.(() => !followerHeld());
    return () => {
      stopListening?.();
      stopYielding?.();
    };
  }, [hasList, listKey]);
  // The handle is the list itself with one difference: its scrollToEnd is the follower's (`toEndAsked`, kept current below), and it says whether the thread follows its end (`held`).
  // Every move the app makes to the end goes through it, so the pin on the UI thread governs all of them and none is left in flight when it breaks (./follow-pin.ts).
  useImperativeHandle(listRef, () => {
    const inner = innerRef.current;
    if (!hasList || !inner) return null as unknown as ChatListHandle;
    const extra: Record<PropertyKey, unknown> = {
      held: followerHeld,
      scrollToEnd: (o?: { animated?: boolean }) => askToEnd(o?.animated !== false),
      toLatest: askToLatest,
    };
    return new Proxy(inner, {
      get: (target, key) => {
        if (key in extra) return extra[key];
        const v = (target as unknown as Record<PropertyKey, unknown>)[key];
        return typeof v === "function" ? v.bind(target) : v;
      },
    }) as ChatListHandle;
  }, [hasList, listKey]);

  // away from the end by your own hand (see onAwayChange): the JS thread's copy of the pin (./end-follow.ts latchStep), for what it shows (the circle,
  // its dot). What moves the list reads the pin itself, on the UI thread, through `taken` and the follower.
  const awayRef = useRef(false);
  /** You have taken the list: the pin is off (read from the UI thread, where a drag breaks it the moment it starts). */
  const taken = () => followerState.pinned.get() === 0;
  /** Your finger on the list, or its fling still gliding. */
  const touching = () => followerState.touch.get() !== 0;
  const endGap = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, layoutMeasurement, contentSize, contentInset } = e.nativeEvent;
    return gapOf({ contentLength: contentSize.height + (contentInset?.bottom ?? 0), scrollLength: layoutMeasurement.height, scroll: contentOffset.y });
  };
  const freshRef = useRef(false);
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
  const nearRef = useRef(true);
  const setNearEnd = (isNear: boolean) => {
    if (isNear === nearRef.current) return;
    nearRef.current = isNear;
    setNear(isNear);
    onNearEndChange?.(isNear);
  };
  // The reader's scroll up with no drag is decided on the UI thread, in the pin's latch (./useEndFollower.ts usePinLatch, ./end-follow.ts scrollStep), against the
  // last scroll event of this list. This thread seeds it: which list the events are of, and where that list stands now.
  const seedScroll = () => {
    const state = innerRef.current?.getState();
    followerState.listKey.set(listKey);
    followerState.scrollMem.set(state ? scrollStart(listKey, state.scroll, gapOf(state)) : scrollStart(listKey));
    // the writes in flight were of the list that was: none of them can land on this one
    followerState.writes.set(noWrites());
  };
  // another thread mounts afresh at its end: pinned
  useEffect(() => {
    setAway(startAt !== undefined);
    follower.pin(startAt === undefined);
    // the first scroll up of this list is judged against where the list stands now (a single event with no earlier one to compare with still counts)
    seedScroll();
    setFreshBelow(startAt?.fresh === true);
    drawnRows.current = new Set();
  }, [listKey, startAt === undefined]);
  // a row added after the last one while you read further up: the dot, whether or not the list has drawn that far down (a row far below
  // is only measured once you reach it). Another chat's rows (the old last row is gone), or a window's newer page, are not new.
  const lastRow = items.at(-1)?.id;
  const seenLast = useRef(lastRow);
  useEffect(() => {
    const seen = seenLast.current;
    seenLast.current = lastRow;
    if (seen === undefined || seen === lastRow || !awayRef.current || windowed) return;
    const at = items.findIndex((row) => row.id === seen);
    if (at >= 0 && at < items.length - 1) setFreshBelow(true);
  }, [lastRow]);

  // Live growth is followed while the turn streams or works, and LIVE_TAIL_MS after (its last layout)
  const liveUntil = useRef(live ? Infinity : 0);
  useEffect(() => {
    liveUntil.current = live ? Infinity : Date.now() + LIVE_TAIL_MS;
  }, [live]);
  // the row the list last followed: a different one at the end is new, and glides up once
  const followedKey = useRef<string | null>(null);
  // the rows this list has drawn and measured (a chat's list starts over when it comes back)
  const drawnRows = useRef(new Set<string>());
  // the rows whose own size the list has reported (a row not in it is drawn at its estimate)
  const sizedRows = useRef(new Set<string>());
  // ── a send's window (./end-follow.ts): from the press until the thread has come to rest at its end with nothing more arriving with the message. The
  // follower is the only mover of the thread in it; this thread gives it the end the list can reach now, each frame, and when a row's size comes in.
  const lastTarget = useRef(Number.NaN);
  // the list at rest (./end-follow.ts restStep): quiet for a beat, a thread the reader follows is at the end its own scroll reports, whatever left it short
  const restTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const restTries = useRef(0);
  const restBlocked = useRef(0);
  const restCheck = () => {
    restTimer.current = null;
    const list = innerRef.current;
    if (!list) return;
    const state = list.getState();
    const gap = gapOf(state);
    const step = restStep({
      pinned: followerState.pinned.get() === 1,
      touching: touching(),
      busy: sendWin.current !== null || keyboardRiding.current || followerState.active.get() === 1,
      revealedAway: revealedAway.current !== null,
      gap,
      tries: restTries.current,
    });
    if (gap <= 0.5) restTries.current = 0;
    if (step === "wait") {
      // another writer has it: look again once it is done (a bounded number of times, so a hold that never lets go is not waited on for ever)
      // (after 40 looks, a hold that long ends with no further check until the next scroll, size or send event, which each ask again)
      if (restBlocked.current++ < 40) settleRest();
      return;
    }
    restBlocked.current = 0;
    if (step !== "end") return;
    restTries.current += 1;
    probe(`E rest gap=${Math.round(gap * 10) / 10} tries=${restTries.current}`);
    mover("rest", `toEnd gap=${Math.round(gap * 10) / 10}`);
    follower.toEnd(endTarget({ contentLength: state.contentLength, scrollLength: state.scrollLength }));
    // read again: it must have arrived (a mover that refuses is let alone after REST_TRIES)
    settleRest();
  };
  const settleRest = () => {
    if (restTimer.current !== null) clearTimeout(restTimer.current);
    restTimer.current = setTimeout(restCheck, REST_QUIET_MS);
  };
  useEffect(
    () => () => {
      if (restTimer.current !== null) clearTimeout(restTimer.current);
    },
    [],
  );
  const retargetNow = () => {
    const w = sendWin.current;
    const state = innerRef.current?.getState();
    if (!w || !state) return;
    // the end the list can reach drops when the composer collapses: the composer is in the column now, so the list grows taller (its scrollLength) rather than
    // its content shorter
    if (
      newRowsUnsized({
        firstNew: w.rows,
        count: state.data.length,
        sized: (i) => sizedRows.current.has(rowKey(state.data[i] as ChatItem, i)),
        elapsedMs: Date.now() - w.at,
      })
    )
      return;
    const reach = state.contentLength - state.scrollLength;
    if (w.pending > 0 && ((w.lastContent !== undefined && collapseSeen(w.lastContent, reach, w.pending)) || Date.now() - w.at > COLLAPSE_WAIT_MS))
      w.pending = 0;
    w.lastContent = reach;
    const t = endTarget({ contentLength: state.contentLength, scrollLength: state.scrollLength }) - w.pending;
    // a cut across rows the list is not drawing: the rows at its destination get their containers first, and the follower makes the cut in the next frame,
    // when they are committed (./end-follow.ts moveRoute)
    if (moveRoute({ cut: w.cut, distance: t - state.scroll, target: t, windowedTo: w.windowedTo }) === "window") {
      w.windowedTo = t;
      mover("cut", `windowAt ${Math.round(t)}`);
      innerRef.current?.windowAt(t);
      return;
    }
    if (Math.abs(t - lastTarget.current) < 0.25) return;
    lastTarget.current = t;
    w.arrivedAt = undefined;
    if (PROBE)
      probe(
        `T target=${Math.round(t * 10) / 10} content=${Math.round(state.contentLength)} view=${Math.round(state.scrollLength)} scroll=${Math.round(state.scroll)}`,
      );
    follower.retarget(t);
  };
  const closeWindow = () => {
    const w = sendWin.current;
    if (!w) return;
    if (w.raf !== undefined) cancelAnimationFrame(w.raf);
    sendWin.current = null;
    lastTarget.current = Number.NaN;
    if (w.windowedTo !== undefined) innerRef.current?.windowAt(null);
    follower.finish();
    setSending(false);
    probe("W window closed");
    // a window that closed a few pt short (CLEAR_SLOP) or before the last row had its size is made up for once the list is quiet
    settleRest();
  };
  // the follower brings the end in on its spring at the gentle rate of a row of quick replies, aimed where the last row clears the composer (`below` pt
  // further), or at the list's own end when that is further (a row measured late can leave the two apart)
  const glideIn = (w: NonNullable<typeof sendWin.current>, below: number) => {
    const list = innerRef.current;
    if (!list || sendWin.current !== w || !(below > CLEAR_SLOP)) return;
    // never below zero: an aim past the list's own end would go stale if rows resize meanwhile, and the spring would overshoot the end
    w.pending = Math.max(0, Math.min(w.pending, gapOf(list.getState()) - below));
    lastTarget.current = Number.NaN;
  };
  // Before a window closes, the last row's foot is read on screen against the composer (./end-follow.ts closeChecked, atClose): a row the spring did not
  // bring all the way (the end moved again as the window ran out) is brought in with the window kept open, the spring's speed kept; a window so extended
  // that still ends short places the list there. Only then does the window close. The rules are in end-follow.ts so the tests run them.
  const closeCheck = (w: NonNullable<typeof sendWin.current>) =>
    closeChecked(w, {
      now: Date.now,
      read: (answer) => {
        const list = innerRef.current;
        const composer = composerRef.current;
        const last = list?.getState().elementAtIndex(list.getState().data.length - 1);
        if (!list || !composer || !last) return false;
        last.measureInWindow((_x: number, rowY: number, _w: number, rowH: number) => {
          composer.measureInWindow((_cx, composerY) => {
            answer(rowY + rowH + COMPOSER_CLEAR - composerY, sendWin.current === w && innerRef.current === list);
          });
        });
        return true;
      },
      taken,
      close: closeWindow,
      glide: (below) => {
        follower.bring({ omega: CHIPS_OMEGA, cut: reduced, cap: chipsStepPt(PixelRatio.get()) });
        glideIn(w, below);
      },
      place: (below) => {
        const list = innerRef.current;
        if (list) {
          mover("closeCheck place", `+${Math.round(below)}`);
          // through the follower, like every move toward the end: it reads the pin on the UI thread in the frame it writes and records the write (./end-follow.ts AppWrites)
          follower.toEnd(list.getState().scroll + below);
        }
      },
      probe,
    });
  const sample = () => {
    const w = sendWin.current;
    if (!w) return;
    const now = Date.now();
    retargetNow();
    if (w.checkAt !== undefined) closeCheck(w);
    else if (w.arrivedAt !== undefined && now - w.arrivedAt >= WINDOW_QUIET_MS && !w.settled && !Number.isNaN(lastTarget.current)) {
      // quiet: the spring aimed a few pt short of the end (the rows that arrive with the message settle after the first reading); it eases the rest now
      w.settled = true;
      follower.settle(lastTarget.current);
      w.arrivedAt = now;
    } else if (
      (w.arrivedAt !== undefined && now - w.arrivedAt >= WINDOW_QUIET_MS) ||
      now - w.at > WINDOW_MAX_MS ||
      (w.sent !== undefined && now - w.at > 700 && Number.isNaN(lastTarget.current))
    )
      closeCheck(w);
    if (sendWin.current === w) w.raf = requestAnimationFrame(sample);
  };
  const openWindow = ({ cut, pending = 0 }: { cut: boolean; pending?: number }) => {
    placeScrollRequest();
    revealedAway.current = null;
    // a window that is replaced lets go of the rows it asked the list to draw
    if (sendWin.current?.windowedTo !== undefined) innerRef.current?.windowAt(null);
    const w = { at: Date.now(), cut, pending, rows: innerRef.current?.getState().data.length ?? 0 };
    sendWin.current = w;
    lastTarget.current = Number.NaN;
    setSending(true);
    sendWin.current.raf = requestAnimationFrame(sample);
    return w;
  };
  const follow = (move: FollowMove, chips = false) => {
    if (move === "none") return;
    // the follower takes the thread to its end: a reveal that was cut short by it left the reader following again
    revealedAway.current = null;
    // in a send's window the follower owns the thread: what changed reaches it through the sampling
    if (sendWin.current) return;
    // while the keyboard moves the list rides it, frame by frame (./useKeyboardRide.ts): the ride is the one writer, and the list is brought to its end again once the keyboard settles
    if (keyboardRiding.current) return;
    // quick replies landing under a pinned list: brought in on the follower's spring at a gentle rate, so the reply moves with them, smoothly. The plain
    // animated scroll below is not an eased move on Android: it carried the reply up the row's whole height in one frame (./chips-row.ts)
    if (move === "glide" && chips) {
      probe("C chips glide");
      follower.bring({ omega: CHIPS_OMEGA, cut: reduced, cap: chipsStepPt(PixelRatio.get()) });
      const w = openWindow({ cut: reduced });
      // What is really short is read on screen (the row's bottom against the composer's top, as `placedAtEnd` does) and the spring aims there. The end the
      // list reports counts the keyboard's room too (it is the list's own padding), so the two agree unless a row was measured late.
      const list = innerRef.current;
      const composer = composerRef.current;
      const last = list?.getState().elementAtIndex(list.getState().data.length - 1);
      if (list && composer && last) {
        last.measureInWindow((_x: number, rowY: number, _w: number, rowH: number) => {
          composer.measureInWindow((_cx, composerY) => glideIn(w, rowY + rowH + COMPOSER_CLEAR - composerY));
        });
      }
      return;
    }
    // a new row at the end (the typing dots, a reply's first line, a reply of Sylo's): brought in by the follower, as the row you sent was
    if (move === "glide") {
      follower.bring({ omega: SEND_OMEGA, cut: reduced });
      openWindow({ cut: reduced });
      return;
    }
    // a reply growing: its end in one frame, on the UI thread, only while the pin holds (never the list's own scrollToEnd: it retries its way back to
    // the end for half a second, a fling's end included, whatever your finger did meanwhile). A frame first, for the new size to reach the list's totals.
    requestAnimationFrame(() => {
      const state = innerRef.current?.getState();
      if (state) {
        mover("follow", "toEnd");
        follower.toEnd(endTarget({ contentLength: state.contentLength, scrollLength: state.scrollLength }));
      }
    });
  };
  // the composer says a send begins (Composer.tsx): the follower takes the thread to its end, from wherever it was read
  // (provided to the composer this transcript renders, ./follow-pin.ts SendHostContext: a send reaches the list it was written in)
  const sendAsked = useRef<(cut: boolean) => void>(() => {});
  const sendHere = useCallback((cut: boolean) => sendAsked.current(cut), []);
  useLayoutEffect(() => {
    sendAsked.current = (cut: boolean) => {
      if (sendWin.current) closeWindow();
      // sent from further up: the thread takes you to the end, and the circle has nothing to offer
      setAway(false);
      setNearEnd(true);
      follower.begin({ omega: AWAY_OMEGA, cut });
      openWindow({ cut, pending: 0 });
      if (sendWin.current) sendWin.current.sent = Date.now();
    };
  });
  useEffect(
    () => () => {
      const w = sendWin.current;
      if (w?.raf !== undefined) cancelAnimationFrame(w.raf);
    },
    [],
  );
  // The app asks for the end (the screen's scroll for a message that arrived, a card's room opening, the keyboard-less keepAtEnd): the follower's, never Legend's own
  // `scrollToEnd`, which retries its way back to the end for half a second whatever the person did meanwhile, and whose animated form is an Android smooth scroll that
  // nothing can stop once it runs. The pin is read now, and again on the UI thread in the frame the follower moves.
  //  - nothing when the pin is off or a finger is on the list: the person's scroll wins;
  //  - a send's window open: the follower has the thread already;
  //  - animated: the spring takes it there (as a row new at the end is brought in);
  //  - instant: the plain follow, in this frame, on the UI thread.
  useLayoutEffect(() => {
    toEndAsked.current = (animated: boolean) => {
      if (!followerHeld()) {
        mover("toEnd refused", "pin off");
        return;
      }
      if (sendWin.current || keyboardRiding.current) return;
      const state = innerRef.current?.getState();
      if (!state) return;
      if (animated && !reduced) {
        mover("toEnd", "spring");
        follower.bring({ omega: SEND_OMEGA, cut: false });
        openWindow({ cut: false });
        return;
      }
      mover("toEnd", "instant");
      follower.toEnd(endTarget({ contentLength: state.contentLength, scrollLength: state.scrollLength }));
    };
  });
  // the commit that adds the row: the end it makes is the follower's first target, in the very frame the row is first drawn
  useLayoutEffect(() => {
    if (sendWin.current) retargetNow();
  }, [items]);
  // the end moved without a scroll (a row grew, the keyboard, the app back in front): follow it if pinned, else tell the circle
  const endMoved = ({
    grew,
    newRow,
    atEnd,
    forceLive = false,
    chips = false,
  }: {
    grew: boolean;
    newRow: boolean;
    atEnd: boolean;
    forceLive?: boolean;
    /** The row at the end is a row of quick replies. */
    chips?: boolean;
  }) => {
    const list = innerRef.current;
    if (!list) return;
    settleRest();
    const gap = gapOf(list.getState());
    const away = taken();
    setFreshBelow(freshBelow({ fresh: freshRef.current, away, grew }));
    const move = followMove({
      away,
      dragging: touching(),
      live: forceLive || Date.now() < liveUntil.current,
      gap,
      newRow,
      atEnd,
    });
    if (move === "none") setNearEnd(gap <= PIN_SLOP);
    follow(move, chips);
  };
  const latched = (kind: string, pinned: boolean, uiAt: number, gap: number) => {
    revealedAway.current = null;
    if (PROBE) probe(`K ${kind} pinned=${pinned} lag=${Date.now() - uiAt} gap=${Math.round(gap)}`);
    setAway(!pinned);
    if (!pinned) {
      // your finger took the list: a send's window is over (the spring let go on the UI thread, in the frame the drag began)
      if (sendWin.current) {
        probe("W taken");
        closeWindow();
      }
      return;
    }
    // a scroll that came to the end (a wheel, a key) only shows it; a drag let go there catches up with what grew meanwhile
    if (kind === "scroll") return;
    // back at the end by your own hand: catch up with what grew meanwhile, and follow from here
    endMoved({ grew: false, newRow: false, atEnd: true });
  };
  // handed to the pin's latch (above) once this render is committed, so the latch calls what this render knows
  useLayoutEffect(() => {
    latchedRef.current = latched;
  });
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
    const firstMeasure = !sizedRows.current.has(itemKey);
    sizedRows.current.add(itemKey);
    // a row that settles a pixel off its guess (100 to 101) is not the list still moving: it does not hold the list hidden another SETTLE_QUIET_MS. Many of them together
    // are (twenty rows a point off move the end by twenty): the changes add up, and the beat starts over when they pass GROW_SLOP
    sizeDrift.current += Math.abs(size - previous);
    if (sizeDrift.current > GROW_SLOP) {
      placing.current.sizedAt = Date.now();
      sizeDrift.current = 0;
    }
    if (PROBE && sendWin.current) probe(`S size ${itemData.kind} ${itemKey.slice(0, 12)} ${Math.round(size * 10) / 10} was ${Math.round(previous * 10) / 10}`);
    const rows = innerRef.current?.getState().data.length ?? 0;
    // the end row, or any row growing (the live turn may sit above your queued follow-ups): rows shrinking above leave the end be
    const here = innerRef.current?.getState();
    const atEnd =
      index >= rows - 1 ||
      (here !== undefined &&
        arrivedBelow({
          first: firstMeasure,
          away: awayRef.current,
          placed: placing.current.placed,
          top: here.positionAtIndex(index),
          shownBottom: here.scroll + here.scrollLength,
        }));
    // the reply's own lines (the row at the end, already followed, growing by a line) are the plain follow's, as they were before the send had a window:
    // the window is for the row you sent, the dots and the composer, and a window left open for each line follows it late and never goes quiet
    const w = sendWin.current;
    if (w && atEnd && replyLine({ followed: itemKey === followedKey.current, grew: size - previous, sinceSendMs: Date.now() - w.at })) closeWindow();
    else if (sendWin.current) retargetNow();
    if (!atEnd && size <= previous + GROW_SLOP) return;
    // read further up, a row drawn for the first time (reached as you scroll, or around the place a chat came back to) is not news, however
    // much taller than its guess: no "New messages below" dot for it. A row added at the end says so by itself (`lastRow` above).
    const first = !drawnRows.current.has(itemKey);
    drawnRows.current.add(itemKey);
    if (awayRef.current && first) return;
    const newRow = atEnd && itemKey !== followedKey.current;
    if (atEnd) followedKey.current = itemKey;
    endMoved({ grew: newRow || size > previous + GROW_SLOP, newRow, atEnd, chips: newRow && itemData.kind === "assistant" && isChipsRow(itemData.text) });
  };
  // back from the background mid-stream (the words that came meanwhile land at once), or the keyboard settled: a pinned list stays at its end
  const settledAtEnd = () => requestAnimationFrame(() => requestAnimationFrame(() => endMoved({ grew: false, newRow: true, atEnd: true, forceLive: true })));
  // a row added at the end of a thread that follows its end is brought up whatever size it measures (./follow.ts newLastRow): the dots after a send measure what was guessed
  // for them (the size learned from the last ones), the list sends no size event, and nothing else would take the thread to them until the reply
  const followedLast = useRef(lastRow);
  useEffect(() => {
    const seen = followedLast.current;
    followedLast.current = lastRow;
    if (!newLastRow({ seen, last: lastRow, stillThere: items.some((row) => row.id === seen), away: awayRef.current, windowed: !!windowed, hand: touching() }))
      return undefined;
    // the new row's room reaches the list's totals a few frames after the commit (it is laid out on the phone first): followed once the end has moved, or when the wait is over
    let frames = 0;
    let frame = 0;
    const wait = () => {
      const list = innerRef.current;
      frames += 1;
      if (list && gapOf(list.getState()) <= AT_END && frames < ARRIVAL_WAIT_FRAMES) {
        frame = requestAnimationFrame(wait);
        return;
      }
      endMoved({ grew: false, newRow: true, atEnd: true });
    };
    frame = requestAnimationFrame(wait);
    return () => cancelAnimationFrame(frame);
  }, [lastRow]);
  // the reader's intent is the pin (./useEndFollower.ts), not where a sample of the scroll happened to find the list: a thread that follows its end is the follower's
  // through a reply growing, the keyboard and a text size; one the app scrolled away from the end (a reveal) is read at its row like any list
  const followsEnd = () => followerHeld() && revealedAway.current === null;
  // what the keeper asks of this thread (set once everything it reads is declared)
  useLayoutEffect(() => {
    keeperOptions.current = {
      ownsEnd: true,
      canHold: () => !sendWin.current && !keyboardRiding.current && !followsEnd(),
      // the layout itself changed (a text size, a width) in the middle of a send's window: its spring chases an end the rows are measuring again, and nothing keeps
      // it in step; the window ends, and the thread (pinned: the follower's, never a hold's) is brought to its end once the rows have been measured again
      takeOver: () => {
        if (sendWin.current) closeWindow();
      },
      // a row above the view measured again: the list keeps the reader's place by moving its offset, and says so before the scroll event that shows it, so the pin (on the
      // UI thread, ./end-follow.ts Shift) never takes that event for the reader's scroll
      onShift: follower.shifted,
    };
  });
  // the composer grew (another line typed) and with it the room under the rows: a pinned list keeps its last row above the composer. A send's window
  // reads the composer's collapse itself (`pending`). Its height is no state: nothing drawn reads it, and a render of this whole list per layout of the
  // composer (a dock above it that lays out again and again) held the JavaScript thread for seconds (./composer-size.ts).
  const composerWas = useRef(0);
  useEffect(() => {
    settleRest();
  }, []);
  const onComposerLayout = (e: LayoutChangeEvent) => {
    const step = composerStep(composerWas.current, e.nativeEvent.layout.height);
    if (step === null) return;
    composerWas.current = step.height;
    const { grew } = step;
    if (grew && hasRows && !sendWin.current) settledAtEnd();
    else settleRest();
  };
  // The keyboard's handlers come after everything they hand to the JS thread. A worklet copies what it uses when its line runs, during
  // render: a `const` declared further down is still undefined then, and `scheduleOnRN(undefined)` is a native crash (no JS error, the
  // app just closes). That was the crash after every message: sending hides the keyboard, and its `onEnd` scheduled `settledAtEnd`
  // from above its declaration (tools/src/worklet-captures.test.ts keeps it from coming back).
  // why measure again: the layout we hold is from the moment of focus, and the keyboard has since
  // lifted the list under it (at the end it rises with the keyboard), so the field is elsewhere now.
  // Nothing awaits this (scheduleOnRN drops what it returns), so it must never reject: a measure that throws (the controller's view gone,
  // GlitchTip 13) or never answers is waited out (./focus-sync.ts), and reveal reads the list as it is after the wait, or finds none
  const revealFocused = async () => {
    await syncFocusedLayout(update);
    const f = input.get();
    // a card's field is shown whole; otherwise (the composer's field) a pinned list stays at its end
    if (!f || !reveal({ absoluteY: f.layout.absoluteY, height: f.layout.height }, f.parentScrollViewTarget)) settledAtEnd();
  };
  useKeyboardHandler(
    {
      onEnd: (e) => {
        "worklet";
        // the keyboard settled, up or down: a card's field shown whole, else a pinned list kept at its end
        if (e.height > 0 && input.get()) scheduleOnRN(revealFocused);
        else scheduleOnRN(settledAtEnd);
      },
    },
    [topInset],
  );
  // focus moving between fields while the keyboard is already up (no new keyboard event)
  useAnimatedReaction(
    () => input.get()?.target ?? -1,
    (target, previous) => {
      if (target === -1 || previous === null || target === previous || kb.get() >= 0) return;
      scheduleOnRN(revealFocused);
    },
  );
  useEffect(() => {
    const sub = AppState.addEventListener("change", (s) => {
      if (s === "active") settledAtEnd();
    });
    return () => sub.remove();
  }, []);
  const pastCut = useRef(false);
  // how much of the composer's fade is drawn: only while content is scrolled under it (./composer-fade.ts)
  const { progress: fadeProgress, follow: followFade } = useComposerFade();
  const onScroll = (e: NativeSyntheticEvent<NativeScrollEvent>) => {
    // An offset no list can have (Legend parks unused rows at -1e7, and once iOS's native position keeping
    // took one of them for its reference and moved the list there): back to the last real one at once, so
    // the chat never stands blank waiting for the next layout to fix it.
    const y = e.nativeEvent.contentOffset.y;
    if (y < -LOST || y > e.nativeEvent.contentSize.height + LOST) {
      innerRef.current?.scrollToOffset({ offset: lastGood.current, animated: false });
      return;
    }
    lastGood.current = y;
    const past = topCut !== undefined && e.nativeEvent.contentOffset.y > TOP_GAP + topCut;
    if (past !== pastCut.current) {
      pastCut.current = past;
      onPastTopCut?.(past);
    }
    const gap = endGap(e);
    followFade(gap);
    setNearEnd(gap <= PIN_SLOP);
    if (gap > 0.5) settleRest();
    const away = revealedAway.current;
    if (away) {
      // its animation starts at the end (the first events are still near it): it has left only when it has landed
      if (Math.abs(y - away.target) < 2) {
        away.landed = true;
      }
      if (touching() || (away.landed && gap <= PIN_SLOP)) revealedAway.current = null;
    }
    // where the chat is left changes by your own scroll (the finger down, its fling, and what carries the list on after it: a place kept at the finger's lift
    // came back several messages nearer the end), or by coming to the end. A reader who is away from the end has the place the list stands at, whoever moves it
    // (the hold of a row measured above, a page landing): it is where they left it. Not for a list at its end: the keyboard rising or falling under it moves its
    // offset and room a beat apart, and a place kept from that beat opened the chat part way up next time
    // (not while a place is being put back: those scrolls are the list finding it, `placedAtPlace`)
    if ((gap <= PIN_SLOP || touching() || awayRef.current) && (startAt === undefined || placing.current.placed)) onScrolled?.();
  };

  // on the Sylo sky the page is clear, so the fade is the sky itself where it sits (ui/EdgeFade draws it when it is given no colour): the page's colour there
  // is no colour at all, and the list's end showed as a hard cut beside the capsule
  const canvas = sky ? undefined : colors.bg.canvas;
  // Each streamed draw renders the list again; what sits over it changes far less often, so it is made again only when what it shows does.
  const heldLayer = useMemo(() => <HeldRowsLayer held={held} />, [held]);
  const fade = useMemo(
    () => <EdgeFade edge="bottom" color={canvas} progress={hasRows ? fadeProgress : undefined} shown={false} style={styles.fade} />,
    [hasRows, canvas, fadeProgress],
  );
  const jumpVisible = !!windowed || (!sending && jumpShown({ gap: near ? 0 : PIN_SLOP + 1, away: awayShown, live, hasRows: hasRows && listShown }));
  // the circle: you asked for the end, so the pin holds again and the follower takes you there (its spring stops the moment your finger lands)
  const jumpDown = useRef(() => {});
  useLayoutEffect(() => {
    jumpDown.current = () => {
      follower.pin(true);
      setAway(false);
      // it jumps, never glides: a glide over a long thread is thousands of points of rows drawn and measured on the way, and the end moves under it as they are
      follower.bring({ omega: AWAY_OMEGA, cut: true });
      openWindow({ cut: true });
    };
    // the handle's `toLatest` (the screen's "back to latest") is the same ask
    toLatestAsked.current = () => {
      mover("toLatest");
      jumpDown.current();
    };
  });
  const onJump = useCallback(() => (windowed && onLatest ? onLatest() : jumpDown.current()), [windowed, onLatest]);
  // an ask waiting at the end carries the dot too: the circle is the way back to it
  const jump = useMemo(() => <JumpToLatest visible={jumpVisible} fresh={fresh || waitsBelow} onPress={onJump} />, [jumpVisible, fresh, waitsBelow, onJump]);
  return (
    // the chat column: the list, then the composer, a child like any other, with the keyboard lifting the column's bottom edge (./KeyboardColumn.tsx)
    <KeyboardColumn key={listKey} style={[styles.fill, { backgroundColor: colors.bg.canvas }]}>
      {/* the empty chat's wash fills the whole column, under the composer too: the column's padding box is the screen's whole height */}
      {!items.length || (leaving && washed) ? (
        <ExitLayer fading={exit === "fading"} style={StyleSheet.absoluteFill} pointerEvents="none">
          {wash}
        </ExitLayer>
      ) : null}
      <View
        ref={viewportRef}
        style={underStyles.viewport}
        onTouchStart={
          Platform.OS === "android" ? (e) => touchesOutsideSelection(Number(e.nativeEvent.target)) && threadStore.getState().setSelecting(null) : undefined
        }
      >
        {items.length && (viewport.ready || !landsInFirstFrame) ? (
          <RevealTopContext value={revealTop}>
            <RevealRangeContext value={revealRange}>
              {/* the one native detector the rows' swipe to reply attaches to (./SwipeReply.tsx) */}
              <SwipeReplyGroup>
                <FollowScrollContext value={scrollRef}>
                  <KeyboardAwareLegendList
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
                    ListFooterComponent={footer ? <View style={[styles.column, { maxWidth: colMax }]}>{footer}</View> : undefined}
                    // Legend forwards unknown props to the scroll component; KeyboardChatScrollView takes this one
                    {...({ ScrollViewComponent: TranscriptScrollView } as object)}
                    estimatedItemSize={120}
                    // the room the list fills, as read when it mounted: its rows are made, and its end found, without waiting for its layout event (./useListViewport.ts)
                    // only for a list that lands in its first frame at its end (`landsInFirstFrame`): any other list finds its room as it always did (a Remote thread whose place is kept
                    // after it opens stood at its end when it was given its room at mount, emulator, 3 of 3 runs)
                    estimatedListSize={landsInFirstFrame && startAt === undefined ? viewport.size : undefined}
                    // Android: the scroll view applies the content offset it opens with when its content is laid out (modules/sylo-scroll), so a first pass that is final finishes
                    // without scrolling there (the patch: evaluateBootstrapInitialScroll). False wherever the binary does not have that view, and for a list that opens at a place:
                    // its rows around the place are measured after it opens, and its first pass is not final (Remote's session left part way up opened at its top, emulator).
                    contentOffsetAtLayout={landsInFirstFrame && offsetAtContentLayout && startAt === undefined}
                    drawDistance={DRAW_DISTANCE}
                    // rows are estimated from the measured ones of their kind and length (./item-type.ts)
                    getItemType={itemType}
                    // a row read from further back comes with the height it was measured at off screen (./held-rows.ts)
                    getFixedItemSize={knownSize}
                    // its first rows always drawn, so a page landing above finds them measured (./held-rows.ts)
                    alwaysRender={DRAWN_AT_TOP}
                    // top: the first message rests below the header (top-edge.ts), and scrolls up under it from there;
                    // +16 bottom: the last card keeps a clear 16 pt above the composer capsule
                    // bottom: the room under the last row (above): the last card keeps a clear 16 pt above the composer capsule, the keyboard's room included
                    contentContainerStyle={{ paddingTop: restingTop(topInset), paddingBottom: roomBelow, paddingHorizontal: layout.gutter.compact }}
                    // rows measured or read above what is read do not move it, whenever the reader is away from the end (./place-anchor.ts)
                    maintainVisibleContentPosition={placeAnchor({ away: awayShown, keepPlace })}
                    initialScrollIndex={startAt === undefined ? undefined : { index: startAt.index, viewOffset: startAt.offset }}
                    initialScrollAtEnd={startAt === undefined}
                    // keyboard-controller hosts the list but pads and moves nothing for it: the room under the rows is the padding above, and the
                    // list rides the keyboard by useKeyboardRide. An offset no keyboard reaches, no lift, and frozen, so nothing is counted twice.
                    keyboardOffset={NO_KEYBOARD_OFFSET}
                    keyboardLiftBehavior="never"
                    // iOS: the room kept under your latest message is the list's bottom inset, and a touch that lands there never reached the
                    // list (React Native's scroll view answers it with its own container), so a drag starting in that room moved nothing.
                    // The keyboard library hands such a touch to the list instead.
                    applyWorkaroundForContentInsetHitTestBug
                    freeze
                    keyboardDismissMode="interactive"
                    keyboardShouldPersistTaps="handled"
                    onScroll={onScroll}
                    // your drags are the pin's (usePinLatch, on the UI thread); this thread only hears that a finger touched the list
                    onScrollBeginDrag={onTouched}
                    onItemSizeChanged={onItemSizeChanged}
                    onReady={() => {
                      probe(`L ready ${Date.now()}`);
                      watchRest();
                    }}
                    viewabilityConfig={VIEW}
                    onViewableItemsChanged={({ viewableItems }) => {
                      publishVisibleMessages(viewableItems.map((v) => messageIdOf(v.item as ChatItem)));
                      onVisibleIdsChange?.(viewableItems.map((v) => (v.item as ChatItem).id));
                    }}
                    scrollEventThrottle={32}
                    showsVerticalScrollIndicator={false}
                    style={listShown ? styles.fill : styles.placing}
                  />
                </FollowScrollContext>
                {heldLayer}
              </SwipeReplyGroup>
            </RevealRangeContext>
          </RevealTopContext>
        ) : null}
        {/* animates with the follower's spring so its scrolls reach the screen frame by frame (./FollowCommit.tsx) */}
        <FollowCommit />
        {/* its own slot, so the same views fade out over the list as your first message arrives */}
        {!items.length || leaving ? (
          <ExitLayer fading={exit === "fading"} pointerEvents={leaving ? "none" : "auto"} style={!items.length ? styles.fill : StyleSheet.absoluteFill}>
            <Animated.View style={[styles.fill, styles.emptyBox, { paddingTop: emptyTop, paddingBottom: EMPTY_CLEAR + under }]}>{empty}</Animated.View>
          </ExitLayer>
        ) : null}
        {/* prose fades out above the composer (clear when empty, so the wash beneath stays under the glass) */}
        {fade}
        <View style={[styles.jump, underStyles.jump]} pointerEvents="box-none">
          {/* not while the list is still placing itself under the bones: its offset is not yet the end, and the circle would flash */}
          {jump}
        </View>
      </View>
      <Animated.View
        ref={composerRef as never}
        // iOS: the capsule takes the system bar's edges (measured), so Chat's bottom stack is flush like
        // the accessory on the other tabs; bubbles and cards above keep the 16 pt gutter
        style={[styles.composerPad, { maxWidth: dockMax(colMax) }, Platform.OS === "ios" && { paddingHorizontal: barInset }, padLift]}
      >
        {/* only the composer is measured: the padded view around it changes height with every frame of the keyboard, and a layout per frame is the lag */}
        <View onLayout={onComposerLayout}>
          <SendHostContext value={sendHere}>{composer}</SendHostContext>
        </View>
      </Animated.View>
    </KeyboardColumn>
  );
}

/**
 * The native ScrollView under KeyboardChatScrollView, with `contentOffset` declared as an animated prop.
 *
 * Why: two writers share the ScrollView's `contentOffset` prop. Legend sets it once at mount
 * (`initialScrollAtEnd`, computed before the viewport is measured: ~300 pt here) and never changes it; keyboard-controller
 * moves the list on keyboard show/hide by animating it (Reanimated `useAnimatedProps`, iOS), but leaves
 * the key out of its first evaluation. Reanimated 4.7 hands animated props that sit idle for 1 s back to
 * React (FORCE_REACT_RENDER_FOR_SETTLED_ANIMATIONS) and files keys it doesn't know as style, so the
 * keyboard's offset was dropped and the next React commit put Legend's mount offset back; Fabric applies
 * any change to `contentOffset`, so the list snapped from 560 to 300 mid-reply. Declaring the
 * key here (holding Legend's mount value, never updated, so it never moves the list itself) makes that
 * hand-back keep whatever offset the keyboard last set, and React never re-applies a stale one.
 */
type ScrollProps = ComponentProps<typeof Animated.ScrollView>;
const TranscriptScrollView = forwardRef<Animated.ScrollView, ScrollProps>(function TranscriptScrollView({ animatedProps, contentOffset, ...rest }, ref) {
  // Legend passes a plain point (or nothing); its value at mount is the one to keep
  const [mountOffset] = useState(() => contentOffset as ScrollViewProps["contentOffset"]);
  const offsetProps = useAnimatedProps<ScrollViewProps>(() => ({ contentOffset: mountOffset }));
  // the animated ref the follower scrolls by (./useEndFollower.ts) and the list's own ref are the one scroll view
  const followRef = use(FollowScrollContext);
  // PageUp, PageDown and the D-pad's up and down scroll the thread on a phone with a keyboard, while its screen is in front (@/ui/scroll-keys; Android's native side takes them)
  const scrollKeys = useScrollKeys(useScreenFocused());
  const both = useCallback(
    (node: ComponentRef<typeof Animated.ScrollView> | null) => {
      followRef?.(node);
      scrollKeys(node);
      if (typeof ref === "function") ref(node);
      else if (ref) ref.current = node;
    },
    [followRef, ref, scrollKeys],
  );
  return <Animated.ScrollView ref={both} {...rest} animatedProps={animatedProps ? [animatedProps, offsetProps] : offsetProps} />;
});

const styles = StyleSheet.create({
  fill: { flex: 1 },
  placing: { flex: 1, opacity: 0 },
  column: { width: "100%", alignSelf: "center" },
  emptyBox: { justifyContent: "center" },
  fade: { position: "absolute", start: 0, end: 0, bottom: 0, height: phoneFade(Platform.OS) },
  // Android: the capsule's edges line up with the bubbles and cards above it and with SyloNav (16)
  composerPad: {
    paddingHorizontal: layout.gutter.compact,
    paddingTop: COMPOSER_TOP_PAD,
    width: "100%",
    alignSelf: "center",
  },
  // the circle rests on the composer's top, which is `under` above the list's own bottom edge (its `bottom` is set where it is drawn)
  jump: { position: "absolute", height: JUMP_ROOM, start: 0, end: 0, alignItems: "center", justifyContent: "flex-end" },
});
