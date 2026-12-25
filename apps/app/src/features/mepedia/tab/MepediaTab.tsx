/**
 * The Mepedia tab's host: the chrome the other tabs share (the title and its actions, the page's scroll edge and veil), the sources read into
 * the tab's data (./use-data), a press on a fact opening its sheet, a press on the graph's button opening the full-screen graph, and what is
 * said before there is anything to draw. The tab itself is ./TabView.
 */
import type { LegendListRef } from "@legendapp/list/react-native";
import { type Href, router } from "expo-router";
import { useCallback, useMemo, useRef, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useMarkReady } from "@/core/perf/use-ready";
import { useTheme } from "@/design";
import { NavVeil } from "@/nav/NavVeil";
import { TabHeader } from "@/nav/TabHeader";
import { TabTitle } from "@/nav/TabTitle";
import { useScrollEdge } from "@/nav/useScrollEdge";
import { useScrollTop } from "@/nav/useScrollTop";
import { useAgentName } from "@/state/onboarding";
import { toastOver } from "@/ui/Toast";

import { factPress } from "../front/new-view";
import { useVisit } from "../front/use-visit";
import { growHref } from "../graph/GrowLink";
import { useGraphView } from "../graph/use-graph-view";
import { isOwnPage } from "../growth/aggregate";
import { useMepediaHeader } from "../header";
import { ImportBirth } from "../ImportBirth";
import { ImportingBanner } from "../imports/ImportingBanner";
import { NotesOver } from "../noted/NotesOver";
import { type FactFocus, PageNotes } from "../noted/PageNotes";
import type { MepediaSource } from "../noted/source";
import { usePages } from "../pages/use-pages";
import { useAfterPaint } from "./after-paint";
import { emptyTabData } from "./data";
import { Hello, Loading } from "./Empty";
import type { TabFact } from "./pipeline";
import { TabView } from "./TabView";
import { MepediaToast } from "./Toast";
import { useTabData } from "./use-data";
import { useUnread } from "./use-unread";

// `__DEV__` first, so Metro drops the samples from what ships (samples-not-shipped.guard.test.ts)
const sample = __DEV__ ? (require("./use-sample") as typeof import("./use-sample")) : undefined;
const useDevTab: NonNullable<typeof sample>["useDevTab"] = sample?.useDevTab ?? (() => undefined);

/** pt between the last line and the glass (the bar's own inset is in the safe area). */
const CLEAR = 24;

export function MepediaTab({ source, params }: { source: MepediaSource; params: Readonly<Record<string, string | undefined>> }) {
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const header = useMepediaHeader();
  const name = useAgentName();
  const visit = useVisit();
  const real = useTabData(source);
  const made = useDevTab(params);
  const data = made?.data ?? real.data;
  const { loading, undoable } = usePages(source.pages);
  useMarkReady("tab.mepedia", !loading);

  const notes = source.pages.notes === undefined ? undefined : source.noted;
  const lines = real.lines;
  const held = useMemo(() => (lines === undefined ? undefined : new Set(lines.map((line) => line.id))), [lines]);
  // the fact a press asked for: its sheet opens over the tab, which stays where it is (a new object is a new ask, so the same fact opens again);
  // a source with no list of notes (the sample pages) opens the page at the line instead
  const [asked, setAsked] = useState<FactFocus | undefined>(undefined);
  const onOpenFact = useMemo(() => {
    if (made !== undefined) return undefined;
    return (fact: TabFact) => {
      // a source with a list of notes always opens the fact's sheet: before the list has loaded the fact's own line is the one to open
      const press = factPress(fact, notes === undefined ? undefined : (held ?? new Set([fact.lineId])));
      if (press?.kind === "sheet") setAsked({ ids: press.ids });
      else if (press?.kind === "page") router.push(press.href as Href);
    };
  }, [notes, held, made]);

  const listRef = useRef<LegendListRef>(null);
  const edge = useScrollEdge();
  // the list scrolls by offset, where the tab's top press asks for `scrollTo`
  const scrollRef = useMemo(
    () => ({ current: { scrollTo: ({ y, animated }: { y: number; animated: boolean }) => void listRef.current?.scrollToOffset({ offset: y, animated }) } }),
    [],
  );
  useScrollTop("mepedia", scrollRef);

  const title = (
    <>
      <TabTitle {...header} />
      <ImportingBanner />
    </>
  );
  // no fact and no page beside your own: nothing to draw yet
  const alone = data !== undefined && data.facts.length === 0 && data.pages.every(isOwnPage);
  const unreadWords = useUnread(source.noted, name);
  const unread = notes === undefined ? undefined : unreadWords;
  // the same functions every render, so the rows' shared context holds still (tab/TabView env)
  const onOpenPage = useCallback((id: string) => router.push(`/mepedia/${id}` as Href), []);
  // the full screen opens in the view the card is showing, whatever the account has synced by then
  const { view: graphView, ready: graphViewReady } = useGraphView();
  const onOpenGraph = useCallback(() => router.push(growHref(undefined, graphViewReady ? graphView : undefined) as Href), [graphView, graphViewReady]);

  // One list from the first frame to the last, so the page's top is the same list whether the data has come or not
  // and on the tab's first frame the skeleton alone: the graph, the period and the lists are built the frame after, so a first visit paints at once
  const painted = useAfterPaint();
  // the strip the graph folds to is the page's top once it is pinned: the fade would lie over its words
  const [folded, setFolded] = useState(false);
  const nothing = data === undefined || alone || !painted;
  const stub = useMemo(() => emptyTabData(Date.now()), []);
  const page = (
    <View style={styles.fill}>
      <TabView
        data={painted ? (data ?? stub) : stub}
        title={title}
        top={insets.top}
        bottom={insets.bottom + CLEAR}
        onOpenPage={onOpenPage}
        onOpenFact={onOpenFact}
        onOpenGraph={onOpenGraph}
        listRef={listRef}
        onEdgeScroll={edge.onScroll}
        edgeSize={{ onContentSizeChange: edge.onContentSizeChange, onLayout: edge.onLayout }}
        onEdgeStart={edge.rewind}
        onFold={setFolded}
        visit={visit}
        {...(nothing ? { bare: data === undefined || !painted ? <Loading /> : <Hello canImport={source.brings !== undefined} unread={unread} /> } : {})}
        {...(made === undefined ? {} : { dev: made.dev })}
      />
    </View>
  );
  const over = (
    <>
      <MepediaToast source={source.pages} message={undoable?.message ?? null} bottom={toastOver(insets.bottom)} />
      {notes !== undefined ? <NotesOver source={notes} bottom={insets.bottom + 12} toastBottom={toastOver(insets.bottom)} /> : null}
      {notes !== undefined && asked !== undefined ? (
        <PageNotes source={notes} ids={asked.ids} name={name} now={data?.now ?? Date.now()} listed={[]} focus={asked} />
      ) : null}
      <ImportBirth brings={source.brings} pages={source.pages} />
    </>
  );
  return (
    <View style={[styles.fill, { backgroundColor: colors.bg.canvas }]}>
      {page}
      <NavVeil bottom={insets.bottom} />
      {/* folded: the strip is the page's top and the fade would lie over its words; a phone's header row stays over the strip, the same row */}
      <TabHeader progress={edge.progress} fade={!folded} {...header} />
      {over}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
});
