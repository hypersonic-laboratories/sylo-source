/**
 * The graph full screen (/mepedia/grow, the button in the tab's graph): the graph on the video card (./GpuGraph, the pages graph where the card cannot) with the screen to itself.
 *
 *   ( ✕ )         Graph                      the same count the tab's caption gives
 *                 58 pages
 *   ( All ) ( ● People 8 ) ( ● Places 18 ) ( ●● Plans 12 ) …     one group lit, the others left out
 *   ( Pages | Facts )        the account's choice: every fact is a node in Facts
 *   ┌──────────────────────────────────────┐
 *   │          the graph, edge to edge     │   drag a page, pinch to zoom, tap a page
 *   └──────────────────────────────────────┘
 *   ● Harbor Street Cafe   Place · 37 facts        [ Open page ]      the page tapped; tapping it again opens it
 *
 * Nothing here is drawn that the tab's graph does not draw: the filter hands it fewer pages, and the page tapped is its `selected`.
 */

import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type Href, router } from "expo-router";
import { useEffect, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { layout, radius, useReducedMotion, useScreenFocused, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, GlassIconButton, Text } from "@/ui";
import { type FrontFact, factFace, factPress } from "../front/new-view";
import { KindChips } from "../KindChips";
import { SHOW_FACT } from "../noted/hidden-words";
import { useMepediaSource } from "../noted/use-noted";
import { useRevealed } from "../noted/use-revealed";
import { useCountedPages } from "../pages/use-counted";
import { type Group, groupOf, kindColor } from "../palette";
import { useTabData } from "../tab/use-data";
import { YOU } from "../types";
import { kindWordOf } from "../words";
import { factNodeId, isFactNode } from "./facts-growth";
import { fullGraphFacts, fullGraphPages } from "./full-view";
import { GpuGraph } from "./GpuGraph";
import { GraphBoundary } from "./GraphBoundary";
import { GraphViewToggle } from "./GraphViewToggle";
import type { GraphView } from "./graph-view";
import { useGraphView } from "./use-graph-view";

/** The picked fact's card: its words and where it is from. A sensitive fact names no page, shows no page's colour and opens nothing until shown. */
function FactCard({ fact, now, onOpen }: { fact: FrontFact; now: number; onOpen: () => void }) {
  useLanguageUpdates();
  const { colors, scheme } = useTheme();
  const { shown, reveal } = useRevealed();
  const hidden = fact.sensitive && !shown.has(fact.lineId);
  const face = factFace(fact, now, !hidden);
  return (
    <View style={[styles.card, { backgroundColor: colors.bg.surface, borderColor: colors.border.subtle }]} accessibilityLiveRegion="polite">
      <View style={[styles.dot, { backgroundColor: face.page === undefined ? colors.text.tertiary : kindColor(face.page.kind, scheme) }]} />
      <View style={styles.cardText}>
        <Text variant="headline" numberOfLines={2}>
          {face.words}
        </Text>
        {face.who === undefined ? null : (
          <Text variant="footnote" color="secondary" numberOfLines={1}>
            {face.who}
          </Text>
        )}
      </View>
      {hidden ? (
        <Button label={SHOW_FACT.label} variant="ink" size="card" block={false} onPress={() => reveal(fact.lineId)} accessibilityHint={SHOW_FACT.hint} />
      ) : null}
      {face.page === undefined ? null : <Button label={t`Open page`} variant="ink" size="card" block={false} onPress={onOpen} />}
    </View>
  );
}

export function FullGraph({ view: opened }: { view?: GraphView }) {
  useLanguageUpdates();
  const { colors, scheme } = useTheme();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const focused = useScreenFocused();
  const mepedia = useMepediaSource();
  const { data } = useTabData(mepedia);
  const { shown: revealed } = useRevealed();
  const account = useGraphView();
  // the view the screen was opened in (the card's) holds until the person changes it here
  const [chosen, setChosen] = useState<GraphView | undefined>(opened);
  const view = chosen ?? account.view;
  const ready = chosen !== undefined || account.ready;
  const setView = (next: GraphView) => {
    setChosen(next);
    account.setView(next);
  };
  const asFacts = ready && view === "facts";
  // the pages the tab counts: a page of hidden facts only is neither counted nor drawn here, as on the tab
  const { pages, loading } = useCountedPages(mepedia);
  const [group, setGroup] = useState<Group | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [stage, setStage] = useState({ w: 0, h: 0 });

  const shown = useMemo(() => fullGraphPages(pages, group, groupOf, YOU), [pages, group]);
  const facts = useMemo(() => fullGraphFacts(data?.facts ?? [], shown, group), [data?.facts, shown, group]);
  const pickedFact = picked !== null && isFactNode(picked) ? facts.find((f) => factNodeId(f.key) === picked) : undefined;
  const pickedPage = picked === null || isFactNode(picked) ? undefined : shown.find((p) => p.id === picked);
  const openFact = (fact: (typeof facts)[number]) => {
    // a sensitive fact never says which page it is on, so it opens nothing until the person shows it
    if (fact.sensitive && !revealed.has(fact.lineId)) return;
    const press = factPress(fact, undefined);
    if (press?.kind === "page") router.push(press.href as Href);
  };
  // the picked node belongs to the view it was picked in: whoever changed the view (this screen, another device, the cache), it lets go
  useEffect(() => {
    setPicked(null);
  }, [view]);
  const close = () => (router.canGoBack() ? router.back() : router.replace("/mepedia"));
  const open = (id: string) => router.push(`/mepedia/${id}` as Href);
  // a tap on a page lights it and shows its card; a second tap on the same page opens it; a tap on empty space lets go
  const press = (id: string | null) => {
    if (id !== null && id === picked) {
      if (pickedFact !== undefined) openFact(pickedFact);
      else open(id);
    } else setPicked(id);
  };
  const count = asFacts ? plural(facts.length, { one: "# fact", other: "# facts" }) : plural(pages.length, { one: "# page", other: "# pages" });
  const kindPages = plural(shown.length, { one: "# page", other: "# pages" });
  const label = asFacts
    ? group === null
      ? t`Your facts as a graph, ${count}. The Pages list on Mepedia's tab holds every one.`
      : t`Your facts as a graph, ${count}, ${kindPages} of the kind picked. The Pages list on Mepedia's tab holds every one.`
    : group === null
      ? t`Your pages as a graph, ${count}. The Pages list on Mepedia's tab holds every one.`
      : t`Your pages as a graph, ${count}, ${kindPages} of the kind picked. The Pages list on Mepedia's tab holds every one.`;
  const hint = asFacts
    ? t`Hold a fact to move it · pinch to zoom · tap one, then tap it again to open`
    : t`Hold a page to move it · pinch to zoom · tap one, then tap it again to open`;
  const nothing = !loading && pages.length <= 1;

  return (
    <View style={[styles.fill, { backgroundColor: colors.bg.canvas }]}>
      <View style={[styles.top, { paddingTop: insets.top + 8 }]}>
        <GlassIconButton symbol="xmark" fallback="close" label={t`Close the graph`} onPress={close} size={44} iconSize={16} raised />
        <View style={styles.titles} accessible accessibilityRole="header" accessibilityLabel={t`Graph, ${count}`}>
          <Text variant="headline" align="center">
            <Trans>Graph</Trans>
          </Text>
          <Text variant="footnote" color="tertiary" align="center" style={styles.tabular}>
            {count}
          </Text>
        </View>
        <View style={styles.balance} />
      </View>
      <View style={[styles.toggle, { paddingHorizontal: layout.gutter.compact }]}>
        <GraphViewToggle view={view} onChange={setView} />
      </View>
      <View style={[styles.chips, { paddingHorizontal: layout.gutter.compact }]}>
        <KindChips pages={pages} focus={group} onFocus={setGroup} />
      </View>
      <View style={styles.stage} onLayout={(e) => setStage({ w: Math.floor(e.nativeEvent.layout.width), h: Math.floor(e.nativeEvent.layout.height) })}>
        {nothing ? (
          <View style={styles.empty}>
            <Text variant="body" color="secondary" align="center">
              <Trans>Nothing to draw yet. Pages show up here as your Sylo learns about the people and places in your life.</Trans>
            </Text>
          </View>
        ) : null}
        {stage.w > 0 && stage.h > 80 && !loading ? (
          <GraphBoundary width={stage.w} height={stage.h}>
            <GpuGraph
              pages={shown}
              view={asFacts ? "facts" : "pages"}
              facts={facts}
              mode="live"
              width={stage.w}
              height={stage.h}
              focused={focused}
              reduced={reduced}
              selected={picked}
              onPress={press}
              accessibilityLabel={label}
            />
          </GraphBoundary>
        ) : null}
      </View>
      <View style={[styles.foot, { paddingBottom: insets.bottom + 12 }]}>
        {pickedFact !== undefined ? (
          <FactCard fact={pickedFact} now={data?.now ?? Date.now()} onOpen={() => openFact(pickedFact)} />
        ) : pickedPage ? (
          <View style={[styles.card, { backgroundColor: colors.bg.surface, borderColor: colors.border.subtle }]} accessibilityLiveRegion="polite">
            <View style={[styles.dot, { backgroundColor: kindColor(pickedPage.kind, scheme) }]} />
            <View style={styles.cardText}>
              <Text variant="headline" numberOfLines={1}>
                {pickedPage.short ?? pickedPage.name}
              </Text>
              <Text variant="footnote" color="secondary" numberOfLines={1}>
                {pickedPage.second.length > 0 ? pickedPage.second : kindWordOf(pickedPage)}
              </Text>
            </View>
            <Button label={t`Open page`} variant="ink" size="card" block={false} onPress={() => open(pickedPage.id)} />
          </View>
        ) : (
          <Text variant="footnote" color="tertiary" align="center" style={styles.hint}>
            {hint}
          </Text>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  top: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: layout.gutter.compact, paddingBottom: 6 },
  titles: { flex: 1, alignItems: "center" },
  balance: { width: 44 },
  toggle: { alignItems: "center", paddingBottom: 8 },
  chips: { paddingBottom: 2 },
  stage: { flex: 1, minHeight: 160, overflow: "hidden" },
  empty: { position: "absolute", top: 0, bottom: 0, left: 0, right: 0, alignItems: "center", justifyContent: "center", paddingHorizontal: 32 },
  foot: { paddingHorizontal: layout.gutter.compact, paddingTop: 8, minHeight: 72, justifyContent: "center" },
  hint: { paddingHorizontal: 12 },
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingVertical: 10,
    paddingLeft: 14,
    paddingRight: 10,
    borderRadius: radius.card,
    borderWidth: StyleSheet.hairlineWidth,
  },
  dot: { width: 10, height: 10, borderRadius: 5 },
  cardText: { flex: 1, minWidth: 0, gap: 1 },
  tabular: { fontVariant: ["tabular-nums"] },
});
