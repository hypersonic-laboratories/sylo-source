/**
 * Growth: how Mepedia has grown, a period at a time. It is its own piece, with no sheet or screen of its own, so a sheet (./GrowthSheet) or the
 * Mepedia tab can hold it; the host gives it the scroll.
 *
 *   ‹        This week         ›                   the period, and the arrows between periods
 *          Oct 19 - 25
 *   ( Day ) [ Week ] ( Month ) ( Year )
 *   Max learned 33 facts about you this week, mostly about Car search and Mill Road, and started 1 new page.
 *   ( ▶ )  ▁▂▁▃▂▁▁▂▅▂▁▁▂▁▃▂▁▁▂▁                    the timeline: drag it, or play it
 *   Watch it grow                                   Mepedia as it stood at the cursor; a tap on a page opens it
 *   [ graph ]
 *   What it was about                               the period's facts by kind
 *   ▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇  ● Person 39%  ● Project 21% …
 *   [ Facts | Pages ]                               the period's facts and pages
 *
 * Wide (the room it is given is at least `WIDE_FROM`): the header, the sentence and the timeline across the top, then the graph on the left and
 * the breakdown and the lists on the right.
 * It reads the facts and pages the app holds, so a new person (no facts yet) sees a short note instead, and the numbers work out again only when
 * a fact or a page changes (./aggregate keeps each period's numbers).
 */

import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type ReactNode, useCallback, useDeferredValue, useEffect, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useReducedMotion } from "@/design";
import { useNow } from "@/features/things/useNow";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useAgentName } from "@/state/onboarding";
import { Text } from "@/ui";
import { Skeleton, SkeletonText } from "@/ui/Skeleton";
import { dayWords } from "../../things/time";
import { factsOfNotes } from "../front/new-view";
import { H2 } from "../IndexParts";
import type { NotedSource } from "../noted/source";
import { useMepediaSource, useNotedState } from "../noted/use-noted";
import type { PagesSource } from "../pages/source";
import { usePages } from "../pages/use-pages";
import { useWatchSources } from "../sources/use-sources";
import { barsOf, buildIndex, countUpTo, fractionOf, marksOf, onlyOwnPages, pagesAsOf, statsOf } from "./aggregate";
import { Breakdown } from "./Breakdown";
import { GrowthGraph } from "./GrowthGraph";
import { GrowthLists } from "./GrowthLists";
import { PeriodHeader } from "./PeriodHeader";
import { PeriodLine } from "./PeriodLine";
import { type Mode, reachOf } from "./periods";
import { storyOf, storyText } from "./story";
import { Timeline } from "./Timeline";
import { type GrowthStart, useGrowth } from "./use-growth";

/** The room (pt) from which the two columns sit side by side. */
export const WIDE_FROM = 760;
/** The most bars the timeline draws: a longer history shares them. */
const BARS = 140;

export type GrowthStartAt = GrowthStart;

export function GrowthView({
  notes,
  pages: source,
  start,
  onOpenPage,
}: {
  notes: NotedSource;
  pages: PagesSource;
  /** Where to open: a mode and a moment in it (a bar on the chart opens its day). Absent: this week. */
  start?: { mode?: Mode; at?: number };
  /** A tap on a page, in the graph or in the Pages list: the host takes the person there. */
  onOpenPage: (id: string) => void;
}) {
  useLanguageUpdates();
  const name = useAgentName();
  const now = useNow();
  const state = useNotedState(notes);
  const { pages, loading } = usePages(source);
  useWatchSources(useMepediaSource().sources);
  // the history is the whole list, not the newest part of it
  useEffect(() => {
    if (state.more && !state.readingAll && state.status === "ready") notes.does?.readAll();
  }, [notes, state.more, state.readingAll, state.status]);
  const facts = useMemo(() => factsOfNotes(state.lines, pages), [state.lines, pages]);
  const lines = useMemo(() => new Map(state.lines.map((line) => [line.id, line])), [state.lines]);
  const [width, setWidth] = useState(0);
  const wide = width >= WIDE_FROM;
  const body = (children: ReactNode) => (
    <View style={styles.root} onLayout={(e) => setWidth(Math.floor(e.nativeEvent.layout.width))}>
      {children}
    </View>
  );
  if (loading && facts.length === 0)
    return body(
      <Skeleton loading label={t`Loading how Mepedia grew`} bones={<SkeletonText variant="body" lines={6} />}>
        {null}
      </Skeleton>,
    );
  if (facts.length === 0) return body(<NothingYet name={name} />);
  return body(<Loaded facts={facts} pages={pages} lines={lines} doing={state.doing} name={name} now={now} wide={wide} start={start} onOpenPage={onOpenPage} />);
}

function NothingYet({ name }: { name: string }) {
  return (
    <View style={styles.nothing} accessibilityLiveRegion="polite">
      <Text variant="title.3" align="center" accessibilityRole="header">
        <Trans>Nothing to watch yet</Trans>
      </Text>
      <Text variant="body" color="secondary" align="center">
        <Trans>As {name} learns about you, you will see Mepedia grow here, a day at a time.</Trans>
      </Text>
    </View>
  );
}

function Loaded({
  facts,
  pages,
  lines,
  doing,
  name,
  now,
  wide,
  start,
  onOpenPage,
}: {
  facts: ReturnType<typeof factsOfNotes>;
  pages: Parameters<typeof buildIndex>[1];
  lines: React.ComponentProps<typeof GrowthLists>["lines"];
  doing: React.ComponentProps<typeof GrowthLists>["doing"];
  name: string;
  now: number;
  wide: boolean;
  start: GrowthStart | undefined;
  onOpenPage: (id: string) => void;
}) {
  useLanguageUpdates();
  const reduced = useReducedMotion();
  const index = useMemo(() => buildIndex(facts, pages, now), [facts, pages, now]);
  const g = useGrowth(index, start, reduced);
  const stats = statsOf(index, g.period);
  // a drag crosses many periods: the lists follow when the finger rests, the thumb and the graph at once
  const listStats = useDeferredValue(stats);

  const bars = useMemo(() => barsOf(index, BARS), [index]);
  // not memoised: its words follow the language, and it is five short strings
  const marks = marksOf(index.begin, index.now);
  const band = useMemo(() => [fractionOf(index, g.period.start), fractionOf(index, Math.min(g.period.end, index.now))] as const, [index, g.period]);
  const glide = useMemo(() => (g.glide ? { ...g.glide, from: fractionOf(index, g.glide.from), to: fractionOf(index, g.glide.to) } : null), [index, g.glide]);
  const shown = pagesAsOf(index, g.cursor);
  const atEnd = g.cursor >= reachOf(g.period, index.now) && g.period.current;
  const asOf = atEnd ? t`now` : dayWords(g.cursor, index.now);
  const factsThen = countUpTo(index.times, g.cursor);
  const factsWords = plural(factsThen, { one: "# fact", other: "# facts" });
  const pagesWords = plural(shown.length, { one: "# page", other: "# pages" });
  const caption = t`${factsWords} · ${pagesWords} · ${asOf}`;

  // not memoised: the sentence is in the language on screen
  const story = storyOf({
    period: g.period,
    now: index.now,
    facts: stats.facts.length,
    top: stats.top.map((each) => ({ name: each.page.name, n: each.n })),
    newPages: stats.fresh.length,
  });
  const { title: periodTitle, sub: periodSub } = g.period;
  const open = useCallback((id: string) => onOpenPage(id), [onOpenPage]);

  const intro = (
    <View style={styles.intro}>
      <View style={styles.header}>
        <PeriodHeader period={g.period} mode={g.mode} canBack={g.canBack} canNext={g.canNext} onStep={g.step} onMode={g.setMode} />
      </View>
      <PeriodLine parts={story} label={storyText(story)} />
      <Timeline
        bars={bars}
        at={fractionOf(index, g.cursor)}
        band={band}
        marks={marks}
        playing={g.playing}
        glide={glide}
        onPlay={g.play}
        onScrub={g.scrub}
        onStep={g.step}
        valueText={t`${periodTitle}, ${periodSub}`}
      />
    </View>
  );
  const grow = (
    <Section title={t`Watch it grow`}>
      <GrowthGraph pages={shown} total={index.pages.length} caption={caption} onOpen={open} />
    </Section>
  );
  const kinds =
    stats.facts.length > 0 ? (
      <Section title={t`What it was about`} right={plural(stats.facts.length, { one: "# fact", other: "# facts" })}>
        <Breakdown kinds={stats.kinds} />
      </Section>
    ) : null;
  const lists = <GrowthLists stats={listStats} lines={lines} doing={doing} name={name} now={index.now} ownOnly={onlyOwnPages(index.pages)} onOpenPage={open} />;
  if (wide)
    return (
      <View style={styles.column}>
        {intro}
        <View style={styles.wide}>
          <View style={styles.left}>{grow}</View>
          <View style={styles.right}>
            {kinds}
            {lists}
          </View>
        </View>
      </View>
    );
  return (
    <View style={styles.column}>
      {intro}
      {grow}
      {kinds}
      {lists}
    </View>
  );
}

export function Section({ title, right, children }: { title: string; right?: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <View style={styles.sectionHead}>
        <Text variant="headline" accessibilityRole="header" {...H2}>
          {title}
        </Text>
        {right ? (
          <Text variant="footnote" color="tertiary" style={styles.tabular}>
            {right}
          </Text>
        ) : null}
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { width: "100%" },
  nothing: { gap: 8, paddingVertical: 40, paddingHorizontal: 12, alignItems: "center" },
  column: { gap: 24 },
  wide: { flexDirection: "row", alignItems: "flex-start", gap: 32 },
  left: { flex: 1.25 },
  right: { flex: 1, gap: 24, minWidth: 320 },
  intro: { gap: 16 },
  header: { width: "100%", maxWidth: 520, alignSelf: "center" },
  section: { gap: 10 },
  sectionHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline" },
  tabular: { fontVariant: ["tabular-nums"] },
});
