/**
 * A block's table: a comparison, the format's biggest win. The first row is the header; the first column reads as each row's name.
 *
 *   ┌────────────────────────────────────────────┐   a quiet card (./answer-card): glass over a picture or the sky, the table on a solid tile in it
 *   │ Friday flights                              │   caption, when written, the card's title
 *   │            Ryanair FR812   easyJet U2 8541  │   header: quiet, semibold
 *   │ Departs    06:40 STN       09:15 LGW        │   first column: the row's name
 *   │ ──────────────────────────────────────────  │   hairlines between rows
 *   │ Price      £48             £61              │   figures tabular
 *   └────────────────────────────────────────────┘
 *
 * - Shares the width when every column fits at its longest word (./blocks `tableLayout`, the Markdown table's own measure). Otherwise each
 *   column takes its natural width and the columns after the first scroll sideways under a soft edge, while the first stays put, so a row
 *   never loses its name. The two halves keep each row at one height (the taller side's, measured).
 * - A table wider than its card scrolls sideways inside it, both ways: the first column stays at its words' own width (a time never breaks
 *   in the middle: it is measured, not guessed) and the rest moves under it. A soft edge on each side that has more, and a thin position
 *   bar under the rows, say it moves; the bar is the one cue that needs no finger. A sideways swipe on the table belongs to the table, so it
 *   scrolls back as it scrolled out, and a swipe down or up still scrolls the chat.
 * - Whose swipe it is, in the chat (where a message's reply and the sidebar also read a rightward swipe): the table's own pan decides, from
 *   the first few points, by the angle (swipe-arbitration `tableSwipeIntent`): within 35 degrees of level and room to go that way, the
 *   table takes it and drives the columns itself (any speed or length); steeper, the chat scrolls; level but at the table's left edge, a
 *   rightward swipe is the reply's or the sidebar's as everywhere else. The first column is drawn over the scroller's left end and takes no
 *   touch, so a swipe that starts on it scrolls the table too. Outside the chat's swipe group (the web) the scroller is native.
 * - Rows arrive whole (a table is one statement), so columns never reflow under a growing row.
 * - A screen reader meets the table as its caption and shape, then one row at a time: "Departs, Ryanair FR812: 06:40 STN, …".
 */

import { LinearGradient } from "expo-linear-gradient";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useMemo, useRef, useState } from "react";
import { type LayoutChangeEvent, Platform, StyleSheet, View } from "react-native";
import { GestureStateManager, State, usePanGesture, VirtualGestureDetector } from "react-native-gesture-handler";
import Animated, {
  cancelAnimation,
  type SharedValue,
  scrollTo,
  useAnimatedReaction,
  useAnimatedRef,
  useAnimatedScrollHandler,
  useAnimatedStyle,
  useSharedValue,
  withDecay,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";
import { useTheme } from "@/design";
import { tableSwipeIntent } from "@/features/sidechats/swipe-arbitration";
import { tableHolds, tableLetGo, tableTouch } from "@/features/sidechats/table-hold";
import { type Span, TABLE_LINK_MAX } from "@/fx/markdown";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";

import { useInSwipeGroup } from "../SwipeReply";
import { useChatMax } from "../useChatColumn";
import { CARD_IN, useAnswerCard } from "./answer-card";
import { blockSpans, pinnedWidth, positionThumb, spansText, tableLabel, tableLayout, tableRowLabels } from "./blocks";
import { LinkedWords } from "./LinkedText";
import { PANEL_PAD } from "./parts";

type Props = { header: readonly string[]; rows: readonly (readonly string[])[]; caption?: string };

const CELL_X = 12;
const EDGE = 32;
/** The first column never takes more than this share of the card, however long its words: past it they wrap and the rest keeps room to move. */
const FIRST_MAX = 0.45;
const CHEVRON = 28;
const POSITION_INSET = 12;
/** The table's edges that have more beyond them (`edges`, bits): the end, the start. */
const MORE = 1;
const AWAY = 2;

export function UiTable({ header: writtenHeader, rows: writtenRows, caption }: Props) {
  useLanguageUpdates();
  const { colors } = useTheme();
  // a quiet card, glass over a picture or the sky, the table on a solid tile in it (./answer-card): its pinned column and soft edges meet the tile's colour
  const { card, tile } = useAnswerCard();
  // until the panel is measured it takes the chat column's width (a block stands as wide as it), so the first frame lays the columns out as they stay
  const seed = useChatMax();
  const [measured, setRoom] = useState(0);
  // the tile sits in the card's inset, so its first frame is the column less that on each side
  const room = measured > 0 ? measured : seed - 2 * CARD_IN;
  // a cell's web addresses are links (./LinkedText), shown shortened: the columns share the width by the words as drawn
  const written = useMemo(
    () => ({ head: writtenHeader.map((c) => blockSpans(c, TABLE_LINK_MAX)), body: writtenRows.map((row) => row.map((c) => blockSpans(c, TABLE_LINK_MAX))) }),
    [writtenHeader, writtenRows],
  );
  const header = useMemo(() => written.head.map(spansText), [written]);
  const rows = useMemo(() => written.body.map((row) => row.map(spansText)), [written]);
  const layout = tableLayout(header, rows, room, { inner: CELL_X * 2, edge: CELL_X + PANEL_PAD });
  const labels = tableRowLabels(header, rows);
  const headed = header.some((cell) => cell.trim() !== "");
  // the taller half's height for each row (scroll mode), header first
  const [heights, setHeights] = useState<number[]>([]);
  const [sides] = useState(() => ({ left: [] as number[], right: [] as number[] }));
  const measure = (side: "left" | "right", i: number) => (e: LayoutChangeEvent) => {
    sides[side][i] = e.nativeEvent.layout.height;
    const tallest = Math.max(sides.left[i] ?? 0, sides.right[i] ?? 0);
    setHeights((hs) => (Math.abs((hs[i] ?? 0) - tallest) > 0.5 ? Object.assign([...hs], { [i]: tallest }) : hs));
  };
  // the scroller's width and its columns' (they change with a layout, rarely); where the columns are is the UI thread's alone (`scrollX`): a scroll
  // event set state ~30 times a second and the whole table drew again for each. The soft edges and chevrons draw again only when one comes or goes
  const [reach, setReach] = useState({ width: 0, content: 0 });
  const scrollX = useSharedValue(0);
  const onScroll = useAnimatedScrollHandler((e) => {
    scrollX.set(e.contentOffset.x);
  });
  const [edges, setEdges] = useState(0);
  useAnimatedReaction(
    () => {
      const x = scrollX.get();
      return (x + reach.width < reach.content - 2 ? MORE : 0) | (x > 2 ? AWAY : 0);
    },
    (now, was) => {
      if (now !== was) scheduleOnRN(setEdges, now);
    },
    [reach.width, reach.content],
  );
  const headH = heights[0] ?? 0;
  const scroller = useAnimatedRef<Animated.ScrollView>();
  // Inside the chat's swipe group the table's sideways swipe is the table's own, decided here, because the native scroller cannot tell a
  // slightly tilted swipe on a table from a scroll of the chat (the list under it takes the touch the moment it moves 8 pt up or down).
  // The pan below claims a swipe within 35 degrees of level, when the table can still go that way, and drives the columns itself; a steeper
  // one is the chat's (it fails at once), and so is a swipe the table has no room for (its left edge: the reply's or the sidebar's).
  // `offset` is where the columns are on the UI thread; it moves the scroller (scrollTo) and the reply and the sidebar's swipe read it
  // (features/sidechats/table-hold.ts) to stand aside while there is room to scroll back.
  const grouped = useInSwipeGroup();
  const offset = useSharedValue(0);
  const farthest = useSharedValue(0);
  const startAt = useSharedValue(0);
  const downX = useSharedValue(0);
  const downY = useSharedValue(0);
  useAnimatedReaction(
    () => offset.get(),
    (x, was) => {
      if (grouped && x !== was && farthest.get() > 0) scrollTo(scroller, x, 0, false);
    },
    [grouped],
  );
  // The columns follow the finger from where the finger first went down, read off each touch sample (the pan's own translation would drop the
  // first few pt and any sample that comes with the finger-up: a quick flick sends few samples, and the last is the one that carries it far).
  const follow = (x: number) => {
    "worklet";
    offset.set(Math.max(0, Math.min(farthest.get(), startAt.get() - (x - downX.get()))));
  };
  const pan = usePanGesture({
    enabled: grouped,
    manualActivation: true,
    maxPointers: 1,
    onTouchesDown: (e) => {
      "worklet";
      const t = e.allTouches[0];
      if (t) {
        downX.set(t.absoluteX);
        downY.set(t.absoluteY);
      }
      cancelAnimation(offset); // a finger on a gliding table stops it
      startAt.set(offset.get());
      tableTouch.set(1);
      tableHolds(offset.get(), farthest.get());
    },
    onTouchesMove: (e) => {
      "worklet";
      const t = e.allTouches[0];
      if (!t) return;
      if (e.state === State.ACTIVE) {
        follow(t.absoluteX);
        return;
      }
      tableHolds(offset.get(), farthest.get());
      const intent = tableSwipeIntent(t.absoluteX - downX.get(), t.absoluteY - downY.get(), startAt.get(), farthest.get());
      if (intent === "scroll") {
        GestureStateManager.activate(e.handlerTag);
        follow(t.absoluteX);
      } else if (intent !== "wait") GestureStateManager.fail(e.handlerTag);
    },
    onDeactivate: (e) => {
      "worklet";
      offset.set(withDecay({ velocity: -e.velocityX, clamp: [0, farthest.get()], deceleration: 0.997 }));
    },
    // however it ends (it fails at once on a steep swipe, and a failed gesture sees no finger-up): the table lets go of the touch
    onFinalize: () => {
      "worklet";
      tableLetGo();
    },
    onTouchesUp: (e) => {
      "worklet";
      // a flick whose only sample past the first is the finger-up still goes where it went
      const t = e.changedTouches[0];
      if (t && e.state !== State.FAILED && e.state !== State.CANCELLED) {
        if (e.state === State.ACTIVE) follow(t.absoluteX);
        else if (tableSwipeIntent(t.absoluteX - downX.get(), t.absoluteY - downY.get(), startAt.get(), farthest.get()) === "scroll") {
          offset.set(withTiming(Math.max(0, Math.min(farthest.get(), startAt.get() - (t.absoluteX - downX.get()))), { duration: 180 }));
        }
      }
      tableLetGo();
    },
  });
  const scrolls = layout.mode === "scroll" && reach.content > reach.width + 2 && reach.width > 0;
  const more = scrolls && (edges & MORE) !== 0;
  const away = scrolls && (edges & AWAY) !== 0;
  // the first column is as wide as its widest text really draws (measured, below), never an estimate: a time never breaks in the middle
  const widest = useRef<number[]>([]);
  const [firstText, setFirstText] = useState(0);
  const noteWidth = (r: number, width: number) => {
    widest.current[r] = width;
    const most = Math.ceil(widest.current.reduce((m, w) => Math.max(m, w ?? 0), 0));
    setFirstText((was) => (was === most ? was : most));
  };
  const firstWidth = pinnedWidth(firstText, layout.natural[0] ?? 0, room, PANEL_PAD + CELL_X, layout.min[0] ?? 0, FIRST_MAX);
  // the held column's header leaves room for the way-back chevron at its end (else it overlays the moving columns' header)
  const headText = headed ? (widest.current[0] ?? firstText) : firstText;
  const backRoom = firstWidth - (PANEL_PAD + headText) >= CHEVRON + 12;
  // the width the moving columns show (the scroller spans the table, the first column over its left end)
  const visible = Math.max(0, reach.width - firstWidth);
  const spread = { width: visible, content: Math.max(0, reach.content - firstWidth) };
  // a tap moves the columns most of a screen's width, the way a swipe would
  const page = (direction: 1 | -1) => {
    const to = Math.max(0, Math.min(reach.content - reach.width, scrollX.get() + direction * visible * 0.8));
    if (grouped) offset.set(withTiming(to, { duration: 260 }));
    else scroller.current?.scrollTo({ x: to, animated: true });
  };

  const cell = (spans: Span[], c: number, r: number, width?: object) => {
    const head = r === 0;
    const name = c === 0 && !head;
    return (
      <View key={c} style={[styles.cell, c === 0 ? styles.first : null, c === header.length - 1 ? styles.last : null, width]}>
        <LinkedWords
          spans={spans}
          variant={head ? "footnote" : name ? "subheadline.strong" : "subheadline"}
          color={head ? "secondary" : "primary"}
          style={[head ? styles.head : null, styles.tabular]}
        />
      </View>
    );
  };
  const all = headed ? [header, ...rows] : rows;
  const allSpans = headed ? [written.head, ...written.body] : written.body;
  const spansAt = (r: number, c: number): Span[] => allSpans[r]?.[c] ?? [];
  const rowLabel = (r: number) => (headed && r === 0 ? tableLabel(header, rows.length, caption) : labels[headed ? r - 1 : r]);
  const rowA11y = (r: number) => ({ accessible: true, accessibilityLabel: rowLabel(r), ...(Platform.OS === "web" ? ({ role: "group" } as object) : null) });
  // a hairline over each row but the first body row, inset from the panel's edges so it never meets the rim
  const rule = (r: number, side: "both" | "start" | "end" = "both") =>
    r > (headed ? 1 : 0) ? (
      <View
        pointerEvents="none"
        style={[styles.rule, side !== "end" ? styles.ruleStart : null, side !== "start" ? styles.ruleEnd : null, { backgroundColor: colors.separator }]}
      />
    ) : null;
  const headBand = (r: number) => (headed && r === 0 ? styles.headRow : null);

  // The scroller spans the whole table, first column included, and the first column is drawn over its left end, held in place and deaf to
  // touches (pointerEvents none): a finger on it falls through to the scroller, so a sideways swipe scrolls the table from anywhere on it.
  // What the pinned column hides is the part of the scroller scrolled out from under it, so the rest of the table reads as before.
  const scrollTable = (
    <View style={styles.split} collapsable={false}>
      <Animated.ScrollView
        ref={scroller}
        horizontal
        scrollEnabled={!grouped}
        showsHorizontalScrollIndicator={false}
        scrollEventThrottle={32}
        onLayout={(e) => {
          const width = e.nativeEvent.layout.width;
          farthest.set(Math.max(0, reach.content - width));
          setReach((was) => ({ ...was, width }));
        }}
        onScroll={onScroll}
        onContentSizeChange={(content) => {
          farthest.set(Math.max(0, content - reach.width));
          setReach((was) => ({ ...was, content }));
        }}
        // the rows' own elements carry the words: the moving half is hidden from screen readers, so each row reads once
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      >
        <View style={{ paddingStart: firstWidth }}>
          {all.map((row, r) => (
            <View key={r} onLayout={measure("right", r)} style={[styles.row, headBand(r), { minHeight: heights[r] }]}>
              {rule(r, "end")}
              {header.slice(1).map((_, i) => cell(spansAt(r, i + 1), i + 1, headed ? r : r + 1, { width: layout.natural[i + 1] }))}
            </View>
          ))}
        </View>
      </Animated.ScrollView>
      {/* the first column, held in place: each row's name */}
      <View pointerEvents="none" style={[styles.pinned, { width: firstWidth, backgroundColor: colors.bg.surface }]}>
        {all.map((row, r) => (
          <View key={r} onLayout={measure("left", r)} style={[styles.row, headBand(r), { minHeight: heights[r] }]} {...rowA11y(r)}>
            {rule(r, "start")}
            {cell(spansAt(r, 0), 0, headed ? r : r + 1, styles.flex)}
          </View>
        ))}
      </View>
      {/* the way back, in the header's free corner of the held column when there is one, so it never covers a moving header's words */}
      {away && backRoom ? (
        <View pointerEvents="box-none" style={[styles.pinned, { width: firstWidth }]}>
          <Chevron side="start" anchor="end" onPress={() => page(-1)} top={headH} />
        </View>
      ) : null}
      {/* the cues, over the columns that move: their own box, so they keep the old coordinates */}
      <View pointerEvents="box-none" style={[styles.cues, { start: firstWidth }]}>
        {away ? (
          <LinearGradient
            pointerEvents="none"
            colors={[colors.bg.surface, transparentOf(colors.bg.surface)]}
            start={{ x: 0, y: 0.5 }}
            end={{ x: 1, y: 0.5 }}
            style={styles.edgeStart}
          />
        ) : null}
        {more ? (
          <LinearGradient
            pointerEvents="none"
            colors={[transparentOf(colors.bg.surface), colors.bg.surface]}
            start={{ x: 0, y: 0.5 }}
            end={{ x: 1, y: 0.5 }}
            style={styles.edge}
          />
        ) : null}
        {more ? <Chevron side="end" onPress={() => page(1)} top={headH} /> : null}
        {away && !backRoom ? <Chevron side="start" onPress={() => page(-1)} top={headH} /> : null}
        {scrolls ? <Position reach={spread} x={scrollX} /> : null}
      </View>
    </View>
  );

  return (
    <View style={[...card, styles.card]}>
      {caption ? (
        <Text variant="title.card" style={styles.caption} accessible={false}>
          {caption}
        </Text>
      ) : null}
      <View style={[tile, styles.panel]} onLayout={(e) => setRoom(e.nativeEvent.layout.width)}>
        {layout.mode === "scroll" ? (
          // the first column's words at their own width, unseen: what its column must hold (a Text hugs its words here, never wraps)
          <View pointerEvents="none" style={styles.measure} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            {all.map((row, r) => (
              <Text
                key={r}
                variant={headed && r === 0 ? "footnote" : "subheadline.strong"}
                style={[headed && r === 0 ? styles.head : null, styles.tabular]}
                onLayout={(e) => noteWidth(r, e.nativeEvent.layout.width)}
              >
                {row[0] ?? ""}
              </Text>
            ))}
          </View>
        ) : null}
        {layout.mode === "fit" ? (
          all.map((row, r) => (
            <View key={r} style={[styles.row, headBand(r)]} {...rowA11y(r)}>
              {rule(r)}
              {header.map((_, c) =>
                cell(spansAt(r, c), c, headed ? r : r + 1, { flexGrow: layout.weight[c], flexShrink: 1, flexBasis: 0, minWidth: layout.min[c] }),
              )}
            </View>
          ))
        ) : grouped ? (
          <VirtualGestureDetector gesture={pan}>{scrollTable}</VirtualGestureDetector>
        ) : (
          scrollTable
        )}
      </View>
    </View>
  );
}

/** A small round control on the table's edge, in the header's row: it moves the columns a screen's worth, for a thumb that would rather tap. */
function Chevron({ side, anchor = side, onPress, top }: { side: "start" | "end"; anchor?: "start" | "end"; onPress: () => void; top: number }) {
  const { colors } = useTheme();
  const name =
    side === "end"
      ? { ios: "chevron.right", android: "chevron_right", web: "chevron_right" }
      : { ios: "chevron.left", android: "chevron_left", web: "chevron_left" };
  return (
    <View
      pointerEvents="box-none"
      style={[styles.chevronRow, anchor === "end" ? styles.chevronEnd : styles.chevronStart, { height: Math.max(top, CHEVRON + 8) }]}
    >
      <PressableScale
        onPress={onPress}
        pressScale="pressSmall"
        hitSlop={8}
        // the rows read in full to a screen reader, so the control is for eyes and thumbs
        accessible={false}
        importantForAccessibility="no"
        style={[styles.chevron, { backgroundColor: colors.bg.surface, borderColor: colors.border.default }]}
        containerStyle={styles.chevronHit}
      >
        <SymbolView name={name as SymbolViewProps["name"]} size={14} weight="semibold" tintColor={colors.text.secondary} />
      </PressableScale>
    </View>
  );
}

/** A thin bar under the rows: how much of the table the card shows, and where. It moves with the columns, on the UI thread (`x`). */
function Position({ reach, x }: { reach: { width: number; content: number }; x: SharedValue<number> }) {
  const { colors } = useTheme();
  const track = Math.max(0, reach.width - POSITION_INSET * 2);
  const { width, content } = reach;
  // the thumb is absolute and holds nothing, so its place moves nothing else
  const along = useAnimatedStyle(() => ({ start: positionThumb(track, width, content, x.get()).start }));
  return (
    <View pointerEvents="none" style={[styles.track, { backgroundColor: colors.separator, start: POSITION_INSET, end: POSITION_INSET }]}>
      <Animated.View style={[styles.thumb, { backgroundColor: colors.text.tertiary, width: positionThumb(track, width, content, 0).width }, along]} />
    </View>
  );
}

/** A colour at alpha 0 (a gradient to `transparent` would pass through grey). */
function transparentOf(c: string) {
  return c.startsWith("#") && c.length === 7 ? `${c}00` : "transparent";
}

const styles = StyleSheet.create({
  card: { padding: CARD_IN, gap: 8 },
  panel: { overflow: "hidden", paddingVertical: 6 },
  // the caption lines up with the first column's words in the tile under it
  caption: { paddingHorizontal: PANEL_PAD - CARD_IN, paddingTop: 4 },
  row: { flexDirection: "row", alignItems: "stretch" },
  headRow: { paddingTop: 2 },
  split: { flexDirection: "row" },
  pinned: { position: "absolute", top: 0, start: 0 },
  cues: { position: "absolute", top: 0, bottom: 0, end: 0 },
  cell: { paddingHorizontal: CELL_X, paddingVertical: 10, justifyContent: "center" },
  first: { paddingStart: PANEL_PAD },
  last: { paddingEnd: PANEL_PAD },
  head: { fontWeight: "600" },
  tabular: { fontVariant: ["tabular-nums"] },
  flex: { flex: 1 },
  rule: { position: "absolute", top: 0, left: 0, right: 0, height: StyleSheet.hairlineWidth },
  ruleStart: { left: PANEL_PAD },
  ruleEnd: { right: PANEL_PAD },
  edge: { position: "absolute", top: 0, bottom: 0, right: 0, width: EDGE },
  edgeStart: { position: "absolute", top: 0, bottom: 0, left: 0, width: 18 },
  measure: { position: "absolute", top: 0, start: 0, opacity: 0, alignItems: "flex-start" },
  chevronRow: { position: "absolute", top: 0, justifyContent: "center" },
  chevronEnd: { end: 6 },
  chevronStart: { start: 6 },
  chevronHit: { borderRadius: CHEVRON / 2 },
  chevron: {
    width: CHEVRON,
    height: CHEVRON,
    borderRadius: CHEVRON / 2,
    borderWidth: StyleSheet.hairlineWidth * 2,
    alignItems: "center",
    justifyContent: "center",
  },
  track: { position: "absolute", bottom: 1, height: 3, borderRadius: 2 },
  thumb: { position: "absolute", top: 0, bottom: 0, borderRadius: 2 },
});
