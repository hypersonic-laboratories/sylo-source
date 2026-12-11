// From sylo3-rs app/src/features/thread/ChatList.tsx @ fe58b765
/**
 * The transcript list (Android and iOS): a FlatList turned upside down, so a hard load and every send rest at the bottom,
 * and the thread grows upward without the position jumping. `data` is newest first; `ListHeaderComponent` is the bottom
 * (typing dots), `ListFooterComponent` the top. The web has its own (ChatList.web.tsx): an upside-down scroller on a
 * browser reverses the wheel, the arrow and page keys and Space wherever the pointer is not over a row.
 *
 * NEW MESSAGES MUST NOT MOVE A READER WHO IS ELSEWHERE. Upside down, the newest row is at offset 0: every row added there
 * (a reply, a tool call of a desktop session at work, which comes every few seconds) and every pixel a streaming reply
 * grows pushed everything above it up by that much under a reader scrolled back — the "jumping" a reader saw reading far up a
 * long session. `maintainVisibleContentPosition` holds the first visible row still instead; within `autoscrollToTopThreshold`
 * of the bottom the list follows the new row, as a reader at the bottom expects.
 *
 * PINNED FOLLOWS, NOT PINNED NEVER MOVES (scrollAnchor.ts has the rules, tested). Within PINNED_WITHIN of the bottom the list has
 * no `maintainVisibleContentPosition` at all: upside down, offset 0 IS the bottom, so growth there follows by itself, with no
 * animated scroll started on every delta of a streaming reply (the autoscroll threshold re-started one each time). A step
 * above it the prop is on and holds the row being read still; and the two things it cannot see are done here: the viewport
 * changing height (the keyboard opening or closing shortens it from the bottom edge, which the content is anchored to, so a
 * reader up the thread is moved by what was lost, `offsetAfterViewportChange`), and a send or the pill, which pin.
 *
 * OPENED AT A MESSAGE, THE READER SEES THAT MESSAGE FIRST AND NOTHING ELSE BEFORE IT. On a real long thread (pictures,
 * code, cards that measure late, a first read over the tunnel taking seconds) the list used to show the newest end, then
 * a guess at the row from average heights, then the row once its neighbours had measured — 0.1.48's owner test saw it
 * rest two screens below the message for 7 s, and on a cold start jump up to it at 6 s (coordinator/rs-search/fix1).
 * Now the list is drawn but not shown while the window is read (`seeking`) and until the row is on screen and the
 * heights around it have stopped changing (`landed`); every height change until the reader's first touch puts the row
 * back where it was asked to be.
 */

import { t } from "@lingui/core/macro";
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import { ActivityIndicator, FlatList, type NativeScrollEvent, type NativeSyntheticEvent, StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { wantsOlderPage } from "../data/history";
import type { ChatListHandle, ChatListProps } from "./chatListTypes";
import { land, landTracing } from "./landTrace";
import { countRender } from "./renderCount";
import { growthOfReadRow, HANDS_ON_WITHIN, isPinned, offsetAfterViewportChange } from "./scrollAnchor";
import { useStable } from "./useStable";

export type { ChatListHandle, ChatListProps };

/** After a send or the pill, the list keeps asking for the bottom for this long (the new row is still being drawn). */
const FOLLOW_MS = 800;
/** The row asked for counts as landed once it is on screen and nothing has changed height for this long. */
const SETTLED_MS = 220;
/** Shown by this long after the row was handed over, landed or not (a row that never measures must not hide the thread). */
const SHOW_BY_MS = 5000;
/** Heights that change after this long, untouched, no longer move the reader back to the row. */
const REPIN_FOR_MS = 15_000;

export function ChatList<T>({
  data,
  keyExtractor,
  renderItem,
  contentContainerStyle,
  ListHeaderComponent,
  ListFooterComponent,
  ref,
  onNearOldest,
  onNearNewest,
  hasOlder,
  loadingOlder,
  olderFailed,
  anchor,
  seeking,
  onLanded,
  onTouched,
  onPinnedChange,
  onPlace,
}: ChatListProps<T>) {
  useLanguageUpdates();
  countRender("ChatList");
  const { colors } = useTheme();
  const list = useRef<FlatList<T>>(null);
  const pinned = useRef(true);
  // the same fact as `pinned`, as state: the list holds the reader's row still only while they are up the thread
  const [atBottom, setAtBottom] = useState(true);
  /** Until this time (ms) a send or the pill has asked for the bottom, and rows still being drawn must not undo it. */
  const followUntil = useRef(0);
  /** A finger is on the list, or it is still coasting from a flick: the reader is steering, growth must not pull it back. */
  const handsOn = useRef(false);
  const keys = useMemo(() => data.map(keyExtractor), [data, keyExtractor]);
  const onPinnedChangeRef = useRef(onPinnedChange);
  onPinnedChangeRef.current = onPinnedChange;
  useImperativeHandle(
    ref,
    () => ({
      scrollToBottom: (animated = true) => {
        // a send (or the pill) pins at once: the row it adds must not be held off screen like new words under a reader
        followUntil.current = Date.now() + FOLLOW_MS;
        if (!pinned.current) {
          pinned.current = true;
          onPinnedChangeRef.current?.(true);
        }
        setAtBottom(true);
        list.current?.scrollToOffset({ offset: 0, animated });
      },
    }),
    [],
  );
  const onScroll = useStable((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    offset.current = e.nativeEvent.contentOffset.y;
    box.current = e.nativeEvent.layoutMeasurement.height;
    if (landTracing()) land("scroll", { y: Math.round(e.nativeEvent.contentOffset.y), h: Math.round(e.nativeEvent.contentSize.height) });
    // upside down: offset 0 is the bottom; with a hand on the list, any step away from it is the reader leaving
    judgePin(handsOn.current);
  });
  // The pin follows the offset: with a hand on the list only the very bottom counts, so once the hand is off the last offset has to be judged again
  // by the ordinary rule, or a reader who let go a few points above the bottom rests there with the arrow showing and no scroll event to clear it.
  const judgePin = useStable((hands: boolean) => {
    const at = isPinned(offset.current, hands ? HANDS_ON_WITHIN : undefined);
    // our own glide down passes through "up the thread" on its way: that is not the reader leaving
    if (!at && Date.now() < followUntil.current) return;
    if (at !== pinned.current) {
      pinned.current = at;
      setAtBottom(at);
      onPinnedChange?.(at);
    }
  });
  // Opened at a message: bring its row into view, keep it there, and show the list only once it is.
  // Until the row is reached the list sits at its newest end (offset 0), where "near the newest" is true: asking for newer
  // pages then would pull the tail in under a reader who has not been taken to the message yet (measured on Android: the
  // list came to rest anywhere from the message to several pages below it, and a retry that kept the index it first
  // computed aimed at the wrong row once those pages arrived). So after an anchor, newer pages wait until the reader first
  // touches the list; every attempt to reach the row looks it up by key again.
  const tries = useRef(0);
  const holdNewer = useRef(false);
  const offset = useRef(0);
  const box = useRef(0);
  const contentH = useRef(0);
  const keysRef = useRef(keys);
  keysRef.current = keys;
  // the row being brought up and held, until the reader's first touch
  const anchorKey = useRef<string | null>(null);
  const anchorAt = useRef(0);
  // (mounted with an anchor already set — the window came before the thread's first read — it starts hidden too)
  const [landed, setLanded] = useState(!anchor);
  const landedRef = useRef(!anchor);
  const targetSeen = useRef(false);
  const settle = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showBy = useRef<ReturnType<typeof setTimeout> | null>(null);
  // the row asked for is drawn in a box that reports its height (the latest anchor's row keeps it, so it never remounts)
  const [wrapKey, setWrapKey] = useState<string | null>(anchor?.key ?? null);
  const targetHeight = useRef(0);
  const wrapKeyRef = useRef(wrapKey);
  wrapKeyRef.current = wrapKey;
  /** The row nearest the bottom of those on screen: the one the reader is in. */
  const readIndex = useRef(0);
  const onLandedRef = useRef(onLanded);
  onLandedRef.current = onLanded;
  // a new anchor holds the newer pages back, and hides the list, from the first render it is in, not from the effect after it
  const lastAnchor = useRef(anchor);
  if (anchor !== lastAnchor.current) {
    lastAnchor.current = anchor;
    if (anchor) {
      holdNewer.current = true;
      if (landedRef.current) {
        landedRef.current = false;
        setLanded(false);
      }
    }
  }
  const finish = (why: string) => {
    if (settle.current) clearTimeout(settle.current);
    if (showBy.current) clearTimeout(showBy.current);
    settle.current = showBy.current = null;
    if (landedRef.current) return;
    landedRef.current = true;
    setLanded(true);
    land("landed", { why });
    onLandedRef.current?.();
  };
  const seek = () => {
    const key = anchorKey.current;
    if (!key) return;
    const index = keysRef.current.indexOf(key);
    land("seek", { index, of: keysRef.current.length });
    if (index < 0) return;
    // a message taller than most of the screen is shown from its first line (centred, the reader saw only its middle);
    // upside down, viewPosition 1 puts the row's top at the top of the list
    const tall = targetHeight.current > box.current * 0.7 && box.current > 0;
    list.current?.scrollToIndex({ index, viewPosition: tall ? 1 : 0.5, animated: false });
  };
  // landed = the row is on screen and nothing has changed height for SETTLED_MS since the last time it was put there
  const settleSoon = () => {
    if (landedRef.current || !targetSeen.current) return;
    if (settle.current) clearTimeout(settle.current);
    settle.current = setTimeout(() => finish("settled"), SETTLED_MS);
  };
  useEffect(() => {
    if (!anchor) return;
    if (keys.indexOf(anchor.key) < 0) return;
    tries.current = 0;
    anchorKey.current = anchor.key;
    if (wrapKey !== anchor.key) {
      targetHeight.current = 0;
      setWrapKey(anchor.key);
    }
    anchorAt.current = Date.now();
    targetSeen.current = false;
    holdNewer.current = true;
    if (showBy.current) clearTimeout(showBy.current);
    showBy.current = setTimeout(() => finish("timeout"), SHOW_BY_MS);
    seek();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new anchor is the only trigger; seek reads the latest keys through a ref
  }, [anchor]);
  useEffect(
    () => () => {
      if (settle.current) clearTimeout(settle.current);
      if (showBy.current) clearTimeout(showBy.current);
    },
    [],
  );
  // a height changed (a row measured, a picture loaded, rows read in): until the reader touches the list, put the row back
  const onContentSizeChange = useStable((_w: number, h: number) => {
    land("content", { h: Math.round(h), rows: keysRef.current.length });
    contentH.current = h;
    // pinned (or asked to be): growth at the bottom keeps the bottom in view, whatever drew late
    if (!anchorKey.current && !handsOn.current && (pinned.current || Date.now() < followUntil.current) && offset.current > 0.5) {
      list.current?.scrollToOffset({ offset: 0, animated: false });
    }
    if (!anchorKey.current || Date.now() - anchorAt.current > REPIN_FOR_MS) return;
    seek();
    settleSoon();
  });
  // whether the row asked for is on screen
  const placeRef = useRef(onPlace);
  placeRef.current = onPlace;
  const onViewable = useRef(({ viewableItems }: { viewableItems: { key: string; index: number | null }[] }) => {
    const want = anchorKey.current;
    const at = viewableItems.map((v) => v.index).filter((i): i is number => i !== null);
    if (at.length) readIndex.current = Math.min(...at);
    // upside down: the highest index is the top of the view; a reader at the foot has no place, and the list says nothing then
    const top = viewableItems.find((v) => v.index === Math.max(...at));
    if (top && !pinned.current && !anchorKey.current) placeRef.current?.(top.key);
    if (landTracing()) {
      const idx = viewableItems.map((v) => v.index ?? -1);
      land("viewable", {
        target: want ? viewableItems.some((v) => v.key === want) : null,
        targetIndex: want ? keysRef.current.indexOf(want) : -1,
        from: Math.min(...idx),
        to: Math.max(...idx),
      });
    }
    if (!want) return;
    targetSeen.current = viewableItems.some((v) => v.key === want);
    if (targetSeen.current) settleSoon();
  }).current;
  // the reader's first touch ends the hold; one who is already near the newest end then gets the page that was held back
  const released = useStable(() => {
    followUntil.current = 0; // a finger on the list ends any glide to the bottom
    handsOn.current = true;
    if (!holdNewer.current) return;
    holdNewer.current = false;
    anchorKey.current = null;
    finish("touched");
    onTouched?.();
    if (offset.current < Math.max(box.current, 400)) onNearNewest?.();
  });
  const handsOff = useStable((e?: NativeSyntheticEvent<NativeScrollEvent>) => {
    handsOn.current = false;
    if (e?.nativeEvent?.contentOffset) offset.current = e.nativeEvent.contentOffset.y;
    judgePin(false);
  });
  // a drag that ends in a flick keeps the list moving: the momentum's own end says the hands are off
  const endDrag = useStable((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    if (Math.abs(e.nativeEvent.velocity?.y ?? 0) < 0.05) {
      handsOn.current = false;
      offset.current = e.nativeEvent.contentOffset.y;
      judgePin(false);
    }
  });
  // the list is a pure component: handlers and the row renderer keep one identity (they read the latest through refs), so a
  // render of this component that changes no data does not make the list lay its rows out again
  const onLayout = useCallback((e: { nativeEvent: { layout: { height: number } } }) => {
    const next = e.nativeEvent.layout.height;
    const prev = box.current;
    box.current = next;
    // the keyboard (or the composer growing a line) changed the viewport: hold the reader's row where it was
    if (prev > 0 && Math.abs(prev - next) >= 1 && !anchorKey.current && !pinned.current && Date.now() >= followUntil.current) {
      const to = offsetAfterViewportChange(offset.current, prev, next);
      if (to !== offset.current) {
        offset.current = to;
        list.current?.scrollToOffset({ offset: to, animated: false });
      }
    }
  }, []);
  const onStartReached = useStable(() => {
    if (!holdNewer.current) onNearNewest?.();
  });
  const onScrollToIndexFailed = useStable((info: { index: number; highestMeasuredFrameIndex: number; averageItemLength: number }) => {
    land("seek-failed", { index: info.index, measured: info.highestMeasuredFrameIndex, avg: Math.round(info.averageItemLength) });
    if (tries.current++ > 8) return;
    list.current?.scrollToOffset({ offset: info.averageItemLength * info.index, animated: false });
    setTimeout(seek, 60);
  });
  // every row reports its height: the one the reader is inside growing at its end carries them along unless put back
  const heights = useRef(new Map<string, number>());
  const rowGrew = useStable((key: string, h: number) => {
    const prev = heights.current.get(key);
    heights.current.set(key, h);
    if (key === wrapKeyRef.current) targetHeight.current = h;
    if (pinned.current || anchorKey.current || handsOn.current || Date.now() < followUntil.current) return;
    const by = growthOfReadRow(keysRef.current.indexOf(key), readIndex.current, prev, h);
    if (by === 0) return;
    const to = Math.max(0, offset.current + by);
    offset.current = to;
    list.current?.scrollToOffset({ offset: to, animated: false });
  });
  const renderRow = useCallback(
    ({ item }: { item: T }) => {
      const key = keyExtractor(item);
      return <View onLayout={(e) => rowGrew(key, e.nativeEvent.layout.height)}>{renderItem(item)}</View>;
    },
    [keyExtractor, renderItem, rowGrew],
  );
  // KEEP PAGING WHILE THE READER IS NEAR THE TOP. `onEndReached` is an edge: it speaks once per length of the content, so an ask
  // that was dropped (a page already on its way) or that failed left the reader at the top of a thread with more above it and
  // nothing that would ask again until a nudge down and back. Whenever the reader is near the top, more history exists and
  // nothing is on its way, ask: after a page lands, after a failure's Retry, after a burst that ended at the top.
  const asksOlder = useRef(onNearOldest);
  asksOlder.current = onNearOldest;
  useEffect(() => {
    // after the new rows have been laid out: the content height read right at the render is the one from before them
    const t = setTimeout(() => {
      if (anchorKey.current || holdNewer.current || contentH.current <= 0) return;
      const fromTop = contentH.current - offset.current - box.current;
      if (wantsOlderPage({ hasOlder: !!hasOlder, loading: !!loadingOlder, failed: !!olderFailed, fromTop, viewport: box.current })) asksOlder.current?.();
    }, 150);
    return () => clearTimeout(t);
  }, [hasOlder, loadingOlder, olderFailed, data.length]);
  const hidden = !!seeking || !landed;
  // follows the reader's scroll place (pinned or not), never a hold or the layout key
  const keepPlace = atBottom ? undefined : MAINTAIN;
  return (
    <View style={styles.fill}>
      <FlatList
        ref={list}
        inverted
        style={hidden ? styles.hidden : null}
        data={data}
        keyExtractor={keyExtractor}
        renderItem={renderRow}
        contentContainerStyle={contentContainerStyle}
        ListHeaderComponent={ListHeaderComponent}
        ListFooterComponent={ListFooterComponent}
        keyboardDismissMode="interactive"
        keyboardShouldPersistTaps="handled"
        // a coding session's rows are heavier than RS's, so fewer are kept mounted around the screen than RS's 24 and 11
        initialNumToRender={12}
        maxToRenderPerBatch={12}
        windowSize={7}
        maintainVisibleContentPosition={keepPlace}
        onLayout={onLayout}
        onScroll={onScroll}
        scrollEventThrottle={64}
        // upside down, the end of the data is the top of the thread: older history
        onEndReached={onNearOldest}
        onEndReachedThreshold={1.5}
        onStartReached={onStartReached}
        onStartReachedThreshold={1}
        onScrollBeginDrag={released}
        onMomentumScrollBegin={released}
        onMomentumScrollEnd={handsOff}
        onScrollEndDrag={endDrag}
        onContentSizeChange={onContentSizeChange}
        onViewableItemsChanged={onViewable}
        onScrollToIndexFailed={onScrollToIndexFailed}
      />
      {hidden ? (
        <View style={[StyleSheet.absoluteFill, styles.cover]} pointerEvents="none" accessibilityLabel={t`Opening the message`} accessibilityRole="progressbar">
          <ActivityIndicator color={colors.text.tertiary} />
        </View>
      ) : null}
    </View>
  );
}

// up the thread: the row first in view keeps its place while rows change height around it
const MAINTAIN = { minIndexForVisible: 0 } as const;

const styles = StyleSheet.create({
  fill: { flex: 1 },
  hidden: { opacity: 0 },
  cover: { alignItems: "center", justifyContent: "center" },
});
