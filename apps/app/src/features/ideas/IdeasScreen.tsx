/**
 * Ideas: what your Sylo could do for you, as a short list of offers. List screen; the route file (app/(app)/ideas/index.tsx) only renders this.
 *
 * DESIGN INTENT
 *  1. One flat list: the "Ideas" title, a quiet row of section pills (All, Money, Time, Shopping, People, Health,
 *     Projects), then rows of an icon, an offer and a four-line body, a hairline between them (./IdeaCard.tsx). No cards-in-cards.
 *  2. A tap opens the idea's sheet (why I suggested it, what I'd do, the thumbs, Let's do it); a press and hold opens a menu with the same three
 *     acts. Let's do it opens Chat with the idea over the composer and a line ready in it, and sends nothing.
 *  3. An idea leaves the list when it is taken up or turned down, and Undo brings it back (a toast, which waits for this tab to be on screen).
 *  4. A new person gets a few "Getting started" ideas and a card that says ideas sharpen as I learn; a list with nothing on it says so and when
 *     the next ones come; loading is bones in the card's own shape; offline keeps the last list and says when it was read.
 *  5. One screen, two sources (./source.ts): your Sylo's ideas, or the sample-data build's samples.
 *
 * Dev (headless, the sample-data build): ?state=default|new|empty|loading|offline · ?section=money|time|shopping|people|health|projects · ?y=<offset>|end · ?rm=1
 */
import type { LegendListRef } from "@legendapp/list/react-native";
import { t } from "@lingui/core/macro";
import { router, useLocalSearchParams } from "expo-router";
import { memo, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RefreshControl, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MOCK } from "@/api";
import { announce, setA11yOverride, useScreenFocused, useTheme } from "@/design";
import { useDevScroll } from "@/dev/useDevScroll";
import { openInChat } from "@/features/things/handoff";
import { useLanguageUpdates } from "@/i18n/Provider";
import { type Frame, PAGE_SCROLL, usePageFrame } from "@/nav/frame";
import { NavVeil } from "@/nav/NavVeil";
import { TabHeader, useTabPullOffset } from "@/nav/TabHeader";
import { TabTitle } from "@/nav/TabTitle";
import { useScrollEdge, withEdgeSizes } from "@/nav/useScrollEdge";
import { useScrollTop } from "@/nav/useScrollTop";
import { PlaceList } from "@/ui/list-place/PlaceList";
import { Skeleton } from "@/ui/Skeleton";
import { Toast, toastOver } from "@/ui/Toast";
import { postTimeSpoken } from "../feed/time";
import { useNow } from "../things/useNow";
import { letsDoIt, takeBackLetsDo } from "./act";
import { type CardAct, type CardFrame, IdeaCard } from "./IdeaCard";
import { IdeaMenu } from "./IdeaMenu";
import { IdeaPills } from "./IdeaPills";
import { IdeasBones } from "./IdeasBones";
import { Notice, SharperCard, StatePage } from "./IdeasParts";
import { litPill, type Pill, pillsFor, shownFor } from "./model";
import type { IdeaSampleSet } from "./sample-store";
import type { Idea, IdeasSource } from "./shape";
import { useIdeasSource } from "./source";
import { useIdeaPill } from "./use-section";
import { inAbout, offlineLine, SOON_MS, sharperDraft, stateWords, WORDS, WRITING } from "./words";

// `__DEV__` first, so Metro drops the samples from what ships (samples-not-shipped.guard.test.ts)
const samples = __DEV__ && MOCK ? (require("./sample-store") as typeof import("./sample-store")) : undefined;

/** About the height of a card with a two-line offer and a four-line body: the list measures each row as it draws it. */
const ROW_ESTIMATE = 140;

/** One row of the list: an idea, whether a hairline goes over it, and whether a new person's note goes under it. */
type Row = { idea: Idea; hairline: boolean; sharper: boolean };

const startSharper = () => openInChat(sharperDraft());
const openIdea = (idea: Idea) => router.push({ pathname: "/idea", params: { idea: idea.id } });

export function IdeasScreen() {
  useLanguageUpdates();
  const params = useLocalSearchParams<{ state?: string; section?: string; y?: string; rm?: string }>();
  const source = useIdeasSource();
  const now = useNow();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const frame = usePageFrame();
  const listRef = useRef<LegendListRef>(null);
  const edge = useScrollEdge();
  const pullTop = useTabPullOffset();
  // the list scrolls by offset, where the tab's top press and the dev scroll ask for `scrollTo`
  const scrollRef = useMemo(
    () => ({ current: { scrollTo: ({ y, animated }: { y: number; animated: boolean }) => void listRef.current?.scrollToOffset({ offset: y, animated }) } }),
    [],
  );
  const devScroll = useDevScroll(params.y, scrollRef);
  useScrollTop("ideas", scrollRef);
  const pill = useIdeaPill((s) => s.pill);
  const choose = useIdeaPill((s) => s.choose);
  const [held, setHeld] = useState<{ idea: Idea; frame: CardFrame } | null>(null);

  // dev: stand the samples in a state, pick a pill, force Reduce Motion (headless verification)
  useEffect(() => {
    if (!__DEV__) return;
    if (params.rm === "1") setA11yOverride({ reduceMotion: true });
    if (samples && params.state) samples.useIdeaSamples.getState().load(params.state as IdeaSampleSet);
    if (params.section) choose(params.section as Pill);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const lit = litPill(source.ideas, pill);
  // a lit section filters into a new array each time; kept by its inputs so a page render does not rebuild every row
  const shown = useMemo(() => shownFor(source.ideas, lit), [source.ideas, lit]);
  // a list read earlier still shows while offline, under the line that says so; only an empty one gives way to the page
  const soon = source.nextAt !== null && source.nextAt - now < SOON_MS ? inAbout(source.nextAt, now) : undefined;
  const words = source.ideas.length > 0 ? null : stateWords(source.phase, soon);
  // why a ref: a row is a memoised piece of a virtualised list, and must not be drawn again for a new closure every time the page is
  const sourceRef = useRef(source);
  sourceRef.current = source;
  const act = useCallback((idea: Idea, what: CardAct) => {
    const current = sourceRef.current;
    if (what === "letsdo") letsDoIt(idea, current);
    else if (what === "like") {
      current.like(idea.id, true);
      if (idea.rating === "up") announce(t`Thumbs up removed`);
    } else current.dismiss(idea.id);
  }, []);
  const hold = useCallback((idea: Idea, f: CardFrame) => setHeld({ idea, frame: f }), []);

  // a new person's note sits under the first few ideas, so the first screen is the ideas themselves
  const sharperAt = source.phase === "new" && !source.writing ? Math.min(SHARPER_AFTER, shown.length) - 1 : -1;
  const rows = useMemo<Row[]>(
    () => (words !== null || source.phase === "loading" ? [] : shown.map((idea, i) => ({ idea, hairline: i > 0, sharper: i === sharperAt }))),
    [shown, words, source.phase, sharperAt],
  );
  // the rows are drawn again only when the clock or the hairline's colour change, not when the page does
  const drawnWith = useMemo(() => ({ now, separator: colors.separator }), [now, colors.separator]);
  const renderItem = useCallback(
    ({ item }: { item: Row }) => (
      <IdeaRow row={item} now={drawnWith.now} separator={drawnWith.separator} onOpen={openIdea} onHold={hold} onAct={act} onSharper={startSharper} />
    ),
    [drawnWith, hold, act],
  );

  const header = (
    <Framed frame={frame}>
      <TabTitle />
      <View style={styles.top}>
        {source.ideas.length > 0 ? <IdeaPills pills={pillsFor(source.ideas)} lit={lit} gutter={frame.gutter} onChoose={choose} /> : null}
        {source.phase === "offline" && source.readAt !== null ? <Notice words={offlineLine(postTimeSpoken(source.readAt, now))} /> : null}
        {source.writing && source.phase !== "offline" ? <Notice words={source.ideas.length > 0 ? WRITING.more : WRITING.first} /> : null}
        {words !== null ? (
          <StatePage words={words} onAction={source.retry} />
        ) : (
          <Skeleton loading={source.phase === "loading"} label={t`Loading your ideas`} bones={<IdeasBones />}>
            {null}
          </Skeleton>
        )}
      </View>
    </Framed>
  );

  const page = (
    <PlaceList
      keepId="ideas"
      // a list that fills after its bones fits the window at first, which is "the end" to a keeper that holds the end: it carried the filled list to the bottom
      keepsEnd={false}
      ref={listRef}
      {...PAGE_SCROLL}
      style={styles.fill}
      // the side gutters are each piece's own (`Framed`): on web the list lays its rows out apart from its header
      contentContainerStyle={StyleSheet.flatten([styles.content, { paddingTop: insets.top, paddingBottom: insets.bottom + CLEAR }])}
      data={rows}
      extraData={drawnWith}
      keyExtractor={rowKey}
      renderItem={renderItem}
      estimatedItemSize={ROW_ESTIMATE}
      // a row holds its own press state: never reused for another idea
      recycleItems={false}
      ListHeaderComponent={header}
      refreshControl={source.phase === "offline" ? <RefreshControl refreshing={false} onRefresh={source.retry} progressViewOffset={pullTop} /> : undefined}
      onScroll={edge.onScroll}
      scrollEventThrottle={16}
      {...withEdgeSizes(edge, devScroll)}
    />
  );

  const menu = (
    <IdeaMenu
      idea={held?.idea ? (source.ideas.find((i) => i.id === held.idea.id) ?? null) : null}
      frame={held?.frame ?? null}
      now={now}
      onAct={act}
      onClose={() => setHeld(null)}
    />
  );

  return (
    <View style={[styles.fill, { backgroundColor: colors.bg.canvas }]}>
      {page}
      <NavVeil bottom={insets.bottom} />
      <TabHeader progress={edge.progress} />
      <UndoToast source={source} bottom={toastOver(insets.bottom)} />
      {menu}
    </View>
  );
}

/**
 * An idea that left is taken back here, for six seconds once this tab is the one on screen (Let's do it leaves for Chat first). Its own piece so that
 * the tab coming to the front draws the toast again and not the page.
 */
function UndoToast({ source, bottom }: { source: IdeasSource; bottom: number }) {
  const focused = useScreenFocused();
  return (
    <Toast
      message={focused && source.undo ? source.undo.words : null}
      action={{
        label: t`Undo`,
        onPress: () => {
          if (source.undo?.words === WORDS.took) takeBackLetsDo();
          source.undo?.run();
        },
      }}
      onDone={() => source.undo?.dismiss()}
      bottom={bottom}
    />
  );
}

/** A card with its hairline over it (edge to edge on the phone) and, for a new person, the note under it. */
const IdeaRow = memo(function IdeaRow({
  row,
  now,
  separator,
  onOpen,
  onHold,
  onAct,
  onSharper,
}: {
  row: Row;
  now: number;
  separator: string;
  onOpen: (idea: Idea) => void;
  onHold: (idea: Idea, frame: CardFrame) => void;
  onAct: (idea: Idea, act: CardAct) => void;
  onSharper: () => void;
}) {
  const frame = usePageFrame();
  const bleed = frame.shared ? 0 : frame.gutter;
  const line = <View style={[styles.hairline, { backgroundColor: separator, marginHorizontal: -bleed }]} />;
  return (
    <Framed frame={frame}>
      {row.hairline ? line : null}
      <IdeaCard idea={row.idea} now={now} onOpen={onOpen} onHold={onHold} onAct={onAct} />
      {row.sharper ? (
        <>
          {line}
          <SharperCard onAct={onSharper} />
        </>
      ) : null}
    </Framed>
  );
});

/** The page's gutters and frame around one piece of the list (nav/frame.ts), as they were around the whole page. */
function Framed({ frame, children }: { frame: Frame; children: ReactNode }) {
  // why paddingLeft/Right, not paddingHorizontal: the list spreads some styles onto a DOM element, where the shorthand is dropped
  const gutter = { paddingLeft: frame.gutter, paddingRight: frame.gutter };
  if (!frame.shared) {
    return (
      <View style={gutter}>
        <View style={frame.frame}>{children}</View>
      </View>
    );
  }
  return (
    <View style={gutter}>
      <View style={frame.frame}>
        <View style={frame.column}>{children}</View>
      </View>
    </View>
  );
}

const rowKey = (row: Row) => row.idea.id;

/** A new person's note about getting sharper comes after this many ideas. */
const SHARPER_AFTER = 6;

/** pt between the last card and the glass (the bar's own inset is in the safe area). */
const CLEAR = 24;

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { paddingTop: 4, paddingBottom: CLEAR },
  top: { paddingTop: 4, width: "100%" },
  hairline: { height: StyleSheet.hairlineWidth },
});
