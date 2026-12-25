/**
 * The guide: right after the egg, the Sylo that just hatched (the look the person chose, small, perched over the way on) walks them
 * through a short list of tasks, each opening the real screen and each skippable, in any order. Done for now goes on by the walk
 * (Chat today; Autonomy first, when it is live, since it stays last).
 *
 *   GETTING SET UP
 *   A couple of things.
 *   Both help me help you. Neither is needed.
 *
 *   1 of 2 done                                         ▰▰▰▰▰▰▱▱▱▱▱▱
 *   ┌ [✉] Connect your email                   [Connect] ┐   the shared connect sheet, on the live connect core (./guide-connect)
 *   │     Gmail. You choose what I may do with it.  Skip │
 *   ├ [⬒] Import your memory                    [Import] ┤   Mepedia's Import, inside onboarding (./guide-import)
 *   └     What ChatGPT or Claude knows about you    Skip ┘
 *         becomes your Mepedia.
 *
 *          ╭───────────────────────────────╮
 *    (◕‿◕) │ Let's get me set up. …        │                  the creature's one line, for what just happened (./tasks `reaction`)
 *          ╰───────────────────────────────╯
 *   [ Done for now ]                                         Continue once every task is done or skipped
 *
 * - What each row says comes from the device's record and the live sources (./tasks); the record moves as they report (./use-guide,
 *   ./record). A connection made, however it came about (the sheet, a sign-in page that went out to the browser and came back), and an
 *   import that brought notes in, mark their task done; a connection that ended without one is said, and the task stays open.
 * - The creature reacts once to each outcome, with a hop where it went well; under Reduce Motion it doesn't hop and its words cross-fade.
 * - Its words are said once on iOS, and on Android and the web are a live line that stays while the bubble swaps; the list is a list, each task one row with its state in words,
 *   its buttons at least 34 pt.
 * - No back: the egg it came from is never shown again.
 * - The globe being born (../born/GlobeBorn, ./born): after the import, while your Sylo files what came in, the creature says it's sorting
 *   it; where the filing names someone, once the pages show them and the guide is in front, the person's globe is born over it, then back
 *   here (or on by the walk, where every task is done or skipped). A filing that names no one, or fails, is one plain line, and the guide
 *   goes on. The way on pressed mid-filing waits a moment for it (never more than WAIT_FILING), so the moment isn't lost to a quick tap.
 * - The sticker book's introduction (the stickers design, "The introduction"): the first sticker connect or import earns plays its
 *   celebration over the guide ("Your first sticker!", and "Tap me anytime to see your book."), and Keep it flies it into the creature here,
 *   which is happy for a moment. After an import it waits for the globe being born (the hold below), and where the guide goes on from the
 *   moment, it goes on once that sticker is kept (never later than WAIT_STICKER). The name and recovery words earned before are kept with
 *   it, never a card of their own (features/stickers/celebrate/queue).
 * - Dev, in the sample-data build: ?state=start|back|busy|connected|failed|skipped|imported|done (&creature=…, &rm=1), ?autoplay=1 (on
 *   after a beat, carrying the whole flow's autoplay); ?state=born-few|born-one|born-many|born-nothing|born-failed: a new person's Sylo
 *   that files as each says, with the sample reply (forty-eight lines for many) brought in through the real import a beat after the
 *   guide opens, so the filing, the gate and the moment run as they do signed in (&at=<s> holds the moment there, &rm=1 the calm one).
 *   &intro=1, with any state: a pretend sticker book not yet introduced, holding the name and the recovery words, that earns Plugged in and
 *   Gmail as the email is connected and Moved in as an import comes in (./dev-intro), so the introduction plays as it does signed in.
 */

import { t } from "@lingui/core/macro";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { Platform, ScrollView, StyleSheet, View } from "react-native";
import Animated, { LayoutAnimationConfig, useSharedValue, withSequence, withSpring, withTiming } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MOCK } from "@/api/config";
import { announce, distance, duration, ease, layout, ms, radius, springs, useReducedMotion, useScreenFocused, useTheme } from "@/design";
import { markGlobeRevealed } from "@/features/mepedia/globe/revealed";
import type { BirthDevState } from "@/features/mepedia/noted/dev-notes";
import { readImport } from "@/features/mepedia/noted/import-lines";
import { setDevSource, useMepediaSource } from "@/features/mepedia/noted/use-noted";
import type { PageEntry, PagesSource } from "@/features/mepedia/pages/source";
import { usePages } from "@/features/mepedia/pages/use-pages";
import { GlobeBorn } from "@/features/onboarding/born/GlobeBorn";
import { useConnectors } from "@/features/onboarding/connect/connectors";
import { connectIntent } from "@/features/onboarding/connect/use-connectors";
import { Perch } from "@/features/onboarding/Perch";
import { STEP_TOP_HEIGHT } from "@/features/onboarding/StepTop";
import { swapEnter, swapExit } from "@/features/onboarding/swap";
import { useDevReduceMotion } from "@/features/onboarding/useDevReduceMotion";
import { useWideStep, WIDE } from "@/features/onboarding/wide";
import { cardDue, useCelebration } from "@/features/stickers/celebrate/store";
import { useStickerTarget } from "@/features/stickers/celebrate/use-sticker-target";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useHoldCelebrations } from "@/state/celebration-holds";
import { guideBorn, leftGuide, STEP_ROUTE, sentenceCase, useAgentName, useOnboarding } from "@/state/onboarding";
import { BrandHeading, Button, lastWordsTogether, PressableScale, StatusVeil, Text, useScrolled } from "@/ui";
import { HiddenScope } from "@/ui/hidden";
import { NEVER_INSET } from "@/ui/scroll-inset";
import { birthAhead, birthGate, birthPages, filingNow, sorting } from "./born";
import { useDevIntro } from "./dev-intro";
import { tellGuide, useGuideNews } from "./news";
import { skip } from "./record";
import {
  allSettled,
  cameIn,
  connectAsk,
  connectTask,
  GUIDE_START,
  type GuideNews,
  type GuideRecord,
  type GuideTask,
  importTask,
  nextOpen,
  opening,
  progressOf,
  progressWords,
  reaction,
  type TaskView,
} from "./tasks";
import { useGuideConnectors, useGuideImport } from "./use-guide";

// `__DEV__` first, so Metro drops the samples from what ships (samples-not-shipped.guard.test.ts)
const births = __DEV__ && MOCK ? (require("@/features/mepedia/noted/dev-notes") as typeof import("@/features/mepedia/noted/dev-notes")) : undefined;

const IOS = Platform.OS === "ios";
/** The perched creature's box (pt). */
const PERCH = 96;
/** Room above the creature for its hop (pt). */
const HOP = 12;
const HOP_ROOM = HOP + 4;
/** The least a press target is, here (the brief's 34 pt; the app's own hit size where it is larger). */
const TARGET = 34;
const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];
const GLYPH: Record<GuideTask, SymbolViewProps["name"]> = { connect: sym("envelope", "mail"), import: sym("tray.and.arrow.down", "move_to_inbox") };
/**
 * The way on pressed while your Sylo files what came in: how long it waits for the filing (ms), then for the pages to show who it named,
 * and how long a plain "no map yet" line stays before it goes on. Never longer: the guide never holds anyone.
 */
const WAIT_FILING = 6000;
const WAIT_PAGES = 2500;
const LINE_READ = 1600;
/** On after the globe was born, the most it waits for the sticker the import earned to be celebrated and kept (ms). */
const WAIT_STICKER = 8000;
/** How long the creature stays happy once a kept sticker has landed in it (ms). */
const GLAD_MS = 1600;

/** The sample-data build's dev states: the record, the sample store's seed, and the news the creature reacts to. */
const DEV: Record<string, { record: GuideRecord; seed: "none" | "gmail" | "failed" | "connecting"; news?: GuideNews }> = {
  start: { record: GUIDE_START, seed: "none" },
  back: { record: { connect: "skipped", import: null }, seed: "none" },
  busy: { record: GUIDE_START, seed: "connecting" },
  connected: { record: { connect: "connected", import: null }, seed: "gmail", news: { kind: "connected", address: "y···@arbourstudio.com" } },
  failed: { record: GUIDE_START, seed: "failed", news: { kind: "connect-ended", end: "failed" } },
  skipped: { record: { connect: "skipped", import: null }, seed: "none", news: { kind: "skipped", task: "connect" } },
  imported: { record: { connect: "skipped", import: { notes: 9, batches: ["dev"] } }, seed: "none", news: { kind: "imported", notes: 9 } },
  done: { record: { connect: "connected", import: { notes: 9, batches: ["dev"] } }, seed: "gmail", news: { kind: "imported", notes: 9 } },
};

export function Guide() {
  useLanguageUpdates();
  const theme = useTheme();
  const focused = useScreenFocused();
  const { colors: c } = theme;
  const insets = useSafeAreaInsets();
  const [scrolled, onScroll] = useScrolled();
  const params = useLocalSearchParams<{ state?: string; rm?: string; autoplay?: string; at?: string; intro?: string }>();
  const dev = __DEV__ && MOCK && params.state ? DEV[params.state] : undefined;
  const devBirth = births?.BIRTH_DEV_STATES.find((each): each is BirthDevState => `born-${each}` === params.state);
  const autoplay = __DEV__ && params.autoplay === "1";
  useDevReduceMotion(params.rm);
  const reduced = useReducedMotion();
  const wide = useWideStep();
  const name = sentenceCase(useAgentName());

  // dev: the record, the sample store and the news before the first paint (a layout effect, so no store write lands mid-render elsewhere)
  useLayoutEffect(() => {
    if (births && devBirth) {
      // a new person's Sylo that files as the state says; email skipped, nothing imported yet
      useOnboarding.getState().set({ guide: { connect: "skipped", import: null } });
      useConnectors.getState().seed("none");
      setDevSource(`born:${devBirth}`, births.standInBirth(devBirth));
      return;
    }
    if (!dev) return;
    useOnboarding.getState().set({ guide: dev.record });
    useConnectors.getState().seed(dev.seed);
    if (dev.news) tellGuide(dev.news);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // the record (null where the guide isn't due: a typed address after onboarding shows the start, and moves nothing)
  const record = useOnboarding((s) => s.guide) ?? GUIDE_START;
  const connectors = useGuideConnectors();
  const { brings, pages: pagesSource } = useMepediaSource();
  const importing = useGuideImport(brings);
  // dev: the state's lines brought in through the real import, a beat after the guide opens (the connection has opened by then)
  useEffect(() => {
    if (!births || !devBirth || brings === undefined) return;
    const timer = setTimeout(() => {
      const read = readImport(births.birthLines(devBirth));
      if (read.kind === "lines") brings.does.bringIn(read, "claude");
    }, 900);
    return () => clearTimeout(timer);
  }, [devBirth, brings]);
  useDevIntro(__DEV__ && MOCK && params.intro === "1", record);
  const rows: TaskView[] = [connectTask(record, connectors), importTask(record, { available: brings !== undefined, importing })];
  const progress = progressOf(record);
  const settled = allSettled(record);
  const forward = nextOpen(record);

  // your Sylo filing what came in: the creature says it's sorting it, and the way on waits a moment for it
  const filing = filingNow(record, importing?.kind === "done" ? importing.labels : undefined);
  const imported = cameIn(record);

  // what the creature says: the line it opened with, until something happens; while the filing goes, that it's sorting what came in
  const [opened] = useState(() => opening(dev ? dev.record : record));
  const heard = useGuideNews();
  const said = filing && imported ? sorting(imported.notes) : heard ? reaction(heard.news, record) : opened;
  const lineKey = filing ? "sorting" : (heard?.seq ?? "opening");

  // a hop when it went well (never under Reduce Motion); said once on iOS (the bubble is a live region elsewhere)
  const hop = useSharedValue(0);
  const tilt = useSharedValue(0);
  // each line said once: the reaction a filing's line stood over isn't said again when it comes back
  const saidKeys = useRef(new Set<string | number | undefined>([heard?.seq]));
  useEffect(() => {
    if (lineKey === "opening" || saidKeys.current.has(lineKey)) return;
    saidKeys.current.add(lineKey);
    announce(said.words, { shownIn: "live-region" });
    if (said.hop && !reduced) {
      hop.set(withSequence(withTiming(-HOP, { duration: ms(duration.fast), easing: ease.out }), withSpring(0, springs.plush)));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lineKey]);

  // ── the globe being born: once owed, the pages are watched until they show who the filing named; it plays with the guide in front
  const [moment, setMoment] = useState<{ pages: readonly PageEntry[]; count: number } | null>(null);
  // a sticker earned by the import waits for the globe: while the filing goes, while a globe owed waits for its pages, and while it's born
  useHoldCelebrations("globe-birth", moment !== null || birthAhead(record, importing?.kind === "done" ? importing.labels : undefined));
  const begin = (pages: readonly PageEntry[]) => {
    if (moment) return;
    // born for good from here: a quit mid-way comes back to the guide with the import done, and never plays it again
    guideBorn();
    markGlobeRevealed();
    setMoment({ pages, count: birthPages(pages, false).subjects });
  };

  // ── a kept sticker flies into the creature, which is happy for a moment (never while the globe is up over it)
  const perchRef = useRef<View>(null);
  const [glad, setGlad] = useState(false);
  const gladTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(gladTimer.current), []);
  const squash = useStickerTarget("guide", perchRef, focused && moment === null, () => {
    setGlad(true);
    clearTimeout(gladTimer.current);
    gladTimer.current = setTimeout(() => setGlad(false), ms(GLAD_MS));
  });

  // ── the tasks
  const leaving = useRef(false);
  // one press, one page: a second tap as the sheet or Import comes in would push it twice (on Connect, it landed on the new sheet's backdrop
  // and closed it again)
  const openedAt = useRef(Number.NEGATIVE_INFINITY);
  const mayOpen = () => {
    if (leaving.current || Date.now() - openedAt.current < 800) return false;
    openedAt.current = Date.now();
    return true;
  };
  const connect = () => {
    // the one mailbox this build offers; with more, the sheet asks which first (Try again goes back to the one picked): ./tasks `connectAsk`
    const ask = connectAsk(connectors);
    if (!ask || !mayOpen()) return;
    connectIntent.set(ask);
    router.push("/guide-connect" as Href);
  };
  const openImport = () => {
    if (mayOpen()) router.push("/guide-import" as Href);
  };
  // nothing behind the moment acts while it's up (hidden from touch and screen readers, the web's keyboard could still reach it)
  const press = (task: GuideTask) => {
    if (moment) return;
    if (task === "connect") connect();
    else openImport();
  };

  // ── on, by the walk (the globe being born, where owed, plays before it: ./born)
  const goOn = () => {
    if (leaving.current) return;
    leaving.current = true;
    setTimeout(() => (leaving.current = false), 800);
    const next = STEP_ROUTE[leftGuide()];
    const href = `${next}${autoplay ? "?autoplay=1" : ""}` as Href;
    // Chat, or Autonomy (the walk's last step, with no way back to a guide that has ended): in the guide's place
    if (next === STEP_ROUTE.done || next === STEP_ROUTE.autonomy) router.replace(href);
    else router.push(href);
  };
  // pressed while the filing goes: it waits for it (the moment, if it names someone), never longer than WAIT_FILING
  const [waiting, setWaiting] = useState(false);
  // on from the moment's end (below): the sticker it held goes first
  const [afterBirth, setAfterBirth] = useState(false);
  const done = () => {
    if (moment) return;
    if (filing || record.globe === "due") setWaiting(true);
    else goOn();
  };
  const goOnRef = useRef(goOn);
  goOnRef.current = goOn;
  useEffect(() => {
    if (!waiting || moment || afterBirth) return;
    const wait = filing ? WAIT_FILING : record.globe === "due" ? WAIT_PAGES : record.globe === "nothing" || record.globe === "failed" ? LINE_READ : 0;
    const timer = setTimeout(() => goOnRef.current(), wait);
    return () => clearTimeout(timer);
  }, [waiting, moment, afterBirth, filing, record.globe]);
  // the moment's Continue: back to the guide, or on by the walk where every task is answered (or the person had asked to go on)
  const bornDone = () => {
    const count = moment?.count ?? 0;
    setMoment(null);
    tellGuide({ kind: "born", count });
    if (waiting || allSettled(useOnboarding.getState().guide ?? record)) setAfterBirth(true);
  };
  // on after the moment: the sticker the import earned, held while the globe was born, plays here first (never longer than WAIT_STICKER)
  const stickerDue = useCelebration(cardDue);
  useEffect(() => {
    if (!afterBirth) return;
    const timer = setTimeout(() => goOnRef.current(), stickerDue ? WAIT_STICKER : 0);
    return () => clearTimeout(timer);
  }, [afterBirth, stickerDue]);
  const doneRef = useRef(done);
  doneRef.current = done;
  useEffect(() => {
    if (!autoplay) return;
    const t = setTimeout(() => doneRef.current(), 2400);
    return () => clearTimeout(t);
  }, [autoplay]);

  const travel = reduced ? 0 : distance.base;
  // the host, first on the page: the creature with its words beside it
  const host = (
    <>
      <View style={styles.perchRow}>
        {/* it peeks up from behind the ledge (the row's foot) as the guide opens, and has room above it to hop */}
        {/* decorative: its words carry the meaning (the web needs telling too: Perch hides itself from VoiceOver and TalkBack only) */}
        <View style={styles.ledge} aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Animated.View ref={perchRef} collapsable={false} style={[styles.perchSquash, squash]}>
            <Perch tilt={tilt} hop={hop} size={PERCH} mood={glad || said.mood === "pleased" ? "pleased" : "idle"} rise riseDelay={260} />
          </Animated.View>
        </View>
        <View style={styles.bubbleRoom}>
          <LayoutAnimationConfig skipEntering>
            <Animated.View
              key={lineKey}
              entering={swapEnter(travel)}
              exiting={swapExit(travel)}
              style={[styles.bubble, { backgroundColor: c.bg.surfaceRaised, boxShadow: theme.elevation.card }]}
            >
              <View style={[styles.tail, { backgroundColor: c.bg.surfaceRaised }]} />
              <Text variant="callout" accessibilityLabel={`${name} says: ${said.words}`} lineBreakStrategyIOS="push-out">
                {lastWordsTogether(said.words)}
              </Text>
            </Animated.View>
          </LayoutAnimationConfig>
          {/* its words for a screen reader wherever its focus is (Android, the web): one line that stays while the bubble above swaps, since
              a live region that is itself new isn't heard. iOS is told each line (announce) and never lands on this one */}
          <Text style={styles.offscreen} accessibilityLiveRegion="polite" aria-live="polite" accessibilityElementsHidden={IOS}>
            {`${name} says: ${said.words}`}
          </Text>
        </View>
      </View>
    </>
  );
  const footer = (
    <>
      <Button
        variant={settled ? "ink" : "secondary"}
        label={settled ? t`Continue` : t`Done for now`}
        loading={waiting}
        onPress={done}
        haptic={settled ? "commit" : null}
        accessibilityHint={settled ? t`Goes on` : t`Goes on. You can connect email in Settings and import in Mepedia anytime.`}
        testID="guide-done"
      />
    </>
  );

  const hidden = moment !== null;
  return (
    <View style={[styles.fill, { backgroundColor: c.bg.canvas }]}>
      {/* under the moment, the guide is out of a screen reader's reach as well as out of sight */}
      <View style={styles.fill} accessibilityElementsHidden={hidden} importantForAccessibility={hidden ? "no-hide-descendants" : "auto"} aria-hidden={hidden}>
        {/* and out of the web's Tab order: its controls take no stop, pointer or press while the moment is up (@/ui/hidden) */}
        <HiddenScope hidden={hidden}>
          <ScrollView
            onScroll={onScroll}
            scrollEventThrottle={16}
            style={styles.fill}
            contentInsetAdjustmentBehavior={NEVER_INSET}
            showsVerticalScrollIndicator={false}
            contentContainerStyle={[styles.scroll, wide && WIDE.top]}
          >
            <View style={wide ? styles.contentWide : [styles.content, { paddingTop: insets.top + STEP_TOP_HEIGHT, paddingBottom: 24 }]}>
              <View style={styles.column}>
                {host}
                <BrandHeading eyebrow={t`Getting set up`} title={t`A couple of things.`} lede={t`Both are optional.`} size="compact" />

                <Progress done={progress.done} skipped={progress.skipped} total={progress.total} words={progressWords(progress)} />

                <View style={[styles.card, { backgroundColor: c.bg.surface, boxShadow: theme.elevation.card }]} role="list" aria-label={t`Things to set up`}>
                  {rows.map((row, i) => (
                    <Fragment key={row.task}>
                      {i > 0 ? <View style={[styles.hairline, { backgroundColor: c.separator }]} /> : null}
                      <TaskRow
                        view={row}
                        forward={row.task === forward}
                        travel={travel}
                        onPress={() => press(row.task)}
                        onSkip={() => moment === null && skip(row.task)}
                      />
                    </Fragment>
                  ))}
                </View>
                {wide ? <View style={WIDE.under}>{footer}</View> : null}
              </View>
            </View>
          </ScrollView>
          <StatusVeil shown={scrolled} />
          {wide ? null : (
            <View style={[styles.footer, { paddingBottom: Math.max(insets.bottom, 16) }]}>
              <View style={styles.column}>{footer}</View>
            </View>
          )}
        </HiddenScope>
      </View>
      {record.globe === "due" && pagesSource && !moment ? <BirthWatch source={pagesSource} ready={focused} onPlay={begin} /> : null}
      {moment ? (
        <GlobeBorn
          pages={moment.pages}
          reduced={reduced}
          name={name}
          onDone={bornDone}
          {...(devBirth && params.at !== undefined ? { at: Number(params.at) || 0 } : {})}
        />
      ) : null}
    </View>
  );
}

/**
 * Watches the person's pages while the globe is owed (they read every note while watched: the filing's subjects reach them as they come),
 * and says when it can be born: someone to draw, every note read, and the guide in front (never under the import page).
 */
function BirthWatch({ source, ready, onPlay }: { source: PagesSource; ready: boolean; onPlay: (pages: readonly PageEntry[]) => void }) {
  const { pages, loading } = usePages(source);
  const record = useOnboarding((s) => s.guide);
  const play = ready && birthGate(record, birthPages(pages, loading)) === "play";
  const onPlayRef = useRef(onPlay);
  onPlayRef.current = onPlay;
  useEffect(() => {
    if (play) onPlayRef.current(pages);
  }, [play, pages]);
  return null;
}

/** How far along: one segment a task, filled when done, outlined when skipped. A progress bar to a screen reader. */
function Progress({ done, skipped, total, words }: { done: number; skipped: number; total: number; words: string }) {
  useLanguageUpdates();
  const { colors: c } = useTheme();
  return (
    <View
      style={styles.progress}
      accessible
      accessibilityRole="progressbar"
      accessibilityLabel={t`Set up`}
      accessibilityValue={{ min: 0, max: total, now: done, text: words }}
    >
      <Text variant="footnote" color="secondary" style={styles.tabular}>
        {words}
      </Text>
      <View style={styles.segments}>
        {Array.from({ length: total }, (_, i) => {
          const fill = i < done ? c.accent.solid : i < done + skipped ? "transparent" : c.bg.sunken;
          const edge = i >= done && i < done + skipped ? c.border.strong : "transparent";
          return <View key={i} style={[styles.segment, { backgroundColor: fill, borderColor: edge }]} />;
        })}
      </View>
    </View>
  );
}

/** One task: its glyph (a check once done), what it is and how it stands, its button and Skip. */
function TaskRow({ view, forward, travel, onPress, onSkip }: { view: TaskView; forward: boolean; travel: number; onPress: () => void; onSkip: () => void }) {
  const { colors: c } = useTheme();
  const isDone = view.state === "done";
  const toneColor = view.tone === "danger" ? c.status.dangerText : view.tone === "success" ? c.status.successText : c.text.secondary;
  const verb = view.action && (view.action.label === t`Connect` || view.action.label === t`Import`);
  return (
    <View role="listitem" style={styles.row}>
      <View style={[styles.glyph, { backgroundColor: isDone ? c.status.successSolid : c.bg.sunken }]}>
        <SymbolView
          name={isDone ? sym("checkmark", "check") : GLYPH[view.task]}
          size={isDone ? 15 : 18}
          weight={isDone ? "bold" : "regular"}
          tintColor={isDone ? "#FFFFFF" : view.state === "skipped" ? c.text.tertiary : c.text.secondary}
        />
      </View>
      <View style={styles.words} accessible accessibilityLabel={view.label}>
        <Text variant="body" style={view.state === "skipped" ? { color: c.text.secondary } : undefined}>
          {view.title}
        </Text>
        <LayoutAnimationConfig skipEntering>
          <Animated.View key={view.line} entering={swapEnter(travel)} exiting={swapExit(travel)}>
            <Text variant="footnote" lineBreakStrategyIOS="push-out" style={{ color: toneColor }}>
              {lastWordsTogether(view.line)}
            </Text>
          </Animated.View>
        </LayoutAnimationConfig>
      </View>
      {view.action || view.skip ? (
        <View style={styles.actions}>
          {view.action ? (
            <PressableScale
              onPress={view.action.disabled ? undefined : onPress}
              disabled={view.action.disabled}
              haptic={view.action.disabled ? undefined : "commit"}
              pressScale="pressSmall"
              accessibilityRole="button"
              accessibilityLabel={verb ? view.title : `${view.action.label}: ${view.title}`}
              accessibilityHint={view.action.hint}
              accessibilityState={{ disabled: view.action.disabled }}
              style={[
                styles.pill,
                {
                  backgroundColor: view.action.disabled ? c.bg.sunken : forward ? c.bg.inverse : c.bg.sunken,
                },
              ]}
            >
              <Text variant="subheadline.strong" style={{ color: view.action.disabled ? c.text.tertiary : forward ? c.text.inverse : c.text.primary }}>
                {view.action.label}
              </Text>
            </PressableScale>
          ) : null}
          {view.skip ? (
            <PressableScale
              onPress={onSkip}
              haptic="select"
              pressScale="pressSmall"
              accessibilityRole="button"
              accessibilityLabel={`${view.skip.label}: ${view.title}`}
              accessibilityHint={view.skip.hint}
              style={styles.skip}
            >
              <Text variant="subheadline" color="secondary">
                {view.skip.label}
              </Text>
            </PressableScale>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  scroll: { flexGrow: 1 },
  content: { flex: 1, paddingHorizontal: layout.gutter.compact },
  contentWide: { paddingHorizontal: layout.gutter.compact },
  column: { width: "100%", maxWidth: layout.onboardingColumn, alignSelf: "center" },
  tabular: { fontVariant: ["tabular-nums"] },
  progress: { marginTop: 28, gap: 8 },
  segments: { flexDirection: "row", gap: 6 },
  segment: { flex: 1, height: 6, borderRadius: 3, borderWidth: 1 },
  card: { marginTop: 16, borderRadius: radius.card, borderCurve: "continuous", overflow: "hidden" },
  hairline: { height: StyleSheet.hairlineWidth, marginStart: 16 + 36 + 12 },
  row: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingHorizontal: 16, paddingVertical: 14 },
  glyph: { width: 36, height: 36, borderRadius: 10, borderCurve: "continuous", alignItems: "center", justifyContent: "center" },
  words: { flex: 1, gap: 2, paddingTop: 1 },
  actions: { alignItems: "flex-end", gap: 2 },
  pill: { minHeight: TARGET, minWidth: 72, paddingHorizontal: 14, borderRadius: 999, alignItems: "center", justifyContent: "center" },
  skip: { minHeight: TARGET, minWidth: TARGET, paddingHorizontal: 8, alignItems: "center", justifyContent: "center" },
  // the creature perched over the way on, its words beside it
  perchRow: { flexDirection: "row", alignItems: "flex-end", gap: 10, marginBottom: 16 },
  // it squashes from its feet as a sticker lands in it
  perchSquash: { transformOrigin: "50% 100%" },
  ledge: { width: PERCH, height: PERCH + HOP_ROOM, justifyContent: "flex-end", overflow: "hidden" },
  bubbleRoom: { flex: 1, marginBottom: PERCH * 0.35 },
  bubble: {
    alignSelf: "flex-start",
    paddingHorizontal: 14,
    paddingVertical: 10,
    borderRadius: radius.bubble,
    borderCurve: "continuous",
    // it pops from its tail, by the creature
    transformOrigin: "0% 100%",
  },
  tail: { position: "absolute", left: -5, bottom: 12, width: 12, height: 12, borderRadius: 2, transform: [{ rotate: "45deg" }] },
  footer: { paddingHorizontal: layout.gutter.compact, paddingTop: 8 },
  // drawn nowhere, heard (the live line): Settings → Connectors keeps its own the same way
  offscreen: { position: "absolute", width: 1, height: 1, opacity: 0, overflow: "hidden" },
});
