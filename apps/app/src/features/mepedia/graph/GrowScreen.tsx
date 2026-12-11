/**
 * Watch it grow (/mepedia/grow, and /mepedia/grow?page=<id> for one page and what is near it): the pages of Mepedia born one after another,
 * the graph (./GrowGraph) laying itself out as they come, in a few seconds (a replay is by rank, so a year of notes and a week play alike).
 *
 *   Watch it grow                                  Back and the title
 *   ┌──────────────────────────────────────┐
 *   │            the graph                 │      tap a page to see it; drag to move, pinch or scroll to zoom
 *   └──────────────────────────────────────┘
 *   Maya                         [ Open ]          the picked page, or what the graph is
 *   [ Pause ]  [ Replay ]
 *
 * Reduce Motion: the graph is there, settled, and Replay plays it with pages fading in where they will stay.
 * The graph is a picture; Mepedia's index (the lists on its front) holds every page, so nothing is only here.
 *
 * Dev: `?grow=<n>` stands Mepedia on n made-up pages in clusters, born in order (../pages/dev-worlds `growNotes`); `?world=` one of the
 * dev worlds; `?fps=1` the frame times (../globe/bench).
 */

import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type Href, router } from "expo-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useReducedMotion, useScreenFocused, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PageTop, pageTopInset, popOr } from "@/nav/PageTop";
import { Button, Text } from "@/ui";
import { useFrameBench } from "../globe/bench";
import { useMepediaSource } from "../noted/use-noted";
import { useCountedPages } from "../pages/use-counted";
import { kindWordOf } from "../words";
import { FullGraph } from "./FullGraph";
import { GraphBoundary } from "./GraphBoundary";
import { GrowGraph } from "./GrowGraph";
import { DEFAULT_REPLAY_MS } from "./use-grow";

/** The stage on a phone is 16:10 at most as tall as this much of the screen; elsewhere it fills what is left. */
const MIN_STAGE = 220;

/**
 * The whole of Mepedia is the full-screen graph (./FullGraph, the button in the tab's graph); one page and what is near it is Watch it grow,
 * from that page's own link.
 */
export function GrowScreen({ pageId, view, bench = false }: { pageId?: string; view?: "pages" | "facts"; bench?: boolean }) {
  return pageId === undefined ? <FullGraph {...(view === undefined ? null : { view })} /> : <WatchScreen pageId={pageId} bench={bench} />;
}

function WatchScreen({ pageId, bench = false }: { pageId: string; bench?: boolean }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const focused = useScreenFocused();
  const mepedia = useMepediaSource();
  // the page the person came from stays; what is near it is the pages the tab counts, never one of hidden facts only
  const { pages, loading } = useCountedPages(mepedia, pageId);
  useFrameBench(bench, "grow");

  const page = useMemo(() => (pageId === undefined ? undefined : pages.find((p) => p.id === pageId)), [pages, pageId]);
  const scope = useMemo(() => (page === undefined ? undefined : { pageId: page.id, hops: 2 }), [page]);

  const [replayKey, setReplayKey] = useState(0);
  const [paused, setPaused] = useState(false);
  // Reduce Motion: the settled graph first; a replay only when it is asked for
  const [played, setPlayed] = useState(false);
  const mode = reduced && !played ? "live" : "playback";
  const [picked, setPicked] = useState<string | null>(null);
  const [stats, setStats] = useState({ nodes: 0, edges: 0 });
  const [stage, setStage] = useState({ w: 0, h: 0 });
  const done = useReplayDone(mode === "playback", replayKey, paused, DEFAULT_REPLAY_MS);

  const pickedPage = picked === null ? undefined : pages.find((p) => p.id === picked);
  const replay = () => {
    setPlayed(true);
    setPaused(false);
    setPicked(null);
    setReplayKey((k) => k + 1);
  };
  const title = t`Watch it grow`;
  const pageName = page?.name ?? "";
  const about = page === undefined ? t`Your pages, as they came` : t`${pageName} and the pages near it`;
  const nodeWords = plural(stats.nodes, { one: "# page", other: "# pages" });
  const edgeWords = plural(stats.edges, { one: "# connection", other: "# connections" });
  const counts = t`${nodeWords} · ${edgeWords}`;
  const label = t`${about}, drawn as a graph of ${counts}. The list of pages on Mepedia's front has every one.`;
  const nothing = !loading && stats.nodes <= 1;

  return (
    <View style={[styles.fill, { backgroundColor: colors.bg.canvas }]}>
      <ScrollView
        scrollEnabled={false}
        style={styles.fill}
        contentContainerStyle={[styles.content, { paddingTop: pageTopInset(insets), paddingBottom: insets.bottom + 12 }]}
      >
        <PageTop label={t`Back to Mepedia`} onBack={popOr("/mepedia")} title={title} style={styles.top} />
        <View style={styles.lede}>
          <Text variant="subheadline" color="secondary">
            {about}
          </Text>
          <Text variant="footnote" color="tertiary" style={styles.tabular} accessibilityLiveRegion="polite">
            {stats.nodes > 0 ? counts : " "}
          </Text>
        </View>
        <View style={styles.stage} onLayout={(e) => setStage({ w: Math.floor(e.nativeEvent.layout.width), h: Math.floor(e.nativeEvent.layout.height) })}>
          {nothing ? (
            <View style={styles.empty}>
              <Text variant="body" color="secondary" align="center">
                <Trans>Nothing to watch yet. Pages show up here as your Sylo learns about the people and places in your life.</Trans>
              </Text>
            </View>
          ) : null}
          {stage.w > 0 && stage.h >= MIN_STAGE / 2 && !loading ? (
            <View style={nothing ? styles.unseen : styles.fill}>
              <GraphBoundary width={stage.w} height={stage.h}>
                <GrowGraph
                  pages={pages}
                  mode={mode}
                  replayKey={replayKey}
                  durationMs={DEFAULT_REPLAY_MS}
                  scope={scope}
                  width={stage.w}
                  height={stage.h}
                  focused={focused}
                  reduced={reduced}
                  selected={picked}
                  onPress={setPicked}
                  onStats={setStats}
                  paused={paused}
                  bench={bench}
                  accessibilityLabel={label}
                />
              </GraphBoundary>
            </View>
          ) : null}
        </View>
        <View style={styles.foot}>
          <View style={styles.pick} accessibilityLiveRegion="polite">
            {pickedPage ? (
              <>
                <View style={styles.pickText}>
                  <Text variant="headline" numberOfLines={1}>
                    {pickedPage.short ?? pickedPage.name}
                  </Text>
                  <Text variant="footnote" color="secondary" numberOfLines={1}>
                    {kindWordOf(pickedPage)}
                  </Text>
                </View>
                <Button label={t`Open`} variant="secondary" size="card" block={false} onPress={() => router.push(`/mepedia/${pickedPage.id}` as Href)} />
              </>
            ) : (
              <Text variant="footnote" color="tertiary">
                <Trans>Tap a page to see what it is. Drag to move, pinch to zoom.</Trans>
              </Text>
            )}
          </View>
          {nothing ? null : (
            <View style={styles.controls}>
              {mode === "playback" && !done ? (
                <Button label={paused ? t`Resume` : t`Pause`} variant="ghost" block={false} onPress={() => setPaused((p) => !p)} />
              ) : null}
              <Button label={t`Replay`} variant={done || mode === "live" ? "secondary" : "ghost"} block={false} onPress={replay} />
            </View>
          )}
        </View>
      </ScrollView>
    </View>
  );
}

/** Whether the replay has played out: a timer that stands still while paused, and starts again with the replay. */
function useReplayDone(on: boolean, key: number, paused: boolean, ms: number): boolean {
  const [done, setDone] = useState(false);
  const left = useRef(ms);
  const since = useRef(0);
  useEffect(() => {
    // a replay begins: the whole length again
    left.current = ms;
    setDone(false);
  }, [key, on, ms]);
  useEffect(() => {
    if (!on || paused) return;
    since.current = Date.now();
    const t = setTimeout(() => setDone(true), Math.max(0, left.current));
    return () => {
      clearTimeout(t);
      left.current -= Date.now() - since.current;
    };
  }, [on, paused, key]);
  return done;
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { flexGrow: 1 },
  top: { paddingHorizontal: 16, paddingBottom: 4 },
  lede: { paddingHorizontal: 20, paddingTop: 4, paddingBottom: 8, gap: 2 },
  tabular: { fontVariant: ["tabular-nums"] },
  stage: { flex: 1, minHeight: MIN_STAGE, overflow: "hidden" },
  empty: { position: "absolute", top: 0, bottom: 0, left: 0, right: 0, alignItems: "center", justifyContent: "center", paddingHorizontal: 32 },
  unseen: { flex: 1, opacity: 0, pointerEvents: "none" },
  foot: { paddingHorizontal: 20, paddingTop: 8, gap: 8 },
  pick: { minHeight: 48, flexDirection: "row", alignItems: "center", justifyContent: "space-between", gap: 12 },
  pickText: { flexShrink: 1, gap: 1 },
  controls: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
});
