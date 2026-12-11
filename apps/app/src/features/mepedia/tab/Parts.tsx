/**
 * The tab's parts above the lists: the update line or job card under the title, the graph in its card (with the caption, the featured page and
 * the button to the full-screen graph under it, never over the nodes), the period (pills, sentence, bars), the strip the graph folds to, What
 * it was about, and the switch between Facts, Pages and Sources.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { LinearGradient } from "expo-linear-gradient";
import { SymbolView } from "expo-symbols";
import { type ReactNode, useCallback, useMemo } from "react";
import { StyleSheet, View } from "react-native";
import { radius, useReducedMotion, useScreenFocused, useTheme, type ViewStyleProp } from "@/design";
import { count as number } from "@/i18n/format";
import { useLanguageUpdates } from "@/i18n/Provider";
import { ChipName, ChipRow, ChipWord, chipLayout, GlassIconButton, PressableScale, Segmented, Text } from "@/ui";
import type { FeaturedPage } from "../front/new-view";
import { isFactNode } from "../graph/facts-growth";
import { GraphBoundary } from "../graph/GraphBoundary";
import { GraphViewToggle } from "../graph/GraphViewToggle";
import { GrowGraph } from "../graph/GrowGraph";
import { useGraphView } from "../graph/use-graph-view";
import { Breakdown } from "../growth/Breakdown";
import { ModePills, PeriodHeader } from "../growth/PeriodHeader";
import { storyText } from "../growth/story";
import { KindChips } from "../KindChips";
import type { PageEntry } from "../pages/source";
import type { Group } from "../palette";
import { kindColor } from "../palette";
import { KIND_WORD } from "../words";
import { captionWords, endWords } from "./caption";
import { graphGate } from "./fold";
import { PeriodBars } from "./PeriodBars";
import type { TabFact } from "./pipeline";
import { byGrain, factsByGrain, factsOf, jobTitle, newPagesOf, PHASE_WORD, stepsOf, type UpdateJob, waitingLine } from "./pipeline";
import { TARGET, TARGET_BOX } from "./targets";
import type { Tab } from "./use-tab";

// ── under the title: what is waiting, or the job that writes it ──────────────────────────────────────────────────────────────

/**
 * One line or one card. With nothing running: how many facts are waiting for tonight's update (nothing, when none are). While an update runs
 * (an import settled, the nightly job, a page's Update): its four steps and where it is, as the import view and Tasks show them, with Stop.
 * When it is done: what it did.
 */
/** `style` is the room around it, kept only while there is something to say: with no update waiting or running the line takes no room at all. */
export function UpdateBanner({ waiting, job, style }: { waiting: number; job: UpdateJob | null; style?: ViewStyleProp }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  if (job === null) {
    const words = waitingLine(waiting);
    if (words === undefined) return null;
    return (
      <View style={[styles.update, { backgroundColor: colors.bg.sunken, borderColor: colors.border.subtle }, style]} accessible accessibilityLabel={words}>
        <SymbolView name={{ ios: "moon.stars", android: "bedtime", web: "bedtime" }} size={14} tintColor={colors.text.secondary} />
        <Text variant="subheadline" color="secondary" style={styles.tabular}>
          <Text variant="subheadline.strong">{factsOf(waiting)}</Text> <Trans>waiting for tonight&rsquo;s update</Trans>
        </Text>
      </View>
    );
  }
  const steps = stepsOf(job);
  return (
    <View style={[styles.job, { backgroundColor: colors.bg.surface, borderColor: colors.border.subtle }, style]}>
      <View style={styles.jobHead}>
        <Text variant="subheadline.strong">{jobTitle(job.phase)}</Text>
        {job.phase === "done" || job.stop === undefined ? null : (
          <PressableScale
            onPress={job.stop}
            pressScale="pressSmall"
            accessibilityRole="button"
            accessibilityLabel={t`Stop the update`}
            hitSlop={10}
            containerStyle={[TARGET_BOX, styles.stopEdge]}
          >
            <Text variant="footnote" style={{ color: colors.accent.text }}>
              <Trans>Stop</Trans>
            </Text>
          </PressableScale>
        )}
      </View>
      {/* announced when the step changes, never on each tick of the detail line below */}
      <View
        style={styles.steps}
        accessible
        accessibilityLiveRegion="polite"
        accessibilityLabel={t`${{ title: jobTitle(job.phase) }}. ${{ phase: PHASE_WORD[job.phase] }}`}
      >
        {steps.map((s) => (
          <View key={s.phase} style={styles.step}>
            <View
              style={[
                styles.stepBar,
                { backgroundColor: s.state === "next" ? colors.border.default : colors.accent.solid, opacity: s.state === "past" ? 0.6 : 1 },
              ]}
            >
              {s.state === "on" ? <View style={[styles.stepFill, { width: `${Math.round(s.fill * 100)}%`, backgroundColor: colors.accent.solid }]} /> : null}
            </View>
            <Text variant="caption" numberOfLines={1} color={s.state === "on" ? "primary" : "tertiary"}>
              {PHASE_WORD[s.phase]}
            </Text>
          </View>
        ))}
      </View>
      <Text variant="footnote" color="secondary" style={styles.tabular}>
        {job.detail}
      </Text>
    </View>
  );
}

// ── the graph ─────────────────────────────────────────────────────────────────────────────────────────────────────────────

export function captionOf(tab: Tab): string {
  const lit = tab.picked !== null || tab.played >= 0 ? (tab.bar?.title ?? tab.set.bars[tab.played]?.title) : undefined;
  return captionWords(tab.factsThen, tab.shown.length, lit ?? endWords(tab.period, tab.index.now));
}

/**
 * The graph in its card. The caption, the featured page and the button to the full-screen graph sit in a line under the picture or in its corner:
 * nothing is drawn over the nodes but the one round button.
 */
export function GraphCard({
  tab,
  width,
  height,
  featured,
  onOpen,
  onOpenFact,
  onExpand,
  bleed = false,
  folded = false,
}: {
  tab: Tab;
  width: number;
  height: number;
  featured: FeaturedPage | undefined;
  onOpen: (id: string) => void;
  /** A tap on a fact's node (the Facts view): opens the fact as its row in the list does. */
  onOpenFact?: (fact: TabFact) => void;
  onExpand: () => void;
  /** Edge to edge, no corners: the phone and tablet column. */
  bleed?: boolean;
  /** The phone's strip stands in for the picture: it is off screen, so its frames stop. */
  folded?: boolean;
}) {
  const { colors, background, isDark } = useTheme();
  // over a person's own picture the card is no slab (a black box on a custom background looks wrong): the picture goes on under the
  // graph, quietened by a veil in its own look's direction (darker under white words, lighter under dark ones), which only adds to the contrast
  // the picture's treatment already holds the words to. It fades in and out at the card's top and foot, so no edge is drawn across the picture
  const photo = background === "photo";
  return (
    <View
      style={[
        styles.card,
        photo ? null : { backgroundColor: colors.bg.surface, borderColor: colors.border.subtle },
        photo ? null : bleed ? styles.bleed : styles.rounded,
        photo && !bleed ? styles.roundedClear : null,
      ]}
    >
      {photo ? <LinearGradient pointerEvents="none" colors={graphVeil(isDark)} locations={VEIL_STOPS} style={StyleSheet.absoluteFill} /> : null}
      <View style={{ width, height }}>
        {/* the picture and everything that follows the person's view and taps live under the boundary: whatever they throw stops here */}
        <GraphBoundary width={width} height={height}>
          <GraphStage
            tab={tab}
            width={width}
            height={height}
            onOpen={onOpen}
            {...(onOpenFact === undefined ? null : { onOpenFact })}
            onExpand={onExpand}
            bleed={bleed}
            folded={folded}
          />
        </GraphBoundary>
      </View>
      <ChipRow style={[styles.foot, { borderTopColor: photo ? "transparent" : colors.separator }]}>
        <Text variant="caption.strong" color="secondary" style={[styles.tabular, styles.cap]} numberOfLines={1}>
          {captionOf(tab)}
        </Text>
        {featured ? <FeaturedChip featured={featured} onOpen={onOpen} compact={tab.picked !== null || tab.played >= 0} /> : null}
      </ChipRow>
    </View>
  );
}

/**
 * The graph card's ground over a person's picture, top to foot: a veil toward the words' far end (so it can only add to their contrast), faded in
 * and out at its edges (`VEIL_STOPS`).
 */
export function graphVeil(dark: boolean): readonly [string, string, string, string] {
  const veil = dark ? "rgba(0,0,0,0.24)" : "rgba(255,255,255,0.32)";
  const none = dark ? "rgba(0,0,0,0)" : "rgba(255,255,255,0)";
  return [none, veil, veil, none];
}
const VEIL_STOPS = [0, 0.1, 0.9, 1] as const;

/** The card's picture: the graph, the Pages | Facts switch and the button to the full screen. */
function GraphStage({
  tab,
  width,
  height,
  onOpen,
  onOpenFact,
  onExpand,
  bleed,
  folded,
}: {
  tab: Tab;
  width: number;
  height: number;
  onOpen: (id: string) => void;
  onOpenFact?: (fact: TabFact) => void;
  onExpand: () => void;
  bleed: boolean;
  folded: boolean;
}) {
  useLanguageUpdates();
  const reduced = useReducedMotion();
  // a tab stays mounted behind the others and behind a pushed page: the frames run only while this screen is in front
  const { focused, paused } = graphGate({ screenFocused: useScreenFocused(), folded });
  const { view, setView, ready } = useGraphView();
  const asFacts = ready && view === "facts";
  // the facts as they stood then (the index holds them oldest first): the same list while the period and the facts stand
  const all = tab.index.facts;
  const then = tab.factsThen;
  const facts = useMemo(() => all.slice(0, then), [all, then]);
  const byKey = useMemo(() => new Map(facts.map((f) => [f.key, f])), [facts]);
  const press = useCallback(
    (id: string | null) => {
      if (id === null) return;
      if (!isFactNode(id)) return onOpen(id);
      const fact = byKey.get(id.slice("fact:".length));
      if (fact !== undefined) onOpenFact?.(fact as TabFact);
    },
    [byKey, onOpen, onOpenFact],
  );
  const factsNow = tab.factsThen;
  const pagesNow = tab.shown.length;
  const label = asFacts
    ? t`The graph of your facts as they stood then: ${factsNow} facts, ${pagesNow} pages. The lists below hold them.`
    : t`The graph of your pages as they stood then: ${factsNow} facts, ${pagesNow} pages. The lists below hold them.`;
  return (
    <>
      <GrowGraph
        pages={tab.shown}
        mode="live"
        width={width}
        height={height}
        focused={focused}
        paused={paused}
        reduced={reduced}
        view={asFacts ? "facts" : "pages"}
        facts={facts}
        onPress={press}
        sharesScroll={bleed}
        accessibilityLabel={label}
      />
      <View style={styles.viewToggle}>
        <GraphViewToggle view={view} onChange={setView} />
      </View>
      <View style={styles.expand}>
        <GlassIconButton
          symbol="arrow.up.left.and.arrow.down.right"
          fallback="open_in_full"
          label={t`Open the graph full screen`}
          onPress={onExpand}
          size={44}
          iconSize={17}
          raised
        />
      </View>
    </>
  );
}

function FeaturedChip({ featured, onOpen, compact }: { featured: FeaturedPage; onOpen: (id: string) => void; compact: boolean }) {
  useLanguageUpdates();
  const { colors, scheme } = useTheme();
  const page = featured.page;
  return (
    <PressableScale
      onPress={() => onOpen(page.id)}
      pressScale="pressSmall"
      accessibilityRole="link"
      accessibilityLabel={t`Featured: ${{ name: page.name }}. ${{ kind: KIND_WORD[page.kind] }}`}
      accessibilityHint={t`Opens the page`}
      hitSlop={6}
      containerStyle={styles.featuredBox}
      style={styles.featured}
    >
      {compact ? null : (
        <ChipWord variant="caption" color="tertiary">
          <Trans>Featured</Trans>
        </ChipWord>
      )}
      <View style={[styles.fdot, { backgroundColor: kindColor(page.kind, scheme) }]} />
      <ChipName variant="caption.strong">{page.name}</ChipName>
      <SymbolView name={{ ios: "chevron.right", android: "chevron_right", web: "chevron_right" }} size={10} tintColor={colors.text.tertiary} />
    </PressableScale>
  );
}

/** The strip the graph folds to: the period, its facts, and the way back to the picture. */
export function FoldStrip({ tab, onOpenGraph }: { tab: Tab; onOpenGraph?: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <View style={[styles.strip, { backgroundColor: colors.bg.surface, borderColor: colors.border.subtle }]}>
      <PressableScale
        onPress={() => tab.step(-1)}
        disabled={!tab.canBack}
        accessibilityRole="button"
        accessibilityLabel={t`Previous period`}
        hitSlop={8}
        pressScale="pressSmall"
        containerStyle={TARGET_BOX}
        style={{ opacity: tab.canBack ? 1 : 0.3 }}
      >
        <SymbolView name={{ ios: "chevron.left", android: "chevron_left", web: "chevron_left" }} size={16} tintColor={colors.text.secondary} />
      </PressableScale>
      <View style={styles.stripWords}>
        <Text variant="subheadline.strong" numberOfLines={1}>
          {tab.period.title}
        </Text>
        <Text variant="footnote" color="tertiary" numberOfLines={1} style={styles.tabular}>
          {factsOf(tab.periodScope.facts.length)}
        </Text>
      </View>
      <PressableScale
        onPress={() => tab.step(1)}
        disabled={!tab.canNext}
        accessibilityRole="button"
        accessibilityLabel={t`Next period`}
        hitSlop={8}
        pressScale="pressSmall"
        containerStyle={TARGET_BOX}
        style={{ opacity: tab.canNext ? 1 : 0.3 }}
      >
        <SymbolView name={{ ios: "chevron.right", android: "chevron_right", web: "chevron_right" }} size={16} tintColor={colors.text.secondary} />
      </PressableScale>
      {onOpenGraph === undefined ? null : (
        <PressableScale
          onPress={onOpenGraph}
          accessibilityRole="button"
          accessibilityLabel={t`Open the graph`}
          accessibilityHint={t`Scrolls back to the graph`}
          pressScale="pressSmall"
          containerStyle={TARGET_BOX}
          style={[styles.openGraph, { backgroundColor: colors.accent.subtle }]}
        >
          <SymbolView name={{ ios: "point.3.connected.trianglepath.dotted", android: "hub", web: "hub" }} size={14} tintColor={colors.accent.text} />
          <Text variant="footnote" style={[styles.openWords, { color: colors.accent.text }]}>
            <Trans>Open graph</Trans>
          </Text>
        </PressableScale>
      )}
    </View>
  );
}

/**
 * What stays at the top of the right column on the wide layout once the period's sentence, bars and breakdown have scrolled off: the period
 * (‹ title ›, with its pills) and the switch between Facts, Pages and Sources, so a period or a list can be changed without scrolling back.
 */
export function StickyHead({ tab, switcher }: { tab: Tab; switcher: ReactNode }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.sticky, { backgroundColor: colors.bg.canvas, borderBottomColor: colors.separator }]}>
      <FoldStrip tab={tab} />
      <ModePills mode={tab.mode} onMode={tab.setMode} />
      {switcher}
    </View>
  );
}

// ── the period ───────────────────────────────────────────────────────────────────────────────────────────────────────────

function barCaption(bar: { title: string; facts: number; pages: number }): string {
  const { title } = bar;
  const facts = factsOf(bar.facts);
  if (bar.pages <= 0) return t`${title} · ${facts}`;
  const pages = newPagesOf(bar.pages);
  return t`${title} · ${facts} · ${pages}`;
}

/** Under the bars with none picked: the period's facts, the pages it started (left out when it started none) and what a bar is. */
function periodCaption(tab: Tab): string {
  const facts = factsOf(tab.set.total);
  const by = byGrain(tab.set.grain);
  const fresh = tab.periodScope.fresh.length;
  if (fresh === 0) return t`${facts} · ${by}`;
  const pages = newPagesOf(fresh);
  return t`${facts} · ${pages} · ${by}`;
}

export function PeriodBlock({ tab, barsHeight = 104, header = true }: { tab: Tab; barsHeight?: number; header?: boolean }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const { bar } = tab;
  return (
    <View style={styles.period}>
      {header ? (
        <View style={styles.pcenter}>
          <PeriodHeader period={tab.period} mode={tab.mode} canBack={tab.canBack} canNext={tab.canNext} onStep={tab.step} onMode={tab.setMode} />
        </View>
      ) : null}
      <Text variant="title.3" color="secondary" style={styles.story} accessibilityLiveRegion="polite" accessibilityLabel={storyText(tab.story)}>
        {tab.story.map((part, i) => (
          <Text key={`${i}:${part.text}`} variant="title.3" color={part.strong ? "primary" : "secondary"}>
            {part.text}
          </Text>
        ))}
      </Text>
      <PeriodBars
        set={tab.set}
        picked={tab.picked}
        played={tab.played}
        playing={tab.playing}
        onPick={tab.pick}
        onPlay={tab.play}
        height={barsHeight}
        play={reduced ? "none" : "left"}
        label={t`${{ title: tab.period.title }}, ${{ by: factsByGrain(tab.set.grain) }}`}
      />
      <View style={styles.caption}>
        <Text variant="footnote" color="tertiary" style={styles.tabular}>
          {bar ? barCaption(bar) : periodCaption(tab)}
        </Text>
        {bar ? (
          <PressableScale
            onPress={() => tab.pick(null)}
            accessibilityRole="button"
            accessibilityLabel={t`Show the whole period`}
            pressScale="pressSmall"
            hitSlop={8}
            containerStyle={TARGET_BOX}
          >
            <Text variant="footnote" style={{ color: colors.accent.text }}>
              <Trans>Show all</Trans>
            </Text>
          </PressableScale>
        ) : null}
      </View>
    </View>
  );
}

// ── what it was about, and the lists' switch ─────────────────────────────────────────────────────────────────────────────

export function About({ tab }: { tab: Tab }) {
  useLanguageUpdates();
  if (tab.scope.facts.length === 0) return null;
  return (
    <Section title={t`What it was about`} right={factsOf(tab.scope.facts.length)}>
      <Breakdown kinds={tab.scope.kinds} />
    </Section>
  );
}

export function Section({ title, right, children }: { title: string; right?: string; children: ReactNode }) {
  return (
    <View style={styles.section}>
      <View style={styles.sectionHead}>
        <Text variant="headline" accessibilityRole="header">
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

export function ListSwitch({ tab, hasSources }: { tab: Tab; hasSources: boolean }) {
  useLanguageUpdates();
  const facts = number(tab.scope.facts.length);
  const pages = number(tab.scope.touched.length);
  const sources = number(tab.scope.sources.length);
  const options = [
    { id: "facts" as const, label: tab.scope.facts.length > 0 ? t`Facts · ${facts}` : t`Facts` },
    { id: "pages" as const, label: tab.scope.touched.length > 0 ? t`Pages · ${pages}` : t`Pages` },
    ...(hasSources ? [{ id: "sources" as const, label: tab.scope.sources.length > 0 ? t`Sources · ${sources}` : t`Sources` }] : []),
  ];
  return <Segmented label={t`Show`} options={options} value={tab.list} onChange={tab.setList} />;
}

/** The kinds of the pages the Pages list is drawn from (the ones the period touched, or the ones a search found), for its pills. */
export function PagePills({ pages, group, onGroup }: { pages: readonly PageEntry[]; group: Group | null; onGroup: (g: Group | null) => void }) {
  return <KindChips pages={pages} focus={group} onFocus={onGroup} />;
}

const styles = StyleSheet.create({
  update: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    minHeight: 36,
    borderRadius: radius.full,
    borderWidth: StyleSheet.hairlineWidth,
    alignSelf: "flex-start",
  },
  job: {
    alignSelf: "stretch",
    gap: 10,
    paddingHorizontal: 12,
    paddingBottom: 12,
    paddingTop: 0,
    borderRadius: radius.row,
    borderWidth: StyleSheet.hairlineWidth,
  },
  jobHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", minHeight: TARGET },
  // the box reaches into the card's padding, so the word stays where it was
  stopEdge: { marginRight: -12 },
  steps: { flexDirection: "row", gap: 6 },
  step: { flex: 1, gap: 4 },
  stepBar: { height: 4, borderRadius: 2, overflow: "hidden" },
  stepFill: { height: 4, borderRadius: 2 },
  card: { overflow: "hidden", position: "relative" },
  bleed: { borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth },
  rounded: { borderRadius: radius.card, borderWidth: StyleSheet.hairlineWidth },
  // over a picture, a card in a column keeps its corners for the veil and draws no edge
  roundedClear: { borderRadius: radius.card },
  expand: { position: "absolute", right: 10, top: 10 },
  viewToggle: { position: "absolute", left: 10, top: 10 },
  // a ChipRow: at the largest text size the featured page goes to a line of its own, whole, and never past the screen's edge
  foot: {
    justifyContent: "space-between",
    paddingHorizontal: 14,
    paddingVertical: 6,
    minHeight: 40,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  cap: { flexShrink: 1, minWidth: 0 },
  featuredBox: { flexShrink: 1, minWidth: 0, maxWidth: "100%" },
  featured: chipLayout.chip,
  fdot: { width: 8, height: 8, borderRadius: 4 },
  strip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 6,
    minHeight: 52,
    borderRadius: radius.row,
    borderWidth: StyleSheet.hairlineWidth,
  },
  stripWords: { flex: 1, minWidth: 0 },
  sticky: { position: "absolute", zIndex: 5, top: 0, left: 0, right: 0, gap: 10, paddingBottom: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  openGraph: { flexDirection: "row", alignItems: "center", gap: 6, paddingHorizontal: 12, minHeight: 36, borderRadius: radius.full },
  openWords: { fontWeight: "600" },
  period: { gap: 14 },
  pcenter: { width: "100%", maxWidth: 520, alignSelf: "center" },
  story: { letterSpacing: -0.3 },
  // the 44 pt "Show all" is drawn over the gap above it, so the line sits where it did
  caption: { flexDirection: "row", justifyContent: "space-between", alignItems: "center", minHeight: TARGET, marginTop: -14 },
  section: { gap: 10 },
  sectionHead: { flexDirection: "row", justifyContent: "space-between", alignItems: "baseline" },
  tabular: { fontVariant: ["tabular-nums"] },
});
