/**
 * The Mepedia tab: the graph first, the timeline under it, the lists under that. Pure over `TabData`: MepediaTab reads the sources into it, a
 * dev world and the tests make it up.
 *
 *   phone, tablet   one column: title and update line, the graph (edge to edge; its caption and the featured page in a line under it), the period
 *                   (pills, the sentence, the bars), What it was about, Facts | Pages | Sources, and the rows. Scrolling past the graph folds it
 *                   to a strip pinned at the top ("‹ This week › · Open graph", ./fold).
 *   wide            two columns (./layout): the graph on the left, as tall as the window leaves it and standing still; on the right the period
 *                   (pills, sentence, bars), What it was about and the lists, which scroll. Nothing folds: the graph is always in view.
 *
 * The lists are one virtualised list, so five thousand facts on fifteen hundred pages draw only the rows on screen. A long list is never
 * drawn whole unasked: its first rows, then a foot that offers more (./row-list), and a search field under the switch that looks through
 * everything Mepedia holds, whatever period is picked.
 */
import type { LegendListRef } from "@legendapp/list/react-native";
import { t } from "@lingui/core/macro";
import { type ComponentRef, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { type LayoutChangeEvent, Platform, StyleSheet, type TextInput, useWindowDimensions, View } from "react-native";
import Animated, { FadeIn, FadeInDown, FadeOut, ReduceMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { distance, duration, ease, ms, useReducedMotion, useScreenFocused, useTheme } from "@/design";
import { SearchField } from "@/features/library/parts";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PAGE_SCROLL, usePageFrame } from "@/nav/frame";
import { useTabHeadRoom } from "@/nav/tab-head";
import type { ScrollEdgeEvent } from "@/nav/useScrollEdge";
import { PlaceList } from "@/ui/list-place/PlaceList";

import { featuredIn } from "../front/new-view";
import type { PageEntry } from "../pages/source";
import type { Group } from "../palette";
import type { TabData } from "./data";
import { foldedAt } from "./fold";
import { columnsOf, graphHeightOf, layoutOf, wideGraphHeightOf } from "./layout";
import { About, FoldStrip, GraphCard, ListSwitch, PagePills, PeriodBlock, StickyHead, UpdateBanner } from "./Parts";
import { jobRunning, type TabFact } from "./pipeline";
import { type RowEnv, RowEnvContext, renderRow } from "./RowViews";
import { FIRST_WINDOW, type ListWindow, needleOf, type Row, rowKey, rowsOf, rowType, SEARCH_FROM, searchPages, waitingByPage, widened } from "./row-list";
import { scopeOf } from "./scope";
import { type Init, type List, useTab } from "./use-tab";

/** Where a still wants the tab: a pill, a bar, a list, a kind, a held fold or job (dev worlds only, ./dev). */
export type TabDev = {
  init?: Init;
  group?: Group | null;
  expand?: string;
  /** Scroll the lists this far (pt) once drawn. */
  scrollY?: number;
  /** Which page the featured chip shows (a visit number). */
  visit?: number;
  /** A question already in the search field. */
  query?: string;
  /** Rows drawn before the foot (as after that many presses of Show more would leave it), and the waiting box open. */
  limit?: number;
  waitingOpen?: boolean;
};

export type TabViewProps = {
  data: TabData;
  /** The title row, the importing banner: whatever sits above the update line (the host draws its own). */
  title: ReactNode;
  /** Below the last row: the bar that offers a forgotten fact back, the tab bar. */
  bottom: number;
  /** Above the first line (the status bar, where the page draws its own title). */
  top: number;
  onOpenPage: (id: string) => void;
  /** A press on a fact: its sheet. Absent: facts are only read. */
  onOpenFact?: (fact: TabFact) => void;
  /** The full-screen graph. */
  onOpenGraph: () => void;
  /** The list's handle: the tab's top press scrolls it. */
  listRef: React.RefObject<LegendListRef | null>;
  /** Told on every scroll of the list: the page's top fade comes in once the page has scrolled under the header (nav/useScrollEdge). */
  onEdgeScroll?: (e: ScrollEdgeEvent) => void;
  /** The list's content size and layout, for the bar (nav/useScrollEdge): more rows at the end or a rotation move no scroll event. */
  edgeSize?: { onContentSizeChange: (w: number, h: number) => void; onLayout: (e: LayoutChangeEvent) => void };
  /** Told when a list mounts: it starts at the top, where the edge may still hold the position of the list it replaced (the phone's column swapped for the wide layout's, on a window resize). */
  onEdgeStart?: () => void;
  /** Told when the graph folds to the strip pinned at the page's top, and when it comes back: the strip is the page's top edge then, so the host draws no fade over it. */
  onFold?: (folded: boolean) => void;
  /** The scroll view's own props (iOS's inset behaviour). */
  scrollProps?: object;
  /** Set where the tab has nothing to draw yet (the first read on its way, an empty Mepedia): this, in a list of no rows, in place of the graph and the lists. */
  bare?: ReactNode;
  /** The visit the tab is in (../front/use-visit): the featured chip shows a different page each one. */
  visit?: number;
  dev?: TabDev;
};

/**
 * The width of the column the tab sits in, from the window and the shell (never measured, so the first frame has the right layout). Beside the
 * sidebar it is the page column every tab keeps (nav/frame.ts), so the title, the graph and the lists stand where Feed's and Ideas' do; `card`
 * says so (the graph is a card in the column there, where a phone and a tablet run it edge to edge).
 */
export function usePageWidth(): { width: number; gutter: number; card: boolean } {
  const f = usePageFrame();
  return { width: f.columnWidth, gutter: f.gutter, card: f.shared };
}

export function TabView(props: TabViewProps) {
  const { data, dev } = props;
  const reduced = useReducedMotion();
  const tab = useTab(data, dev?.init, reduced);
  const { width, gutter, card } = usePageWidth();
  const keys = card && Platform.OS === "web";
  const layout = props.bare === undefined ? layoutOf(width) : narrowOf(layoutOf(width));
  const [group, setGroup] = useState<Group | null>(dev?.group ?? null);
  const waitingPages = useMemo(() => waitingByPage(data.facts), [data.facts]);
  const barred = tab.picked !== null;
  // a question looks through everything Mepedia holds: the scope of all time, worked out only while there is one
  const [query, setQuery] = useState(dev?.query ?? "");
  const asked = needleOf(query) !== "";
  const everything = useMemo(() => (asked ? { scope: scopeOf(tab.index, 0, tab.index.now + 1), pages: tab.index.pages } : undefined), [asked, tab.index]);
  // how much of the list is drawn is the list's own: another list, period, bar, kind or question starts from its first rows again, and so does
  // coming back to one that was widened (state adjusted while rendering: no frame draws the old window)
  const listed = `${tab.list}/${tab.period.start}/${tab.period.end}/${tab.picked ?? ""}/${group ?? ""}/${needleOf(query)}`;
  const [held, setHeld] = useState<{ of: string; win: ListWindow }>(() => ({
    of: listed,
    win: { limit: dev?.limit ?? FIRST_WINDOW.limit, waitingOpen: dev?.waitingOpen ?? false },
  }));
  if (held.of !== listed) setHeld({ of: listed, win: FIRST_WINDOW });
  const win = held.of === listed ? held.win : FIRST_WINDOW;
  const rows = useMemo(
    () =>
      props.bare === undefined
        ? rowsOf({ list: tab.list, scope: tab.scope, data, group, barred, waitingPages, win, counted: tab.index.pages, query, everything })
        : [],
    [props.bare, tab.list, tab.scope, tab.index.pages, data, group, barred, waitingPages, win, query, everything],
  );
  const showMore = useCallback((all: boolean) => setHeld({ of: listed, win: widened(win, all) }), [listed, win]);
  const featured = useMemo(
    () => featuredIn(data.pages, data.facts, data.now, dev?.visit ?? props.visit ?? 0),
    [data.pages, data.facts, data.now, dev?.visit, props.visit],
  );
  const running = jobRunning(data.job);
  // pressing a page's Update raises the job card: the list goes back to the top, where the card is
  const { updatePage, listRef } = { updatePage: data.updatePage, listRef: props.listRef };
  // what the strip the graph folds to covers at the list's top (it starts under the status bar), and a little air: what the list goes to stands clear of it
  const clear = useSafeAreaInsets().top + BOX_CLEAR;
  // folding the box takes its rows from under the reader: the list goes to the box's head, so what is on screen is the box and not rows far below it
  const boxAt = rows.findIndex((row) => row.k === "group");
  const foldWaiting = useCallback(
    (open: boolean) => {
      setHeld({ of: listed, win: { ...win, waitingOpen: open } });
      if (!open && boxAt >= 0) listRef.current?.scrollToIndex({ index: boxAt, viewOffset: clear, animated: false });
    },
    [listed, win, boxAt, listRef, clear],
  );
  const update = useMemo(
    () =>
      updatePage === undefined
        ? undefined
        : (id: string) => {
            updatePage(id);
            listRef.current?.scrollToOffset({ offset: 0, animated: !reduced });
          },
    [updatePage, listRef, reduced],
  );
  const env = useMemo<RowEnv>(
    () => ({
      now: data.now,
      openPage: props.onOpenPage,
      ...(props.onOpenFact === undefined ? {} : { openFact: props.onOpenFact }),
      sourceTitle: data.sourceTitle,
      ...(update === undefined ? {} : { updatePage: update }),
      running,
      ...(dev?.expand === undefined ? {} : { expand: dev.expand }),
      showMore,
      foldWaiting,
    }),
    [data.now, data.sourceTitle, update, running, props.onOpenPage, props.onOpenFact, dev?.expand, showMore, foldWaiting],
  );
  // the Pages list's kinds are those of the pages it is drawn from: the ones the period touched, or the ones a question found (of the pages that count)
  const pillPages = useMemo(
    () => (tab.list !== "pages" ? NO_PAGES : asked ? searchPages(tab.index.pages, needleOf(query)) : tab.scope.touched.map((touch) => touch.page)),
    [tab.list, asked, tab.index.pages, query, tab.scope.touched],
  );
  // phone and tablet: the field is low in a long head, where the keyboard would cover it and what it finds. While it has the caret the list keeps a
  // window's room under its rows (so a short answer can still stand at the top) and goes to the field, just under the strip the graph folds to
  const lifts = !keys && props.bare === undefined;
  const [typing, setTyping] = useState(false);
  const spot = useRef({ height: 0, field: 0 });
  const blurred = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onTyping = useCallback((on: boolean) => {
    clearTimeout(blurred.current);
    // the room goes a beat after the caret does: a press on a row takes the caret first, and the row must not move from under it
    if (on) setTyping(true);
    else blurred.current = setTimeout(() => setTyping(false), BLUR_MS);
  }, []);
  useEffect(() => () => clearTimeout(blurred.current), []);
  useEffect(() => {
    if (!lifts || !typing) return;
    const frame = requestAnimationFrame(() =>
      listRef.current?.scrollToIndex({ index: 0, viewOffset: spot.current.height - spot.current.field + HEAD_FOOT + clear, animated: !reduced }),
    );
    return () => cancelAnimationFrame(frame);
  }, [lifts, typing, listRef, reduced, clear]);
  const searches = data.facts.length >= SEARCH_FROM || query !== "";
  const pills = tab.list === "pages" ? <PagePills pages={pillPages} group={group} onGroup={setGroup} /> : null;
  const switcher = (
    <View style={styles.switcher} onLayout={(e: LayoutChangeEvent) => (spot.current.height = e.nativeEvent.layout.height)}>
      <ListSwitch tab={tab} hasSources={data.hasSources} />
      {searches ? (
        <View onLayout={(e: LayoutChangeEvent) => (spot.current.field = e.nativeEvent.layout.y)}>
          <ListSearch list={tab.list} query={query} onQuery={setQuery} keys={keys} onTyping={onTyping} />
        </View>
      ) : null}
      {pills}
    </View>
  );
  // the wide layout's pinned copy of the switch: the field stays where it is in the list (two of it would be two carets)
  const pinned = (
    <View style={styles.switcher}>
      <ListSwitch tab={tab} hasSources={data.hasSources} />
      {pills}
    </View>
  );
  const lifted = lifts && typing;
  const body =
    layout === "wide" ? (
      <Wide {...props} tab={tab} rows={rows} featured={featured} switcher={switcher} pinned={pinned} width={width} gutter={gutter} lifted={lifted} />
    ) : (
      <Column
        {...props}
        tab={tab}
        rows={rows}
        featured={featured}
        switcher={switcher}
        width={width}
        gutter={gutter}
        layout={layout}
        card={card}
        lifted={lifted}
      />
    );
  return (
    <RowEnvContext.Provider value={env}>
      <View nativeID={TAB_ID} style={styles.fill}>
        {body}
      </View>
    </RowEnvContext.Provider>
  );
}

/**
 * The lists' search: the field every tab's search is (the Drive's), named for the list it looks through. On the web `/` goes to it, as it does
 * in the Drive, and Escape clears the question, then leaves the field (`keys`: beside the sidebar, where there is a keyboard to press it on).
 */
function ListSearch({
  list,
  query,
  onQuery,
  keys,
  onTyping,
}: {
  list: List;
  query: string;
  onQuery: (q: string) => void;
  keys: boolean;
  /** Told when the field takes the caret and when it gives it up. */
  onTyping: (on: boolean) => void;
}) {
  useLanguageUpdates();
  const field = useRef<ComponentRef<typeof TextInput>>(null);
  const focused = useScreenFocused();
  useEffect(() => {
    if (Platform.OS !== "web" || !focused || !keys) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "/" || e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
      const active = document.activeElement as HTMLElement | null;
      // never while typing, and never under a dialog or a panel that isn't the tab's (Settings, a sheet, Your Sylo)
      if (active && (/^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName) || active.isContentEditable)) return;
      const input = field.current as unknown as HTMLElement | null;
      const root = document.getElementById(TAB_ID);
      if (input === null || (active && active !== document.body && root && !root.contains(active))) return;
      e.preventDefault();
      // to the middle of the page, clear of the strip pinned at its top, and then the caret
      input.scrollIntoView({ block: "center" });
      input.focus({ preventScroll: true });
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [focused, keys]);
  // a field taken away with the caret in it (the layout turned, the list emptied) gives no blur: it says so itself
  useEffect(() => () => onTyping(false), [onTyping]);
  const label = list === "facts" ? t`Search all facts` : list === "pages" ? t`Search all pages` : t`Search all sources`;
  return (
    <SearchField
      ref={field}
      value={query}
      onChange={onQuery}
      label={label}
      slashHint={keys}
      onFocus={() => onTyping(true)}
      onBlur={() => onTyping(false)}
      onKeyPress={(key) => {
        if (key !== "Escape") return;
        if (query !== "") onQuery("");
        else field.current?.blur();
      }}
    />
  );
}

const NO_PAGES: readonly PageEntry[] = [];

/** The tab's element on the web: what its own keys listen under. */
const TAB_ID = "mepedia-tab";

/**
 * The search field is in the list's head: on a phone a press on a row while it has the keyboard is the row's, and a drag puts the keyboard
 * away. The web's list is a plain element, which these would reach as attributes it does not know.
 */
const KEYBOARD: object | null = Platform.OS === "web" ? null : { keyboardShouldPersistTaps: "handled", keyboardDismissMode: "on-drag" };

/** pt kept over the waiting box's head, or the search field, when the list goes to it, under the status bar: the strip the graph folds to (66) and air. */
const BOX_CLEAR = 76;
/** pt between the switch's block and the first row (styles.rest's foot). */
const HEAD_FOOT = 12;
/** How long that room outlives the caret. */
const BLUR_MS = 320;

/**
 * The strip the graph folds to: it rises 4 pt into place as it fades in (`quick` on `out`), and fades out in place in about 60% of that, as exits do.
 * Under Reduce Motion it fades in and out in `quick`, with no travel.
 */
const STRIP_IN = FadeInDown.duration(ms(duration.quick))
  .easing(ease.out)
  .withInitialValues({ opacity: 0, transform: [{ translateY: distance.micro }] })
  .reduceMotion(ReduceMotion.Never);
const STRIP_OUT = FadeOut.duration(ms(duration.quick * 0.6))
  .easing(ease.out)
  .reduceMotion(ReduceMotion.Never);
const STRIP_IN_CALM = FadeIn.duration(ms(duration.quick)).easing(ease.out).reduceMotion(ReduceMotion.Never);
const STRIP_OUT_CALM = FadeOut.duration(ms(duration.quick)).easing(ease.out).reduceMotion(ReduceMotion.Never);

/** The one column, where the wide layout's two have nothing to hold. */
const narrowOf = (layout: ReturnType<typeof layoutOf>) => (layout === "wide" ? "phone" : layout);

type PartProps = TabViewProps & {
  /** The search field has the caret on a phone or a tablet: the list keeps a window's room under its rows, so the field can stand at the top over any answer. */
  lifted: boolean;
  tab: ReturnType<typeof useTab>;
  rows: Row[];
  featured: ReturnType<typeof featuredIn>;
  switcher: ReactNode;
  width: number;
  gutter: number;
};

const Framed = ({ gutter, width, children }: { gutter: number; width: number; children: ReactNode }) => (
  <View style={{ paddingHorizontal: gutter, width: "100%", maxWidth: width + 2 * gutter, alignSelf: "center" }}>{children}</View>
);

function useRowRenderer(gutter: number, width: number) {
  return useCallback(
    ({ item }: { item: Row }) => (
      <Framed gutter={gutter} width={width}>
        {renderRow(item)}
      </Framed>
    ),
    [gutter, width],
  );
}

/** Dev: scroll the list once drawn (a still of the folded strip, or a list in the middle). */
function useDevScroll(listRef: React.RefObject<LegendListRef | null>, y: number | undefined) {
  useEffect(() => {
    if (y === undefined) return;
    const t = setTimeout(() => listRef.current?.scrollToOffset({ offset: y, animated: false }), 900);
    return () => clearTimeout(t);
  }, [listRef, y]);
}

// ── one column: phone and tablet ─────────────────────────────────────────────────────────────────────────────────────────────

function Column(p: PartProps & { layout: "phone" | "tablet"; card: boolean }) {
  const { tab, data, featured, switcher, width, gutter, layout, dev, card } = p;
  const insets = useSafeAreaInsets();
  const { colors } = useTheme();
  const { height } = useWindowDimensions();
  const listRef = p.listRef;
  const [page, setPage] = useState(0);
  const graphH = graphHeightOf(layout, height);
  // where the graph ends in the list, and whether the strip has taken its place
  const [bottomEdge, setBottomEdge] = useState(0);
  const [folded, setFolded] = useState(false);
  const foldedRef = useRef(false);
  const bottomEdgeRef = useRef(0);
  bottomEdgeRef.current = bottomEdge;
  const reduced = useReducedMotion();
  const { onEdgeScroll, onEdgeStart, onFold } = p;
  useEffect(() => {
    onEdgeStart?.();
  }, [onEdgeStart]);
  const onScroll = useCallback(
    (e: ScrollEdgeEvent) => {
      onEdgeScroll?.(e);
      const next = foldedAt(e.nativeEvent.contentOffset.y, bottomEdgeRef.current, foldedRef.current);
      if (next !== foldedRef.current) {
        foldedRef.current = next;
        setFolded(next);
      }
    },
    [onEdgeScroll],
  );
  const stripped = folded && p.bare === undefined;
  // a phone: the folded strip pins under Chat's header, which every tab's top is (nav/tab-head.ts); a rail's window has no header row
  const headRow = useTabHeadRoom();
  useEffect(() => {
    onFold?.(stripped);
    return () => onFold?.(false);
  }, [onFold, stripped]);
  useDevScroll(listRef, dev?.scrollY);
  const render = useRowRenderer(gutter, width);
  const toTop = () => listRef.current?.scrollToOffset({ offset: 0, animated: !reduced });
  const pageW = page || p.width + 2 * gutter;

  const header =
    p.bare !== undefined ? (
      <View style={styles.header}>
        <Framed gutter={gutter} width={width}>
          {p.title}
          {p.bare}
        </Framed>
      </View>
    ) : (
      <View style={styles.header} onLayout={(e: LayoutChangeEvent) => setPage(Math.round(e.nativeEvent.layout.width))}>
        <Framed gutter={gutter} width={width}>
          {p.title}
          <View style={styles.banner}>
            <UpdateBanner waiting={tab.waitingAll} job={data.job} style={styles.bannerRoom} />
          </View>
        </Framed>
        <View
          style={styles.graph}
          onLayout={(e: LayoutChangeEvent) => {
            const l = e.nativeEvent.layout;
            setBottomEdge(Math.round(p.top + l.y + l.height));
          }}
        >
          {card ? (
            // beside the sidebar the graph is a card in the page's column, on the edges the title and the lists keep
            <Framed gutter={gutter} width={width}>
              <GraphCard
                tab={tab}
                width={width}
                height={graphH}
                featured={featured}
                onOpen={p.onOpenPage}
                onOpenFact={p.onOpenFact}
                onExpand={p.onOpenGraph}
                folded={folded}
              />
            </Framed>
          ) : (
            <GraphCard
              tab={tab}
              width={pageW}
              height={graphH}
              featured={featured}
              onOpen={p.onOpenPage}
              onOpenFact={p.onOpenFact}
              onExpand={p.onOpenGraph}
              bleed
              folded={folded}
            />
          )}
        </View>
        <Framed gutter={gutter} width={width}>
          <View style={styles.rest}>
            <PeriodBlock tab={tab} barsHeight={layout === "tablet" ? 132 : 104} />
            <About tab={tab} />
            {switcher}
          </View>
        </Framed>
      </View>
    );
  return (
    <View style={styles.fill}>
      <PlaceList
        ref={listRef}
        keepId={`mepedia-${tab.list}`}
        {...PAGE_SCROLL}
        style={styles.fill}
        contentContainerStyle={{ paddingTop: p.top, paddingBottom: p.bottom + (p.lifted ? height : 0) }}
        data={p.rows}
        keyExtractor={rowKey}
        getItemType={rowType}
        renderItem={render}
        estimatedItemSize={92}
        recycleItems={false}
        ListHeaderComponent={header}
        onScroll={onScroll}
        scrollEventThrottle={16}
        {...KEYBOARD}
        {...p.edgeSize}
        {...p.scrollProps}
      />
      {stripped ? (
        <Animated.View
          entering={reduced ? STRIP_IN_CALM : STRIP_IN}
          exiting={reduced ? STRIP_OUT_CALM : STRIP_OUT}
          style={[
            styles.pinned,
            {
              top: 0,
              // a phone: the strip stands under the header row that stays (nav/TabHeader.tsx), and its own canvas is that row's ground
              paddingTop: insets.top + headRow + 6,
              paddingHorizontal: gutter,
              backgroundColor: colors.bg.canvas,
              borderBottomColor: colors.separator,
            },
          ]}
        >
          <View style={[styles.strip, { maxWidth: width }]}>
            <FoldStrip tab={tab} onOpenGraph={toTop} />
          </View>
        </Animated.View>
      ) : null}
    </View>
  );
}

// ── wide: the graph on the left, the period and the lists on the right ─────────────────────────────────────────────────────────

function Wide(p: PartProps & { pinned: ReactNode }) {
  const { tab, data, featured, switcher, width, gutter } = p;
  const { height } = useWindowDimensions();
  const cols = columnsOf(width);
  const listRef = p.listRef;
  useDevScroll(listRef, p.dev?.scrollY);
  const render = useRowRenderer(0, cols.right);
  // the graph takes the height the window leaves (measured: the title row and the update line vary), and stays put while the right column scrolls
  const [room, setRoom] = useState(0);
  const graphH = Math.max(280, (room || wideGraphHeightOf(height)) - FOOT);
  // the period and the switch stay at the top of the right column once its own copy has scrolled off
  const [headH, setHeadH] = useState(0);
  const [stuck, setStuck] = useState(false);
  const stuckRef = useRef(false);
  const { onEdgeScroll, onEdgeStart } = p;
  useEffect(() => {
    onEdgeStart?.();
  }, [onEdgeStart]);
  const onScroll = useCallback(
    (e: ScrollEdgeEvent) => {
      onEdgeScroll?.(e);
      const next = foldedAt(e.nativeEvent.contentOffset.y, headRef.current, stuckRef.current);
      if (next !== stuckRef.current) {
        stuckRef.current = next;
        setStuck(next);
      }
    },
    [onEdgeScroll],
  );
  const headRef = useRef(0);
  headRef.current = headH;
  return (
    <View style={[styles.fill, { paddingTop: p.top }]}>
      <View style={{ paddingHorizontal: gutter, width: "100%", maxWidth: width + 2 * gutter, alignSelf: "center" }}>
        {p.title}
        <View style={styles.banner}>
          <UpdateBanner waiting={tab.waitingAll} job={data.job} style={styles.bannerRoom} />
        </View>
      </View>
      <View style={[styles.wideRow, { paddingHorizontal: gutter, width: "100%", maxWidth: width + 2 * gutter, alignSelf: "center", gap: cols.gap }]}>
        <View
          style={{ width: cols.left, flexGrow: 0, flexShrink: 0, paddingBottom: p.bottom }}
          onLayout={(e: LayoutChangeEvent) => setRoom(Math.round(e.nativeEvent.layout.height - p.bottom))}
        >
          <GraphCard tab={tab} width={cols.left} height={graphH} featured={featured} onOpen={p.onOpenPage} onOpenFact={p.onOpenFact} onExpand={p.onOpenGraph} />
        </View>
        <View style={[styles.fill, { width: cols.right }]}>
          <PlaceList
            ref={listRef}
            keepId={`mepedia-${tab.list}`}
            style={styles.fill}
            contentContainerStyle={{ paddingBottom: p.bottom + (p.lifted ? height : 0) }}
            data={p.rows}
            keyExtractor={rowKey}
            getItemType={rowType}
            renderItem={render}
            estimatedItemSize={92}
            recycleItems={false}
            onScroll={onScroll}
            scrollEventThrottle={16}
            {...KEYBOARD}
            {...p.edgeSize}
            ListHeaderComponent={
              <View style={styles.rest} onLayout={(e: LayoutChangeEvent) => setHeadH(Math.round(e.nativeEvent.layout.height))}>
                <PeriodBlock tab={tab} barsHeight={112} />
                <About tab={tab} />
                {switcher}
              </View>
            }
          />
          {stuck ? <StickyHead tab={tab} switcher={p.pinned} /> : null}
        </View>
      </View>
    </View>
  );
}

/** pt the graph card's caption line takes under the picture. */
const FOOT = 42;

const styles = StyleSheet.create({
  fill: { flex: 1, minHeight: 0 },
  header: { gap: 0 },
  // the update line's room is its own (Parts' UpdateBanner): with nothing to say the graph starts where every tab's first row does
  banner: { alignItems: "flex-start" },
  bannerRoom: { marginTop: 2, marginBottom: 12 },
  graph: { marginBottom: 20 },
  // the switch, the search and the first row stand the same step apart
  rest: { gap: 22, paddingBottom: HEAD_FOOT },
  switcher: { gap: 12 },
  pinned: { position: "absolute", zIndex: 5, left: 0, right: 0, paddingBottom: 8, borderBottomWidth: StyleSheet.hairlineWidth },
  // the strip keeps the column's edges (the whole width on a phone, where the column is the page)
  strip: { width: "100%", alignSelf: "center" },
  wideRow: { flex: 1, flexDirection: "row", minHeight: 0, paddingTop: 4 },
});
