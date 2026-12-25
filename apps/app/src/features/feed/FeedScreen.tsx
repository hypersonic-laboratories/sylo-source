/**
 * Feed: what your Sylo found and wrote for you, as one stream. List screen; the route file (app/(app)/feed/index.tsx) only renders this.
 *
 * DESIGN INTENT
 *  1. A large "Feed" title and one reverse-chronological column of posts on the canvas, with no cards, no dividers, no
 *     search or filters, and no header. A post is the topic icon, the headline across the column, the body, the sources and one row of actions
 *     (./FeedPost.tsx). Over the posts there is one small control (./FeedParts.tsx `CustomizeFeed`): "Customize feed" until the person has
 *     written their own, then one line of what the feed covers; the posts start at once.
 *  2. Posts arrive on their own: the app asks for an update (silent) whenever it opens, comes to the front or the Feed stays open, and the edge
 *     decides whether it is time (./edition.ts `openDue`); a pull asks for one. A new post lands on top, and the rest follow as they are written.
 *     A pull says "Refreshing…" until the first new post comes or the update ends, and it always ends (./pull-run.ts): within three minutes by the clock.
 *     What came of a pull is one muted line over the list (./model.ts `updateNotice`, ./live.ts): "Nothing new right now" over posts,
 *     that it was just updated, why a pull was held back (too many, or no Sparks left), or that it could not finish, with a quiet "Try again".
 *  3. Loading is honest: bones in the post's own shape while the very first page is on its way (never an empty list that fills); one post's
 *     bones under "Getting your first posts…" while a feed with nothing in it is on its first update.
 *  4. The last edition stays: leaving the Feed, a dropped connection or the app in the background never takes the posts off the screen
 *     (./edition.ts); the page for "offline", "waiting" and the rest shows only where there is nothing at all to show, and, where the person can
 *     do something, offers it (Update now, Try again). A failure that will not mend itself (refused, signed out, app too old) is not a blip:
 *     the posts stay with one calm line over them (./model.ts `standingNote`). There is no "paused" state: a feed updates while one of the person's devices is open.
 *  5. One screen, two sources (./source.ts): your Sylo's feed, or the sample-data build's samples.
 *
 * The posts are rows of a virtualised list (ui/list-place/PlaceList.tsx): a phone draws the posts near the screen, not the whole stream, and a
 * post's pictures are asked for only when its row is drawn (./FeedPictures.tsx). The title, the controls and the state pages are the list's header.
 *
 * Dev (headless, the sample-data build): ?state=new|default|many|empty|loading|generating|locked|offline|unavailable|busy · ?y=<offset>|end · ?rm=1 ·
 * ?pictures=coming|gone (the pictures still on their way for five seconds, or two of them gone for good) · ?notice=nothing|just|many|spent|timeout (the line over the list)
 */

import type { LegendListRef } from "@legendapp/list/react-native";
import { t } from "@lingui/core/macro";
import { useLocalSearchParams } from "expo-router";
import { memo, useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { type NativeScrollEvent, type NativeSyntheticEvent, RefreshControl, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MOCK } from "@/api";
import { setA11yOverride, useTheme } from "@/design";
import { useDevScroll } from "@/dev/useDevScroll";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PAGE_SCROLL, PageFrame, usePageFrame } from "@/nav/frame";
import { NavVeil } from "@/nav/NavVeil";
import { TabHeader, useTabPullOffset } from "@/nav/TabHeader";
import { TabTitle } from "@/nav/TabTitle";
import { useScrollEdge, withEdgeSizes } from "@/nav/useScrollEdge";
import { useScrollTop } from "@/nav/useScrollTop";
import { useAgentName } from "@/state/onboarding";
import { PlaceList } from "@/ui/list-place/PlaceList";
import { Skeleton } from "@/ui/Skeleton";
import { Toast } from "@/ui/Toast";
import { useNow } from "../things/useNow";
import { useFeedBrief } from "./brief-store";
import { FeedBones, FirstPosts, RefreshingLine } from "./FeedBones";
import { CustomizeFeed, Notice, StatePage } from "./FeedParts";
import { FeedPost } from "./FeedPost";
import { FeedStart } from "./FeedStart";
import { look } from "./media-store";
import { PictureViewer } from "./PictureViewer";
import type { FeedSampleSet } from "./sample-store";
import type { FeedRow } from "./shape";
import { useFeedSource } from "./source";
import { showsStart } from "./start";
import { useFeedStart } from "./start-store";
import { JUST_UPDATED, NOTHING_NEW, OUT_OF_SPARKS, REFRESH_HINT, REFRESH_LABEL, REFRESH_TIMED_OUT, stateWords, TOO_MANY_PULLS, TRY_AGAIN } from "./words";

// `__DEV__` first, so Metro drops the samples from what ships (samples-not-shipped.guard.test.ts)
const samples = __DEV__ && MOCK ? (require("./sample-store") as typeof import("./sample-store")) : undefined;
const pictures = __DEV__ && MOCK ? (require("./sample-pictures") as typeof import("./sample-pictures")) : undefined;

/** Dev: the lines over the list that the samples cannot reach by pulling (they never find "nothing new" or run out of Sparks). */
const devNotices = () =>
  ({ nothing: NOTHING_NEW(), just: JUST_UPDATED(), many: TOO_MANY_PULLS(), spent: OUT_OF_SPARKS(), timeout: REFRESH_TIMED_OUT() }) as const;

/** pt from the end of the list where the next page is asked for. */
const MORE_AT = 800;
/** About a post with a few lines and no picture: the list measures each row as it draws it. */
const ROW_ESTIMATE = 260;
/** How much of a row has to show for its pictures to be asked for (the list draws a little past the screen). */
const VIEWABLE = { itemVisiblePercentThreshold: 1 };

export function FeedScreen() {
  useLanguageUpdates();
  const params = useLocalSearchParams<{ state?: string; y?: string; rm?: string; pictures?: string; notice?: string }>();
  const source = useFeedSource();
  const now = useNow();
  const name = useAgentName();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const frame = usePageFrame();
  const listRef = useRef<LegendListRef>(null);
  // the list scrolls by offset, where the tab's top press and the dev scroll ask for `scrollTo`
  const scrollRef = useMemo(
    () => ({ current: { scrollTo: ({ y, animated }: { y: number; animated: boolean }) => void listRef.current?.scrollToOffset({ offset: y, animated }) } }),
    [],
  );
  const devScroll = useDevScroll(params.y, scrollRef);
  useScrollTop("feed", scrollRef);
  const [viewing, setViewing] = useState<{ id: string; index: number } | null>(null);
  // the pictures on the screen are asked for first when many are asked for again (a new connection)
  const looked = useRef("");
  // how many posts are wholly above the screen, so a failed picture there keeps its place (updated by the list's viewability; see `Passed`)
  const [passed] = useState(passedStore);

  // dev: stand the samples in a state, force Reduce Motion (headless verification)
  useEffect(() => {
    if (!__DEV__) return;
    if (params.rm === "1") setA11yOverride({ reduceMotion: true });
    if (samples && params.state) samples.useFeedSamples.getState().load(params.state as FeedSampleSet);
    if (samples && params.notice && params.notice in devNotices())
      samples.useFeedSamples.setState({ notice: devNotices()[params.notice as keyof ReturnType<typeof devNotices>] });
    if (pictures && (params.pictures === "coming" || params.pictures === "gone")) pictures.seedSamplePictures(params.pictures);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // the Feed instructions sheet reads the brief and saves through here
  const publish = useFeedBrief((s) => s.publish);
  const { brief, saveBrief } = source;
  useEffect(() => {
    publish({ text: brief?.text, edited: brief?.edited ?? true, save: saveBrief });
    return () => publish({ text: undefined, edited: true, save: null });
  }, [brief?.text, brief?.edited, saveBrief, publish]);

  // Why a ref: a row is a memoised piece of a virtualised list, and must not be drawn again for a new closure every time the page is.
  const sourceRef = useRef(source);
  sourceRef.current = source;

  // While the first post is being written the feed is not "nothing yet": the post being written says so.
  const words = source.phase === "empty" && (source.generating || source.refreshing) ? null : stateWords(source.phase, name, source.setupWords ?? undefined);
  // the one small control over the posts, only where there is a feed to steer
  const canSteer = (source.phase === "ready" || source.phase === "empty") && saveBrief !== null && !source.blocked;
  // the pull's other way in on the web, where a page cannot be pulled: a button in the header, over the same request
  // a feed still on its starting words knows nothing of the person: one block asks what they are into (./FeedStart.tsx)
  const startHidden = useFeedStart((s) => s.hidden);
  const showStart = showsStart({ steerable: canSteer, edited: brief?.edited, hidden: startHidden });
  const refreshButton = (source.phase === "ready" || source.phase === "empty") && !source.blocked;
  // the next page is asked for near the end (a list's own onEndReached fires on a short list too, which would read page after page at once)
  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement } = e.nativeEvent;
    const current = sourceRef.current;
    if (current.more && !current.loadingMore && contentSize.height - contentOffset.y - layoutMeasurement.height < MORE_AT) current.loadMore();
  }, []);
  const scrolled = useScrollEdge(onScroll);
  const pullTop = useTabPullOffset();
  // the rows the list holds: a post each, and none while the page is a state of its own
  const rows = useMemo(() => (words !== null ? [] : source.posts), [words, source.posts]);
  const onViewable = useCallback(
    ({ viewableItems }: { viewableItems: { item: FeedRow | undefined; index?: number | null }[] }) => {
      // the rows wholly above the screen: a picture that failed keeps its place in them, so nothing closes up over the reader's head. The first
      // row the list still shows is the top of the screen, and every row before it has gone past it.
      const first = viewableItems.reduce((low, each) => Math.min(low, each.index ?? Number.POSITIVE_INFINITY), Number.POSITIVE_INFINITY);
      passed.set(Number.isFinite(first) ? first : 0);
      const seen = viewableItems.flatMap((each) => (each.item?.media ?? []).map((picture) => picture.id));
      const key = seen.join(",");
      if (key !== looked.current) {
        looked.current = key;
        look(seen);
      }
    },
    [passed],
  );
  const remove = useCallback((row: FeedRow) => sourceRef.current.remove(row.id), []);
  const picture = useCallback((row: FeedRow, index: number) => setViewing({ id: row.id, index }), []);
  const like = useCallback((row: FeedRow) => sourceRef.current.like?.(row.id), []);
  const dislike = useCallback((row: FeedRow) => sourceRef.current.dislike?.(row.id), []);
  const thumbs = source.like !== null;
  // the rows are drawn again only when the clock or a thumb changes, not when the page does (whether a row is past the screen, it reads itself)
  const drawnWith = useMemo(() => ({ now, liked: source.liked }), [now, source.liked]);
  const renderItem = useCallback(
    ({ item, index }: { item: FeedRow; index: number }) => (
      <PostRow
        row={item}
        now={drawnWith.now}
        liked={drawnWith.liked.has(item.id)}
        index={index}
        passed={passed}
        onDelete={remove}
        onPicture={picture}
        onLike={thumbs ? like : null}
        onDislike={thumbs ? dislike : null}
      />
    ),
    [drawnWith, passed, thumbs, remove, picture, like, dislike],
  );

  // the web's list holds its header in a block element, where the frame's own centring does nothing: this view is the flex parent it centres in
  // the web's stand-in for pulling the page down: the title's row has it beside a rail, the header row on a phone-width window
  const refresh = refreshButton ? { label: REFRESH_LABEL(), hint: REFRESH_HINT(), busy: source.refreshing, onPress: () => source.refresh("pull") } : undefined;
  const header = (
    <View style={styles.headerFill}>
      <PageFrame>
        <TabTitle refresh={refresh} />
        <View style={styles.top}>
          {canSteer ? (
            <View style={styles.steer}>
              <CustomizeFeed covers={brief?.edited === false ? undefined : brief?.text} />
            </View>
          ) : null}
          {showStart && saveBrief !== null ? <FeedStart save={saveBrief} /> : null}
          {source.standing === null ? null : (
            <View style={styles.steer}>
              <Notice words={source.standing} />
            </View>
          )}
          {source.notice === null ? null : (
            <View style={styles.steer}>
              <Notice words={source.notice} retry={source.noticeRetry === true ? { label: TRY_AGAIN(), onPress: () => source.refresh("pull") } : undefined} />
            </View>
          )}
          {source.phase === "loading" ? null : source.posts.length === 0 && (source.generating || source.refreshing) ? (
            <FirstPosts />
          ) : source.refreshing ? (
            <RefreshingLine />
          ) : null}
          {words !== null ? (
            <StatePage words={words} onAction={() => (source.phase === "empty" ? source.refresh("pull") : source.retry())} />
          ) : (
            <Skeleton loading={source.phase === "loading"} label={t`Loading your feed`} bones={<FeedBones />}>
              {null}
            </Skeleton>
          )}
        </View>
      </PageFrame>
    </View>
  );

  const page = (
    <PlaceList
      keepId="feed"
      // a list that fills after its bones fits the window at first, which is "the end" to a keeper that holds the end: it carried the filled list to the bottom
      keepsEnd={false}
      ref={listRef}
      {...PAGE_SCROLL}
      style={styles.fill}
      contentContainerStyle={StyleSheet.flatten([
        styles.content,
        { paddingHorizontal: frame.gutter, paddingTop: insets.top, paddingBottom: insets.bottom + CLEAR },
      ])}
      data={rows}
      extraData={drawnWith}
      keyExtractor={rowKey}
      renderItem={renderItem}
      estimatedItemSize={ROW_ESTIMATE}
      // a row holds its own press state: never reused for another post
      recycleItems={false}
      ListHeaderComponent={header}
      viewabilityConfig={VIEWABLE}
      onViewableItemsChanged={onViewable}
      refreshControl={
        (source.phase === "ready" || source.phase === "empty") && !source.blocked ? (
          <RefreshControl refreshing={source.pulling} onRefresh={() => source.refresh("pull")} progressViewOffset={pullTop} />
        ) : undefined
      }
      onScroll={scrolled.onScroll}
      scrollEventThrottle={16}
      {...withEdgeSizes(scrolled, devScroll)}
    />
  );

  // a delete or a thumbs down is taken back here, for six seconds
  const toast = (
    <Toast
      message={source.undo ? source.undo.words : null}
      action={{ label: t`Undo`, onPress: () => source.undo?.run() }}
      onDone={() => source.undo?.dismiss()}
      bottom={insets.bottom + 12}
    />
  );
  const viewer = (
    <PictureViewer
      row={viewing === null ? undefined : source.posts.find((p) => p.id === viewing.id)}
      index={viewing?.index ?? 0}
      onClose={() => setViewing(null)}
    />
  );

  return (
    <View style={[styles.fill, { backgroundColor: colors.bg.canvas }]}>
      {page}
      <NavVeil bottom={insets.bottom} />
      <TabHeader progress={scrolled.progress} refresh={refresh} />
      {toast}
      {viewer}
    </View>
  );
}

/**
 * How many posts are wholly above the screen, kept out of React's state: the list's viewability says so for every post a fling carries off the top,
 * several times a second, and as state each one drew the whole Feed again. A row reads only whether it is one of them, so a change draws the rows
 * that crossed the line and nothing else.
 */
type Passed = { get: () => number; set: (next: number) => void; subscribe: (heard: () => void) => () => void };

function passedStore(): Passed {
  let value = 0;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set: (next) => {
      if (next === value) return;
      value = next;
      for (const heard of listeners) heard();
    },
    subscribe: (heard) => {
      listeners.add(heard);
      return () => {
        listeners.delete(heard);
      };
    },
  };
}

/**
 * One post of the list: its pictures are asked for as its row is drawn, so none of a long stream is held for a screen that never shows it.
 * It is plain, with no layout or exit animation: the list places it, as Tasks' Done rows are (things/ThingsList.tsx). A deleted post's fade played
 * over the post that took its place, and a post the list let go of off screen played its exit too. A delete is a cut.
 */
const PostRow = memo(function PostRow({
  row,
  now,
  liked,
  index,
  passed,
  onDelete,
  onPicture,
  onLike,
  onDislike,
}: {
  row: FeedRow;
  now: number;
  liked: boolean;
  index: number;
  passed: Passed;
  onDelete: (row: FeedRow) => void;
  onPicture: (row: FeedRow, index: number) => void;
  onLike: ((row: FeedRow) => void) | null;
  onDislike: ((row: FeedRow) => void) | null;
}) {
  const past = () => index < passed.get();
  const away = useSyncExternalStore(passed.subscribe, past, past);
  return (
    <PageFrame>
      {/* a row is drawn only near the screen, so its pictures are asked for here and nowhere else; one the reader has scrolled past is away */}
      <FeedPost row={row} now={now} near away={away} onDelete={onDelete} onPicture={onPicture} liked={liked} onLike={onLike} onDislike={onDislike} />
    </PageFrame>
  );
});

const rowKey = (row: FeedRow) => row.id;

/** pt between the last post and the glass (the bar's own inset is in the safe area). */
const CLEAR = 24;

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { paddingTop: 4, paddingBottom: CLEAR },
  headerFill: { width: "100%" },
  top: { paddingTop: 4, width: "100%" },
  // the small control over the posts
  steer: { marginBottom: 20 },
});
