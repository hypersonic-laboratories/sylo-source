/**
 * Importing (/mepedia/importing): the one place an import is, whichever way it came (a quick paste, a file, a full history; from ChatGPT, Claude,
 * Gemini, Muse or any other app), going and after. An import opens straight into it when it starts, the bar over Mepedia opens it, and the source
 * an import made opens it again, so there is no page between. Back leaves it going.
 *
 *   [logo] Importing from ChatGPT                Stop        what is happening, and the one way to end it (what is kept stays kept)
 *          Reading 3 of 13 · 75 facts
 *   ━━━━━━━━━━░░░░░░░░░░░░░░░░░░░░░
 *   75 facts     12 pages     9 new          2 hidden because they are sensitive
 *   ( ▶ )  ▁▂▁▃▂▁▁▂▅▂▁▁▂▁▃▂▁▁▂▁                    the timeline of the import: drag it, or play it (the growth view's own)
 *   Watch it grow                                   the pages as they stood at the cursor, new ones growing in (the growth view's own)
 *   What it was about                               the facts by the kind of page they sit on (the growth view's own)
 *   [ Facts | Pages ]                               the newest first; a fact opens its sheet, a page opens
 *   The paste · The pasted words · Named most …     what the import keeps of itself, and Forget (../sources/ImportRecord)
 *
 * Wide web: the head and the timeline across the top, the graph on the left and the breakdown, the lists and the record on the right, as the growth
 * view lays out a day. After the reading it is the import's record: the same view, finished. A sensitive fact is a row that says so, never its words.
 * Every word and count of how the import stands is the server's (./status-view); the rows and the timeline are what this device holds (./live-view, ./import-track).
 */

import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ListedSource } from "@sylo/protocol/client/frames";
import { type Href, router, useFocusEffect } from "expo-router";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { ActivityIndicator, Platform, ScrollView, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, { LayoutAnimationConfig } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useReducedMotion, useTheme } from "@/design";
import type { LocalImport } from "@/features/chat/paste/import-desk";
import { importDesk } from "@/features/chat/paste/paste-link";
import { useListMotion } from "@/features/things/motion";
import { stopRun, useRuns } from "@/features/things/run-link";
import { useNow } from "@/features/things/useNow";
import { i18n } from "@/i18n";
import { count } from "@/i18n/format";
import { useLanguageUpdates } from "@/i18n/Provider";
import { usePageColumn } from "@/nav/frame";
import { PageTop, pageTopInset } from "@/nav/PageTop";
import { ScrollEdge } from "@/nav/TabTitle";
import { useScrollEdge } from "@/nav/useScrollEdge";
import { useAgentName } from "@/state/onboarding";
import { Button, PressableScale, Segmented, Text } from "@/ui";
import { AssistantLogo } from "../AssistantLogo";
import { Breakdown } from "../growth/Breakdown";
import { GrowthGraph } from "../growth/GrowthGraph";
import { Section } from "../growth/GrowthView";
import { Timeline } from "../growth/Timeline";
import { heldLines } from "../noted/made-by";
import { type FactFocus, PageNotes } from "../noted/PageNotes";
import type { NotedLine } from "../noted/source";
import { useMepediaSource, useNotedState } from "../noted/use-noted";
import { PageRow } from "../PageRow";
import type { PageEntry } from "../pages/source";
import { useCountedPages } from "../pages/use-counted";
import { ForgotPage, ImportRecord, useForgetting } from "../sources/ImportRecord";
import type { SourcesSource } from "../sources/source";
import { useSourcesState, useWatchSources } from "../sources/use-sources";
import { factsOfSource } from "../sources/view";
import { useWideWeb } from "../useWide";
import { FactKinds } from "./FactKinds";
import { type Forgotten, holdForgotten } from "./forgot-hold";
import { headView } from "./head-view";
import { ImportProgress, SourceLogo } from "./ImportProgress";
import { emptyWords, type FactKind, kindsOf, more, narrow } from "./import-facts";
import { barsOf, clockWords, fractionOf, marksOf, replayOf, trackOf } from "./import-track";
import { type ImportLive, type LiveFact, type LivePage, ROWS } from "./live-view";
import { nothingWords, worthAsking } from "./nothing-words";
import { type ProgressButton, progressView, refusedOf } from "./progress-view";
import { runOf } from "./run-progress";
import { holdFacts, newFacts, type StatusView, settledTotals } from "./status-view";
import { dismissImport, useImportLive } from "./use-import-live";
import { BARS, useImportScrub } from "./use-import-scrub";

type List = "facts" | "pages";
const listChoices = () =>
  [
    { id: "facts", label: t`Facts` },
    { id: "pages", label: t`Pages` },
  ] as const;

/** The share of the timeline a screen reader's step moves. */
const STEP = 0.1;

/** What the screen is drawn from: the real import, or (the sample-data build only) one made up, labelled by whoever passes it. */
export type LiveSeed = {
  live: ImportLive | undefined;
  pages: readonly PageEntry[];
  refused?: LocalImport;
  /** Sample-data build only: stand-in sources, so the import's record (and Forget) is the real one on made-up data. */
  sources?: SourcesSource;
  /** And the facts the record is drawn from (what it named most), where the build has none of its own. */
  lines?: readonly NotedLine[];
};

/** How long a screen that is on its way out stays blank before it says where it is again, if it did not go (so it can never be a dead end). */
const LEAVING_MS = 1500;

/** `source`: that import's own record (the address a source opens); none: the import going now. */
export function ImportLiveScreen({ seed, source }: { seed?: LiveSeed; source?: string }) {
  const real = useImportLive(source);
  const mep = useMepediaSource();
  const all = useCountedPages(mep).pages;
  const desk = useSyncExternalStore(importDesk.subscribe, importDesk.getState, importDesk.getState);
  // Done (or Start over) was pressed: the view is let go of and the screen is on its way out, so it says nothing in between
  const [leaving, setLeaving] = useState(false);
  const live = seed === undefined ? real : seed.live;
  const pages = seed === undefined ? all : seed.pages;
  const sources = seed?.sources ?? mep.sources;
  // a paste your Sylo turned away after Import was left (offline, refused, a part refused): the reason and the ways on are here, where the person is
  const refused = seed === undefined ? (source === undefined ? refusedOf(desk.imports, live) : undefined) : seed.refused;

  // Forgetting this import, said once and kept here. The record that asks for it settles the store's word whenever it mounts or leaves, so the word
  // alone would not outlast the page that replaces the view with it; and an import the list does not hold (never extracted) is no longer here to ask.
  const forgetting = useSourcesState(sources).forgetting;
  const [stale] = useState(forgetting);
  const lastSource = useRef<string | undefined>(undefined);
  const [forgotten, setForgotten] = useState<Forgotten | undefined>(undefined);
  const target = live?.source ?? source ?? lastSource.current;
  const held = holdForgotten(forgotten, forgetting, target, stale);
  if (held !== forgotten) setForgotten(held);
  useEffect(() => {
    if (live?.source !== undefined) lastSource.current = live.source;
  });
  const has = live !== undefined;
  useEffect(() => {
    if (has) setLeaving(false);
  }, [has]);
  useEffect(() => {
    if (!leaving) return;
    const timer = setTimeout(() => setLeaving(false), LEAVING_MS);
    return () => clearTimeout(timer);
  }, [leaving]);

  if (held !== undefined) return <GoneView removed={held.removed} said={held.said} source={held.source} />;
  if (refused !== undefined) return <Refused entry={refused} onLeave={() => setLeaving(true)} />;
  // nothing to say in between: the screen is on its way out, or the import it was of has left the list a moment before the forgetting that took it says it is done
  const forgetsIt = forgetting?.kind === "working" && forgetting.source === target;
  if (live === undefined && (leaving || forgetsIt)) return <View style={styles.fill} />;
  return (
    <View style={styles.fill}>
      {live === undefined ? (
        <Nothing source={source} sources={sources} />
      ) : (
        <Body
          live={live}
          pages={pages}
          sources={seed === undefined || seed.sources !== undefined ? sources : undefined}
          lines={seed?.lines}
          onDone={() => setLeaving(true)}
        />
      )}
    </View>
  );
}

/** "75 facts forgotten. This import is gone.": the view says it in place of itself, once your Sylo has. */
function GoneView({ removed, said, source }: { removed: number; said: string | undefined; source: string }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const edge = useScrollEdge();
  const pageColumn = usePageColumn();
  return (
    <View style={[styles.fill, { backgroundColor: colors.bg.grouped }]}>
      <ScrollView
        onScroll={edge.onScroll}
        scrollEventThrottle={16}
        onContentSizeChange={edge.onContentSizeChange}
        onLayout={edge.onLayout}
        style={styles.fill}
        contentContainerStyle={[styles.content, { paddingTop: pageTopInset(insets) }, { paddingBottom: insets.bottom + 24 }]}
      >
        <PageTop label={t`Back to Mepedia`} onBack={leave} title={importTitle()} style={styles.top} />
        <View style={[styles.column, pageColumn]}>
          <ForgotPage
            removed={removed}
            said={said}
            onDone={() => {
              dismissImport(source);
              leave();
            }}
          />
        </View>
      </ScrollView>
      <ScrollEdge progress={edge.progress} color={colors.bg.grouped} />
    </View>
  );
}

/** A paste turned away: why, in plain words, and Try again or Start over (the Import screen's own words and buttons, ./progress-view). */
function Refused({ entry, onLeave }: { entry: LocalImport; onLeave: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const edge = useScrollEdge();
  const pageColumn = usePageColumn();
  const view = progressView(entry);
  if (view === undefined) return null;
  const onPress = (id: ProgressButton["id"]) => {
    if (id === "again") importDesk.again(entry.importId);
    else {
      onLeave();
      importDesk.dismiss(entry.importId);
      router.replace(IMPORT_PATH as Href);
    }
  };
  return (
    <View style={[styles.fill, { backgroundColor: colors.bg.grouped }]}>
      <ScrollView
        onScroll={edge.onScroll}
        scrollEventThrottle={16}
        onContentSizeChange={edge.onContentSizeChange}
        onLayout={edge.onLayout}
        style={styles.fill}
        contentContainerStyle={[styles.content, { paddingTop: pageTopInset(insets) }, { paddingBottom: insets.bottom + 24 }]}
      >
        <PageTop label={t`Back to Import`} onBack={() => router.replace(IMPORT_PATH as Href)} title={importTitle()} style={styles.top} />
        <View style={[styles.column, pageColumn]}>
          <ImportProgress view={view} logo={<SourceLogo origin={entry.from} />} onPress={onPress} />
        </View>
      </ScrollView>
      <ScrollEdge progress={edge.progress} color={colors.bg.grouped} />
    </View>
  );
}

function Nothing({ source, sources }: { source: string | undefined; sources: SourcesSource | undefined }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const name = useAgentName();
  useWatchSources(sources);
  const state = useSourcesState(sources);
  // a source asked for by name is read before it is called gone
  const standing = source === undefined ? undefined : state.standing.get(source);
  // an import the list holds, or one being read whole: its reading is on its way. A source that is not an import, or is gone, is not here.
  const known =
    state.sources.some((each) => each.source === source && each.kind === "import") ||
    standing?.kind === "reading" ||
    (standing?.kind === "read" && standing.source.kind === "import");
  const waiting = source !== undefined && (known || state.status === "loading" || state.status === "idle");
  // a read that came back busy or locked is not "gone": it says so (as the source's own screen does) and is asked once more when the screen is come back to
  const again = useRef<() => void>(() => undefined);
  again.current = () => {
    if (source !== undefined && sources !== undefined && worthAsking(standing)) sources.read(source);
  };
  useFocusEffect(useCallback(() => again.current(), []));
  const words = nothingWords({ source, waiting, standing, name });
  return (
    <View style={[styles.fill, styles.center, { backgroundColor: colors.bg.grouped }]}>
      <Text variant="body" color="secondary" align="center" style={styles.pad} accessibilityLiveRegion="polite">
        {words}
      </Text>
      <Button label={t`Back to Mepedia`} variant="secondary" block={false} onPress={leave} />
    </View>
  );
}

const inProgressTitle = () => t`Import in progress`;
const importTitle = () => t`Import`;
const IMPORT_PATH = "/mepedia/import";

const leave = () => (router.canGoBack() ? router.back() : router.replace("/mepedia" as Href));

/** `sources`: the sources the import's record is drawn from; none where the build has none (a made-up import has no record). */
function Body({
  live,
  pages,
  sources,
  lines,
  onDone,
}: {
  live: ImportLive;
  pages: readonly PageEntry[];
  sources: SourcesSource | undefined;
  lines: readonly NotedLine[] | undefined;
  onDone: () => void;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const edge = useScrollEdge();
  const pageColumn = usePageColumn();
  const reduced = useReducedMotion();
  const wide = useWideWeb();
  const windowH = useWindowDimensions().height;
  const [list, setList] = useState<List>("facts");
  // the facts and pages are drawn a page at a time, the facts narrowed to one kind of page
  const [only, setOnly] = useState<FactKind | null>(null);
  const [shownFacts, setShownFacts] = useState(ROWS);
  const [shownPages, setShownPages] = useState(ROWS);
  const [shownKnown, setShownKnown] = useState(ROWS);
  const [asked, setAsked] = useState<FactFocus | undefined>(undefined);
  const mep = useMepediaSource();
  const notes = mep.noted;
  const name = useAgentName();
  const now = useNow();
  const byId = useMemo(() => new Map(pages.map((page) => [page.id, page])), [pages]);
  const ended = !live.going && live.phase !== "sending" && live.phase !== "writing";
  // "in progress" only while it is: once it is done (or stopped, or cut) the screen says what it is, not that it goes on
  const title = ended ? importTitle() : inProgressTitle();
  // the memos below hold words, so a change of language makes them again
  const locale = i18n.locale;

  // the import's own timeline, and where its cursor stands
  const track = useMemo(
    () => trackOf(live, pages, now),
    // the facts and pages are new arrays on each render: what makes a new timeline is how many there are, the pages themselves, and the reading's span
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [live.moments.length, live.born.size, pages, live.status.span?.began, live.status.span?.ended, live.going],
  );
  const scrub = useImportScrub(track, reduced);
  const stats = useMemo(
    () => replayOf(track, scrub.cursor, scrub.atEnd, live.going, settledTotals(live.status)),
    [track, scrub.cursor, scrub.atEnd, live.going, live.status, locale],
  );
  const bars = useMemo(() => barsOf(track, BARS), [track]);
  const marks = useMemo(() => marksOf(track, live.going), [track, live.going, locale]);
  const cursorAt = clockWords(scrub.cursor - track.begin);
  const trackLength = clockWords(track.end - track.begin);
  const total = track.before.length + track.made.length;
  const step = useCallback((k: number) => scrub.scrub(Math.max(0, Math.min(1, fractionOf(track, scrub.cursor) + k * STEP))), [scrub, track]);
  const open = useCallback((id: string) => router.push(`/mepedia/${id}` as Href), []);
  // a history brought in whole before read nothing again: no facts, no pages, no graph, and nothing to list
  const repeat = live.repeat === true;
  // forgetting and forgotten say their title and line and nothing else: no counts, no timeline, no lists, no tab words
  const hushed = live.status.quiet;
  const hasFacts = live.moments.length > 0 && !repeat && !hushed;
  // the import's own new pages are never dropped by the graph's cap, so a big Mepedia's graph still grows as they are born
  const keep = useMemo(() => new Set(track.made.map((page) => page.id)), [track]);
  const kindChips = useMemo(() => kindsOf(live.factRows), [live.factRows, locale]);
  const narrowed = useMemo(() => narrow(live.factRows, only), [live.factRows, only]);
  const wideGraph = wide ? Math.max(420, Math.min(640, windowH - 300)) : undefined;

  // "Carry on" of a history that stopped for want of its allowance: asked of your Sylo, and told once it has answered
  const resuming = useSourcesState(sources).resuming;
  const carryStanding = resuming?.source === live.source ? resuming : undefined;
  useEffect(() => {
    if (carryStanding?.kind === "done") sources?.settleResume();
  }, [carryStanding?.kind, sources]);
  const carry =
    live.carryOn === true && live.source !== undefined && sources !== undefined
      ? { working: carryStanding?.kind === "working", failed: carryStanding?.kind === "failed", onPress: () => sources.resume(live.source ?? "") }
      : undefined;
  const head = <Head live={live} ended={ended} onDone={onDone} carry={carry} />;
  const timeline = hasFacts ? (
    <Timeline
      bars={bars}
      at={fractionOf(track, scrub.cursor)}
      band={[0, 1]}
      marks={marks}
      playing={scrub.playing}
      glide={scrub.glide}
      onPlay={scrub.play}
      onScrub={scrub.scrub}
      onStep={step}
      valueText={t`${cursorAt} of ${trackLength}`}
    />
  ) : null;
  const grow = hasFacts ? (
    <Section title={t`Watch it grow`}>
      <GrowthGraph
        pages={stats.shown}
        total={total}
        caption={stats.caption}
        onOpen={open}
        keep={keep}
        {...(wideGraph === undefined ? {} : { height: wideGraph })}
      />
    </Section>
  ) : null;
  const kinds =
    !hushed && stats.kinds.length > 0 && (holdFacts(live.status) ?? 0) > 0 ? (
      <Section title={t`What it was about`} right={newFacts(stats.facts)}>
        <Breakdown kinds={stats.kinds} />
      </Section>
    ) : null;
  const lists =
    repeat || hushed ? null : (
      <View style={styles.lists}>
        <Segmented label={t`Show`} options={listChoices()} value={list} onChange={setList} />
        {list === "facts" ? (
          <>
            {kindChips.length > 1 ? <FactKinds kinds={kindChips} value={only} onChange={(next) => (setOnly(next), setShownFacts(ROWS))} /> : null}
            <FactList rows={narrowed.slice(0, shownFacts)} ended={ended} status={live.status} onOpen={(id) => setAsked({ ids: [id] })} />
            <ShowMore left={more(shownFacts, narrowed.length)} total={narrowed.length - shownFacts} onPress={() => setShownFacts((n) => n + ROWS)} />
            {live.knownRows.length > 0 ? (
              <View style={styles.already}>
                <Text variant="footnote" color="secondary" accessibilityRole="header" style={styles.alreadyTitle}>
                  <Trans>Already there</Trans>
                </Text>
                <FactList rows={live.knownRows.slice(0, shownKnown)} ended={ended} onOpen={(id) => setAsked({ ids: [id] })} />
                <ShowMore
                  left={more(shownKnown, live.knownRows.length)}
                  total={live.knownRows.length - shownKnown}
                  onPress={() => setShownKnown((n) => n + ROWS)}
                />
              </View>
            ) : null}
          </>
        ) : (
          <>
            <PageList rows={live.pageRows.slice(0, shownPages)} byId={byId} ended={ended} status={live.status} />
            <ShowMore left={more(shownPages, live.pageRows.length)} total={live.pageRows.length - shownPages} onPress={() => setShownPages((n) => n + ROWS)} />
          </>
        )}
      </View>
    );
  // always in the same place in the tree: forgetting is said by the screen above, which takes the whole view
  const record = sources !== undefined && live.source !== undefined ? <Record id={live.source} sources={sources} lines={lines} /> : null;
  return (
    <View style={[styles.fill, { backgroundColor: colors.bg.grouped }]}>
      <ScrollView
        onScroll={edge.onScroll}
        scrollEventThrottle={16}
        onContentSizeChange={edge.onContentSizeChange}
        onLayout={edge.onLayout}
        style={styles.fill}
        // the safe area here is the nav stack the screen sits under (the bar, and the pill over it): the last row ends above it
        contentContainerStyle={[styles.content, { paddingTop: pageTopInset(insets) }, { paddingBottom: insets.bottom + 24 }]}
      >
        <PageTop label={t`Back to Mepedia`} onBack={leave} title={title} style={styles.top} />
        {wide && repeat ? (
          // nothing was read again: no graph, no lists, so the record is the page and sits under the head, not in the right half of an empty two-column row
          <View style={styles.wideColumn}>
            <View style={styles.intro}>{head}</View>
            <View style={styles.wideRecord}>{record}</View>
          </View>
        ) : wide ? (
          <View style={styles.wideColumn}>
            <View style={styles.intro}>
              {head}
              {timeline}
            </View>
            <View style={styles.wideRow}>
              <View style={styles.wideGraph}>{grow}</View>
              <View style={styles.wideSide}>
                {kinds}
                {lists}
                {record}
              </View>
            </View>
          </View>
        ) : (
          <View style={[styles.column, pageColumn]}>
            {head}
            {timeline}
            {grow}
            {kinds}
            {lists}
            {record}
          </View>
        )}
      </ScrollView>
      <ScrollEdge progress={edge.progress} color={colors.bg.grouped} />
      {asked !== undefined ? <PageNotes source={notes} ids={asked.ids} name={name} now={now} listed={[]} focus={asked} /> : null}
    </View>
  );
}

/** What the import keeps of itself (the paste, its words, what it named most, forgetting it): present once your Sylo lists the source. */
function Record({ id, sources, lines }: { id: string; sources: SourcesSource; lines: readonly NotedLine[] | undefined }) {
  const mep = useMepediaSource();
  const noted = useNotedState(mep.noted);
  const held = heldLines(noted);
  // what Forget promises is worked out from the facts held, so the list is read to its end first (never for a made-up import's own facts)
  const readNoted = useCallback(() => mep.noted.does?.readAll(), [mep.noted]);
  const readAll = lines === undefined && noted.more && noted.status === "ready" && noted.readingAll !== true ? readNoted : undefined;
  return <RecordOf id={id} sources={sources} lines={lines ?? held} readAll={readAll} />;
}

function RecordOf({
  id,
  sources,
  lines,
  readAll,
}: {
  id: string;
  sources: SourcesSource;
  lines: React.ComponentProps<typeof ImportRecord>["lines"];
  readAll: (() => void) | undefined;
}) {
  useWatchSources(sources);
  const { forgot, deleting, state } = useForgetting(sources, id);
  const standing = state.standing.get(id);
  const listed: ListedSource | undefined = state.sources.find((each) => each.source === id) ?? (standing?.kind === "read" ? standing.source : undefined);
  // a source the first page of the list doesn't hold is read whole
  const wantsRead = listed === undefined && standing === undefined && forgot?.kind !== "done" && state.status !== "idle" && state.status !== "unavailable";
  useEffect(() => {
    if (wantsRead) sources.read(id);
  }, [wantsRead, sources, id]);
  const needsAll = readAll !== undefined && listed !== undefined && factsOfSource(lines ?? [], id).length < listed.facts;
  useEffect(() => {
    if (needsAll) readAll?.();
  }, [needsAll, readAll]);
  // forgetting done is said by the screen above (it outlasts this record, which is let go of when it is)
  if (forgot?.kind === "done") return null;
  if (listed === undefined) return null;
  return <ImportRecord source={listed} lines={lines} sources={sources} forgot={forgot} deleting={deleting} imports={state.imports} />;
}

/** What "Carry on" is doing: asked and not yet answered, or turned away. */
type Carry = { working: boolean; failed: boolean; onPress: () => void };

function Head({ live, ended, onDone, carry }: { live: ImportLive; ended: boolean; onDone: () => void; carry: Carry | undefined }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const going = live.going || live.phase === "sending";
  // on a very narrow screen the words ("Writing pages · 39 of 168") need the room more than the small wheel does
  const roomy = useWindowDimensions().width >= 340;
  // the title, the line under it, the quiet line and the counts row: the server's, read where a test reads them (./head-view)
  const { title, second, cells } = headView(live);
  const monthsFrom = live.months?.from ?? "";
  const monthsTo = live.months?.to ?? "";
  // Stop is for the run now going for this import (a carried-on one has its own), found by the source it is for
  const run = useRuns((state) => (live.source === undefined ? undefined : runOf(state.book.going, live.source)));
  return (
    <View style={styles.head}>
      <View style={styles.headRow}>
        {live.from !== undefined && live.from !== "Another app" ? <AssistantLogo from={live.from} size={36} /> : null}
        <View style={styles.grow}>
          <Text variant="title.3" accessibilityRole="header" numberOfLines={3}>
            {title}
          </Text>
          {second === undefined ? null : (
            <Text variant="subheadline" color="secondary" style={styles.tabular} accessibilityLiveRegion="polite" numberOfLines={2}>
              {second}
            </Text>
          )}
          {live.quiet === undefined ? null : (
            <Text variant="footnote" color="tertiary" style={styles.tabular} numberOfLines={3}>
              {live.quiet}
            </Text>
          )}
        </View>
        {live.phase === "writing" && roomy ? <ActivityIndicator size="small" color={colors.text.secondary} accessibilityLabel={t`Still working`} /> : null}
        {live.going && run !== undefined ? (
          <Button
            label={t`Stop`}
            variant="secondary"
            size="card"
            block={false}
            onPress={() => stopRun(run.runId)}
            accessibilityHint={t`Stops reading. What was already kept stays kept`}
          />
        ) : ended ? (
          <Button
            label={t`Done`}
            variant="secondary"
            size="card"
            block={false}
            onPress={() => {
              // leaving first: the view is let go of after, and says nothing on its way out
              onDone();
              if (live.source !== undefined) dismissImport(live.source);
              leave();
            }}
          />
        ) : null}
      </View>
      {live.fraction !== undefined || going ? (
        <View
          style={[styles.track, { backgroundColor: colors.bg.sunken }]}
          accessibilityRole="progressbar"
          accessibilityValue={live.fraction === undefined ? undefined : { min: 0, max: 100, now: Math.round(live.fraction * 100) }}
        >
          <View style={[styles.fill2, { backgroundColor: colors.accent.solid, width: `${Math.round((live.fraction ?? 0) * 1000) / 10}%` }]} />
        </View>
      ) : null}
      {live.months !== undefined ? (
        <View style={styles.months} accessible accessibilityLabel={t`From ${monthsFrom} to ${monthsTo}`}>
          <Text variant="footnote" color="tertiary" style={styles.tabular}>
            {live.months.from}
          </Text>
          <Text variant="footnote" color="tertiary" style={styles.tabular}>
            {live.months.to}
          </Text>
        </View>
      ) : null}
      {cells.length === 0 ? null : (
        <View style={styles.counts}>
          {/* what it made and what it only said again are told apart, and never added; the pages it made and the pages it added to are told apart too. All the server's counts */}
          {cells.map((cell) => (
            <Count key={cell.key} n={cell.n} label={cell.label} words={cell.words} />
          ))}
        </View>
      )}
      {carry !== undefined ? (
        <View style={styles.carry}>
          <Text variant="footnote" color="secondary" accessibilityLiveRegion="polite">
            {carry.failed
              ? t`That didn’t go through. Try Carry on again.`
              : t`Carry on to read the rest of your history. It gets a fresh allowance and starts where it stopped.`}
          </Text>
          <Button label={carry.working ? t`Carrying on…` : t`Carry on`} disabled={carry.working} block={false} onPress={carry.onPress} />
        </View>
      ) : null}
      {live.hidden > 0 && !live.status.quiet ? (
        <Text variant="footnote" color="tertiary" style={styles.tabular}>
          {plural(live.hidden, { one: "# hidden because it is sensitive", other: "# hidden because they are sensitive" })}
        </Text>
      ) : null}
    </View>
  );
}

function Count({ n, label, words }: { n: number; label: string; words: string }) {
  return (
    <View style={styles.count} accessible accessibilityLabel={words}>
      <Text variant="title.2" style={styles.tabular}>
        {count(n)}
      </Text>
      <Text variant="footnote" color="secondary">
        {label}
      </Text>
    </View>
  );
}

function FactList({ rows, ended, status, onOpen }: { rows: readonly LiveFact[]; ended: boolean; status?: StatusView; onOpen: (id: string) => void }) {
  if (rows.length === 0) return <Empty words={emptyWords("facts", ended, status)} />;
  return (
    <Rows
      rows={rows.map((fact) => ({
        key: fact.id,
        node: (
          <PressableScale
            onPress={() => onOpen(fact.id)}
            pressScale="pressLarge"
            accessibilityRole="button"
            accessibilityLabel={fact.sensitive ? t`A private fact` : fact.text}
            accessibilityHint={t`Opens the fact`}
            style={styles.factRow}
          >
            <Text variant="body" numberOfLines={2} color={fact.sensitive ? "secondary" : "primary"}>
              {fact.sensitive ? t`A private fact` : fact.text}
            </Text>
            {fact.pages.length > 0 || fact.said !== undefined ? (
              <Text variant="footnote" color="secondary" numberOfLines={1}>
                {[...(fact.said === undefined ? [] : [fact.said]), ...fact.pages.slice(0, 3)].join(" · ")}
              </Text>
            ) : null}
          </PressableScale>
        ),
      }))}
    />
  );
}

function PageList({ rows, byId, ended, status }: { rows: readonly LivePage[]; byId: ReadonlyMap<string, PageEntry>; ended: boolean; status: StatusView }) {
  const shown = rows.flatMap((row) => {
    const page = byId.get(row.id);
    return page === undefined ? [] : [{ row, page }];
  });
  if (shown.length === 0) return <Empty words={emptyWords("pages", ended, status)} />;
  return (
    <Rows
      rows={shown.map(({ row, page }) => ({
        key: row.id,
        node: <PageRow page={page} detail={pageDetail(row)} onOpen={() => router.push(`/mepedia/${row.id}` as Href)} />,
      }))}
    />
  );
}

/** A page row's line: whether it is new, how many facts it has from the import, and whether it is written yet. */
function pageDetail(row: LivePage): string {
  const facts = plural(row.facts, { one: "# fact", other: "# facts" });
  if (row.fresh) return row.written ? t`New page · ${facts} · written` : t`New page · ${facts}`;
  return row.written ? t`Updated · ${facts} · written` : t`Updated · ${facts}`;
}

/** "Show 60 more" under a list that goes on; nothing when all of it is shown. */
function ShowMore({ left, total, onPress }: { left: number; total: number; onPress: () => void }) {
  useLanguageUpdates();
  if (left === 0) return null;
  const more = count(left);
  const unseen = count(total);
  return <Button label={t`Show ${more} more`} variant="secondary" block={false} onPress={onPress} accessibilityHint={t`${unseen} more not shown yet`} />;
}

function Empty({ words }: { words: string | undefined }) {
  if (words === undefined) return null;
  return (
    <Text variant="subheadline" color="secondary" style={styles.empty}>
      {words}
    </Text>
  );
}

/** Rows keyed by what they are, so one that arrives slides in at the top and the rest settle into the gap (the motion Things lists use). */
function Rows({ rows }: { rows: { key: string; node: React.ReactNode }[] }) {
  const motion = useListMotion();
  const enter = motion.enter;
  const leaveAnim = motion.exit;
  const settle = motion.settle;
  // The web's layout animations measure every animated row (getBoundingClientRect) each time the list changes: with sixty rows and a fact arriving every
  // few seconds that was nine tenths of the page's time (a real import froze the page for minutes). There the rows simply appear.
  if (Platform.OS === "web") {
    return (
      <View>
        {rows.map(({ key, node }) => (
          <View key={key}>{node}</View>
        ))}
      </View>
    );
  }
  return (
    <LayoutAnimationConfig skipEntering>
      <Animated.View layout={settle}>
        {rows.map(({ key, node }) => (
          <Animated.View key={key} entering={enter} exiting={leaveAnim} layout={settle}>
            {node}
          </Animated.View>
        ))}
      </Animated.View>
    </LayoutAnimationConfig>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { flexGrow: 1 },
  center: { alignItems: "center", justifyContent: "center", gap: 12 },
  pad: { paddingHorizontal: 32 },
  top: { paddingHorizontal: 16, paddingBottom: 4 },
  column: { gap: 24, paddingHorizontal: 16, paddingTop: 8, width: "100%", alignSelf: "center" },
  wideColumn: { gap: 24, paddingHorizontal: 24, paddingTop: 8, width: "100%", maxWidth: 1180, alignSelf: "center" },
  intro: { gap: 16 },
  wideRecord: { width: "100%", maxWidth: 560 },
  wideRow: { flexDirection: "row", alignItems: "flex-start", gap: 32 },
  wideGraph: { flex: 1.25 },
  wideSide: { flex: 1, gap: 24, minWidth: 320 },
  head: { gap: 12 },
  headRow: { flexDirection: "row", alignItems: "center", gap: 12 },
  grow: { flex: 1 },
  tabular: { fontVariant: ["tabular-nums"] },
  track: { height: 4, borderRadius: 2, overflow: "hidden" },
  fill2: { height: 4, borderRadius: 2 },
  months: { flexDirection: "row", justifyContent: "space-between", marginTop: -6 },
  carry: { gap: 8, alignItems: "flex-start" },
  counts: { flexDirection: "row", gap: 24, paddingTop: 2 },
  count: { gap: 0 },
  lists: { gap: 8 },
  factRow: { paddingVertical: 10, gap: 2 },
  empty: { paddingVertical: 16 },
  already: { gap: 4, paddingTop: 12 },
  alreadyTitle: { paddingHorizontal: 4 },
});
