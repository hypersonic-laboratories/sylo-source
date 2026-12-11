/**
 * The list itself: one vertical list in three sections, Now, To Do and Done (./tasks.ts says which comes first). Each section's heading
 * folds it away; a section shows its first eight tasks (Done, which holds every finished task, twenty) and "Show more" for the rest, under
 * month headings once it passes that; in Done "Show more" also reads further back through the journal. Every width draws the same sections (ThingsScreen's header has the why).
 *
 * This file draws the sections' headings, and the rows of Now and To Do, which are few. Done is last and can run to hundreds, so its rows
 * and its "Show more" are the screen's virtualized list (./ThingsList.tsx), under the heading drawn here: only the rows on screen are mounted.
 */
import { useLingui } from "@lingui/react";
import { Fragment, type ReactNode, useEffect, useMemo, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import Animated, { LayoutAnimationConfig, ReduceMotion, useAnimatedStyle, useSharedValue, withDelay, withTiming } from "react-native-reanimated";
import Svg, { Circle } from "react-native-svg";

import { duration, ease, layout, ms, useReducedMotion, useTheme } from "@/design";
import { unbroken } from "@/features/chat/cards/parts";
import { useLanguageUpdates } from "@/i18n/Provider";
import { RELEASE } from "@/release";
import { PressableScale, Text } from "@/ui";

import { burstPlan } from "./burst";
import { type ListMotion, useListMotion } from "./motion";
import { orderKeyOf } from "./order";
import { DragRow, useReorder } from "./Reorder";
import { RoutinesSection } from "./RoutinesSection";
import { MARK_COL, MARK_GAP } from "./row-layout";
import { SectionHead } from "./SectionHead";
import { useFolded } from "./sections";
import type { ThingsSource } from "./shape";
import { useStay } from "./stay";
import { TaskRow } from "./TaskRow";
import { Unavailable } from "./ThingsParts";
import { byMonth, type MoreWords, moreWords, shownIn, type TaskSection, taskSections } from "./tasks";
import type { Section, Thing } from "./types";

// why no exit or layout animation on the web: its fade is not eased, so a leaving row stays half drawn over the row that takes its place, and its
// layout animation scales what it moves while it resizes (a to-do that completes swells for a third of a second, and the rows below ghost)
const WEB = Platform.OS === "web";

/**
 * The web only: a ticked to-do that is about to fold into Done fades out in place over the last 250 ms of its stay. Opacity alone, so nothing
 * moves and nothing overlaps the row below; the fold itself is the cut that follows. The wrapper is there for every row (a row put under a
 * new parent would be built again, and the tick's burst with it); a view with its own layout animation never also sets opacity, so this is
 * a view of its own inside it.
 */
function FadeAtFold({ leaving, stayMs, children }: { leaving: boolean; stayMs: number; children: ReactNode }) {
  const opacity = useSharedValue(1);
  useEffect(() => {
    const time = ms(duration.fast);
    const config = { duration: time, easing: ease.inOut, reduceMotion: ReduceMotion.Never };
    opacity.value = leaving ? withDelay(Math.max(0, stayMs - time), withTiming(0, config)) : withTiming(1, config);
  }, [leaving, stayMs, opacity]);
  const style = useAnimatedStyle(() => ({ opacity: opacity.value }));
  return <Animated.View style={style}>{children}</Animated.View>;
}

/** What the sections are, and the to-dos ticked a beat ago that still show in To Do: the head drawn here and the Done rows (./ThingsList.tsx) read the same. */
export type TaskPlan = { sections: TaskSection[]; stay: ReadonlySet<string>; stayMs: number };

export function useTaskPlan(source: ThingsSource): TaskPlan {
  const { things, order } = source;
  const reduced = useReducedMotion();
  const { ids: stay, places } = useStay(things, order);
  const stayMs = burstPlan(reduced).stayMs;
  // why the language: the section titles are words made here
  const { i18n } = useLingui();
  const sections = useMemo(() => taskSections(things, { order, stay, places }), [things, order, stay, places, i18n.locale]);
  return useMemo(() => ({ sections, stay, stayMs }), [sections, stay, stayMs]);
}

export function ThingsGroups({
  source,
  plan,
  now,
  onOpen,
}: {
  /** The list, its words and each task's acts (./shape.ts). */
  source: ThingsSource;
  plan: TaskPlan;
  now: number;
  /** A tap: the phone pushes the task's page; the web from 600 px opens it as a sheet. */
  onOpen: (t: Thing) => void;
}) {
  useLanguageUpdates();
  const { words } = source;
  const motion = useListMotion();
  const { settle } = motion;
  const { sections, stay, stayMs } = plan;
  return (
    // what is on screen when the tab appears never animates in; things that move later do
    <LayoutAnimationConfig skipEntering>
      {source.unavailable ? <Unavailable words={source.unavailable} /> : null}
      {sections.map((section, i) => (
        <Fragment key={section.id}>
          {/* Routines sit below To Do and Now and above Done: a section of their own, not inside Done's animated box, so one box never moves inside another */}
          {section.id === "done" && RELEASE.yourSylo.routines ? <RoutinesSection now={now} /> : null}
          {/* Done's heading stays with its rows: they are the virtualized list's (./ThingsList.tsx), placed at once as this header changes height, so a
              heading that settled on its own slid over them for a third of a second as a task moved in or out of Done (Mark done, Stop, Undo) */}
          <Animated.View layout={WEB || section.id === "done" ? undefined : settle}>
            {i > 0 ? <Rule /> : null}
            <TaskSectionView
              motion={motion}
              section={section}
              note={section.id === "done" ? words.doneNote : null}
              source={source}
              now={now}
              onOpen={onOpen}
              stay={stay}
              stayMs={stayMs}
            />
          </Animated.View>
        </Fragment>
      ))}
    </LayoutAnimationConfig>
  );
}

function TaskSectionView({
  motion,
  section,
  note,
  source,
  now,
  onOpen,
  stay,
  stayMs,
}: {
  /** The list's motion, read once for every section (./motion.ts). */
  motion: ListMotion;
  section: TaskSection;
  note: string | null;
  source: ThingsSource;
  now: number;
  onOpen: (t: Thing) => void;
  /** The to-dos just ticked that still show in To Do, and how long they stay. */
  stay: ReadonlySet<string>;
  stayMs: number;
}) {
  const { colors } = useTheme();
  const { settle, enter, exit } = motion;
  const open = useFolded((s) => !s.folded[section.id]);
  const toggle = useFolded((s) => s.toggle);
  const [all, setAll] = useState(false);
  const { things } = section;
  const limit = shownIn(section.id);
  // Done is last and can be long: its rows and its "Show more" are the screen's virtualized list (./ThingsList.tsx), so none are drawn here
  const listed = section.id === "done";
  const shown = listed ? [] : all ? things : things.slice(0, limit);
  const hidden = things.length - shown.length;
  // a section past one screenful reads in months
  // (a To Do list that holds to-dos is in its own order, not read by month)
  const byOrder = section.id === "todo" && !!source.todo;
  const groups = things.length > limit && !byOrder ? byMonth(shown, now) : [{ label: null, things: shown }];
  // the rows that can be dragged: To Do's own to-dos and routines. While one is on its way to Done they stay wrapped (so no box is rebuilt
  // under a tick) but none lifts
  const dragKeys = byOrder ? things.flatMap((t) => orderKeyOf(t) ?? []) : [];
  const settling = things.some((t) => t.state === "done");
  const dragIndex = (t: Thing) => (dragKeys.length > 0 ? shown.filter((x) => orderKeyOf(x) !== null).indexOf(t) : -1);
  const reorder = useReorder(dragKeys, source.todo?.move ?? noMove);
  const landed = byOrder ? reorder.landed(dragKeys.join("|")) : 0;
  const tone = SECTION_TONE[section.id];
  const dot = section.id === "progress" ? colors.accent.solid : section.id === "todo" ? colors.status.successSolid : colors.text.tertiary;
  return (
    <View style={listed ? styles.sectionHead : styles.section}>
      <SectionHead title={section.title} count={things.length} dot={dot} tone={tone} open={open} onPress={() => toggle(section.id)} />
      {open ? (
        <Animated.View entering={enter} exiting={exit}>
          {note && things.length > 0 ? (
            <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out" style={styles.note}>
              {unbroken(note, true)}
            </Text>
          ) : null}
          {things.length === 0 ? (
            <Text variant="subheadline" color="tertiary" lineBreakStrategyIOS="push-out" style={styles.empty}>
              {unbroken(section.empty, true)}
            </Text>
          ) : listed ? null : (
            groups.map((g, gi) => (
              <View key={g.label ?? gi}>
                {g.label ? <MonthHeading label={g.label} later={gi > 0} /> : null}
                <LayoutAnimationConfig key={landed} skipEntering skipExiting>
                  {g.things.map((t) => {
                    const at = dragIndex(t);
                    const moves = at < 0 || settling ? undefined : { up: reorder.step(at, -1), down: reorder.step(at, 1) };
                    const row = <TaskRow thing={t} now={now} source={source} onOpen={() => onOpen(t)} moves={moves} />;
                    const held =
                      at < 0 ? (
                        row
                      ) : (
                        <DragRow reorder={reorder} index={at} enabled={!settling && t.state !== "done"}>
                          {row}
                        </DragRow>
                      );
                    return (
                      <Animated.View key={t.id} layout={WEB ? undefined : settle} entering={enter} exiting={WEB ? undefined : exit}>
                        {WEB ? (
                          <FadeAtFold leaving={stay.has(t.id)} stayMs={stayMs}>
                            {held}
                          </FadeAtFold>
                        ) : (
                          held
                        )}
                      </Animated.View>
                    );
                  })}
                </LayoutAnimationConfig>
              </View>
            ))
          )}
          {!listed && things.length > limit ? (
            <ShowMore
              words={moreWords({ hidden, moreDone: false, loadingDone: false, paged: false, limit, title: section.title })}
              onPress={() => setAll(hidden > 0)}
            />
          ) : null}
        </Animated.View>
      ) : null}
    </View>
  );
}

const noMove = () => {};

/** The section's colour as a word: the heading takes it, as its dot does. */
const SECTION_TONE = { progress: "accent", todo: "success", done: "secondary" } as const satisfies Record<Section, "accent" | "success" | "secondary">;

/** A month's heading over its rows: in the rows' text column; a later one has room above it. */
export function MonthHeading({ label, later }: { label: string; later: boolean }) {
  return (
    <Text variant="footnote" color="tertiary" accessibilityRole="header" {...H2} style={[styles.month, later ? styles.monthLater : null]}>
      {label}
    </Text>
  );
}

/** "Show more" (or "Show fewer"): the button under a section's rows, in the rows' mark column. Its words are ./tasks.ts `moreWords`. */
export function ShowMore({ words, onPress }: { words: MoreWords; onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <PressableScale onPress={onPress} accessibilityRole="button" accessibilityLabel={words.label} accessibilityHint={words.hint} style={styles.more}>
      <MoreDots color={colors.text.tertiary} />
      <Text variant="callout" color="secondary">
        {words.text}
      </Text>
    </PressableScale>
  );
}

/** Six dots in two columns: the "more" glyph, in the mark column so it lines up with the marks above it. */
function MoreDots({ color }: { color: string }) {
  return (
    <View accessible={false} importantForAccessibility="no-hide-descendants" style={styles.moreMark}>
      <Svg width={14} height={18}>
        {[3, 9, 15].flatMap((y) => [3, 11].map((x) => <Circle key={`${x}-${y}`} cx={x} cy={y} r={1.4} fill={color} />))}
      </Svg>
    </View>
  );
}

function Rule() {
  const { colors } = useTheme();
  return <View style={[styles.rule, { backgroundColor: colors.separator }]} />;
}

/** A second-level heading (react-native-web renders it <h2>; native ignores the level). */
const H2 = { "aria-level": 2 } as object;

const styles = StyleSheet.create({
  section: { paddingTop: 20, paddingBottom: 8 },
  // Done: its rows and "Show more" follow in the virtualized list, which carries the 8 pt under them (./ThingsList.tsx)
  sectionHead: { paddingTop: 20 },
  rule: { height: StyleSheet.hairlineWidth, marginTop: 12 },
  // the heading's mark sits in the rows' mark column, so a section and its tasks line up down the left edge
  grow: { flex: 1 },
  note: { marginStart: MARK_COL + MARK_GAP, marginBottom: 2, maxWidth: 520 },
  empty: { marginStart: MARK_COL + MARK_GAP, paddingTop: 4, paddingBottom: 10, maxWidth: 520 },
  more: { flexDirection: "row", alignItems: "center", gap: MARK_GAP, minHeight: layout.hit },
  moreMark: { width: MARK_COL, alignItems: "center" },
  month: { marginStart: MARK_COL + MARK_GAP, marginBottom: 2 },
  monthLater: { marginTop: 14 },
});
