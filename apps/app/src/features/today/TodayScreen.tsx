/**
 * Today: your day on one page. Does anything need you, what is Sylo doing, what's next, what
 * got done. The route file (app/(app)/today/index.tsx) only renders this.
 *
 * DESIGN INTENT
 *  1. One timeline, not four lists. Things already groups by what each thing needs from you; Today
 *     is the same world by the clock: what Sylo did since midnight, a blue Now line with what it's
 *     on, then your calendar and Sylo's next checks until the day ends (DayTimeline). The past
 *     shows as a short tail (two receipts, the rest one tap away), so the page leans forward.
 *     Today's On it / Watching / Done today / errands carousel are Things' groups, so here they are
 *     rows on the timeline, and the list of them is the Things tab (no second Watching list).
 *  2. The hero says the day in Sylo's words, from facts: the date, the greeting, the
 *     chip and pod line (who "I" is, and where it is), and one or two short sentences (hero.ts: what
 *     needs you, then what it's on, else what's next, else what it did, else a quiet day). Never
 *     "clear" of a calendar: not read yet shows a skeleton, couldn't be read says so and offers Try
 *     again, offline keeps what Sylo had and says when it was read.
 *  3. Needs you comes first and is the only object on the page (the same card as Things: Answer in
 *     Chat puts the words in the composer and never sends them). Its comet is the page's one
 *     moving light, so the hero chip holds its ring still.
 *  4. Coming up keeps tomorrow and the week in view (your calendar and what Sylo has dated).
 *  5. Quiet by default: the page sits on the plain canvas every tab shares (the founder: a wash on
 *     Today alone read as a seam under the title on the web; every page the same or none, so none);
 *     nothing animates when the tab appears (100+/day); the clock moves the Now line by the minute.
 *     Every row opens its thing in Things or its page in Mepedia. Pull to read again (the system
 *     control, the calm twin of the iOS pull to poke; web has no pull, Try again is there when a read fails).
 *  6. Real where you're signed in (live.ts): your Sylo's cards and runs, its turn, its routines, its
 *     receipts and stickers, and nothing else: no calendar is connected, so no events and no word of
 *     one (a quiet "Connect your calendar" row comes only once a calendar connector exists). The
 *     sample-data build keeps its sample day, and its footnote says so.
 *  7. A quiet day is a page of its own, never an empty timeline: the greeting, Sylo itself, the hero
 *     and one line.
 *
 * Dev (headless): ?at=9:41 | 2026-10-06T9:41 (pins the clock: time, or day and time) ·
 * ?state=default|quiet|unread|offline|loading (Things' calm set; a calendar that couldn't be read;
 * offline with what Sylo had; the first read still on its way) · ?earlier=1 (every receipt since
 * midnight) · ?y=<offset>|end · ?rm=1 · ?autoplay=errand (sends the flight errand: the accessory
 * goes Working → News) | settings | sylo | sylo-<section> (Your Sylo opens over Today, as a tap on
 * Sylo does) | pull | unlock | retry (Try again on the notice, with `state=unread|offline`) | earlier
 * (opens the earlier rows and closes them again) | read (with `state=loading`: the read lands and the
 * day crossfades in over its bones; `&delay=<ms>`, 2600 by default) · ?live=quiet|busy|done|offline|loading
 * (a signed-in day stood up from plain facts, dev-live.ts).
 */

import type { LegendListRef } from "@legendapp/list/react-native";
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { providersServing } from "@sylo/connectors/providers";
import { type Href, router, useLocalSearchParams } from "expo-router";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Platform, RefreshControl, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, { FadeIn, FadeInDown, FadeOut, LayoutAnimationConfig, ReduceMotion } from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useShallow } from "zustand/react/shallow";
import { duration, layout, radius, setA11yOverride, springs, typeScale, useReducedMotion, useTheme } from "@/design";
import { useDevScroll } from "@/dev/useDevScroll";
import { unbroken } from "@/features/chat/cards/parts";
import { useChat } from "@/features/chat/store";
import { openSettingsPage } from "@/features/settings/shell/open-page";
import { openYourSylo } from "@/features/sylo/open";
import { sectionAlias } from "@/features/sylo/section";
import { derive } from "@/features/things/derive";
import { openInChat } from "@/features/things/handoff";
import { useListMotion } from "@/features/things/motion";
import { InkPill, NeedsCard } from "@/features/things/NeedsCard";
import { useThings } from "@/features/things/store";
import { clockNow, setDevClock, stamp } from "@/features/things/time";
import { useNow } from "@/features/things/useNow";
import { PodPulse } from "@/fx";
import { useLanguageUpdates } from "@/i18n/Provider";
import { FLIGHT_PROMPT } from "@/mock/scenarios";
import { PAGE_SCROLL, PageFrame, usePageFrame } from "@/nav/frame";
import { NavVeil } from "@/nav/NavVeil";
import { prefetchYourSylo } from "@/nav/sheet-prefetch";
import { TabHeader } from "@/nav/TabHeader";
import { TabTitle } from "@/nav/TabTitle";
import { useScrollEdge, withEdgeSizes } from "@/nav/useScrollEdge";
import { useScrollTop } from "@/nav/useScrollTop";
import { SyloPresence, unlockPod, usePresence } from "@/presence";
import { RELEASE } from "@/release";
import { useAgentName } from "@/state/onboarding";
import { PressableScale, Text } from "@/ui";
import { PlaceList } from "@/ui/list-place/PlaceList";
import { Skeleton } from "@/ui/Skeleton";
import { useFontScale } from "../../ui/useFontScale";
import { ComingUp } from "./ComingUp";
import { MARK_GAP, MARK_W, useTimeColumn } from "./columns";
import { DayTimeline } from "./DayTimeline";
import { buildDay, comingUp, type Day } from "./day";
import { devLiveToday } from "./dev-live";
import { useDayEdits } from "./edits";
import { factsOfDay, heroLines } from "./hero";
import { type NeedEntry, useLiveToday } from "./live";
import { PullPokeView, usePullPoke } from "./PullPoke";
import { SealedCard } from "./SealedCard";
import { ComingUpBones, DayBones, SummaryBones } from "./TodayBones";
import { dateLine, greeting, podLine } from "./words";

/** Where today's calendar read stands (not read yet · read · couldn't be read). */
type Read = "loading" | "read" | "failed";

/** How long the sample connector takes to answer a read (a real one answers when it answers). */
const READ_MS = 1200;

/**
 * A calendar can be connected only once a connector serves one (the connectors table, @sylo/connectors): until then Today says nothing
 * of a calendar at all, not even an offer to connect one.
 */
const CALENDAR_CONNECTABLE = RELEASE.settings.connectors && providersServing("calendar").length > 0;

/** What the hand-off row tells a screen reader: the words go in the message box and nothing is sent. */
const puts = (draft: string) => t`Puts “${draft}” in the message box. Nothing is sent until you send it.`;

/** Nothing on the day at all: nothing done, nothing going, nothing ahead. */
function emptyDay(day: Day): boolean {
  return !day.earlier.length && !day.now.length && !day.later.length && !day.allDay.length;
}

export function TodayScreen() {
  useLanguageUpdates();
  const { colors } = useTheme();
  const insets = useSafeAreaInsets();
  const reduced = useReducedMotion();
  const motion = useListMotion();
  // what you cause moves as Things moves (things/motion.ts): a read that lands, a check you skip
  const reflow = motion.settle;
  const { height: windowH } = useWindowDimensions();
  const fontScale = useFontScale();
  // roomy: two even columns, the hero and what needs you beside the day itself. On the web
  // beside the sidebar they live inside the page frame every tab shares (nav/frame.ts), while each
  // keeps its measure; on a phone and Android, from 1200 as before
  const frame = usePageFrame({ split: true });
  const wide = frame.twoColumns;
  // the chip and the pod line meet at the middle of the line's FIRST row, so a line that wraps at
  // large text keeps the chip beside its start instead of floating beside its middle
  const podLineH = typeScale.subheadline.lineHeight * fontScale;
  const name = useAgentName();
  const params = useLocalSearchParams<{
    at?: string;
    state?: string;
    earlier?: string;
    y?: string;
    rm?: string;
    autoplay?: string;
    swipe?: string;
    accessory?: string;
    delay?: string;
    live?: string;
  }>();
  useState(() => setDevClock(params.at));
  // dev: a sealed launch is sealed before the first render, so the day never mounts only to be torn
  // down a frame later. Its swipe detector would unmount before RNGH 3.2 created its handlers; the
  // recycled detector keeps a live observation with a reset module id and asserts when they arrive
  // (`/today?accessory=sealed` aborted on every launch: the tabs apply that param in an effect)
  useState(() => {
    if (__DEV__ && (params.state === "sealed" || params.accessory === "sealed")) usePresence.getState().setSnapshot({ podState: "sealed", activity: null });
  });
  const now = useNow();
  const things = useThings((s) => s.things);
  // a signed-in build's day (live.ts), or in dev a signed-in day stood up from plain facts (`?live=`); null: the sample day
  const signedIn = useLiveToday(now);
  const devLive = useMemo(() => (__DEV__ ? devLiveToday(params.live, now) : null), [params.live, now]);
  const live = devLive ?? signedIn;
  // what you changed with a swipe (a check skipped or run now, a reminder done or moved)
  const edits = useDayEdits(useShallow((s) => ({ skipped: s.skipped, checked: s.checked, checking: s.checking, done: s.done, moved: s.moved })));
  const pod = usePresence((s) => s.snapshot.podState);
  const offline = usePresence((s) => s.snapshot.isOffline);
  // sealed (and on its way in or out): the day is the pod's to show, so only the sealed card shows. The sample's: a signed-in day
  // that can't be read says so in its notice (Things' words), and keeps what was last heard under it
  const closed = !live && (pod === "sealing" || pod === "sealed" || pod === "unsealing");

  // the day rises in behind the card only after an unlock seen here (never on the tab's mount)
  const [sawClosed, setSawClosed] = useState(closed);
  if (closed && !sawClosed) setSawClosed(true);
  // the calendar connector's read: a sample that reads fine, unless a dev state says otherwise
  const [read, setRead] = useState<Read>(() => (!__DEV__ ? "read" : params.state === "unread" ? "failed" : params.state === "loading" ? "loading" : "read"));
  // when it last read ("This is what I had at 9:12 AM" while offline)
  const [readAt, setReadAt] = useState(() => clockNow() - (__DEV__ && params.state === "offline" ? 29 * 60_000 : 0));
  // a read in flight, from Try again (the button) or a pull (the system control)
  const [trying, setTrying] = useState<"button" | "pull" | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const listRef = useRef<LegendListRef>(null);
  const edge = useScrollEdge();
  // the list scrolls by offset, where the tab's top press and the dev scroll ask for `scrollTo`
  const scrollRef = useMemo(
    () => ({ current: { scrollTo: ({ y, animated }: { y: number; animated: boolean }) => void listRef.current?.scrollToOffset({ offset: y, animated }) } }),
    [],
  );
  const devScroll = useDevScroll(params.y, scrollRef);
  useScrollTop("today", scrollRef);
  // the day rises in behind the card only as it is unlocked: a row mounted later (a scroll) must not rise too. The window opens on the unlock
  // itself, not on the seal that `sawClosed` sticks to: the day's rows do not exist while it is sealed, so a window opened then has gone by the unlock
  const [rising, setRising] = useState(false);
  useEffect(() => {
    if (closed || !sawClosed) {
      setRising(false);
      return;
    }
    setRising(true);
    const beat = setTimeout(() => setRising(false), 900);
    return () => clearTimeout(beat);
  }, [closed, sawClosed]);
  // read again (a sample read: it answers after a moment, as a connector would; back online too)
  const readAgain = (via: "button" | "pull") => {
    if (trying) return;
    setTrying(via);
    timer.current = setTimeout(() => {
      setTrying(null);
      setRead("read");
      setReadAt(clockNow());
      if (usePresence.getState().snapshot.isOffline) usePresence.getState().setSnapshot({ isOffline: false });
    }, READ_MS);
  };
  // iOS: pull-to-poke instead of the system spinner; Android keeps the system control
  // (a signed-in day is never read again by hand: it is your Sylo's as it happens)
  const poke = usePullPoke({ enabled: Platform.OS === "ios" && !closed && !live, onRelease: () => readAgain("pull"), edge: edge.progress });

  useEffect(() => {
    if (!__DEV__) return;
    if (params.rm === "1") setA11yOverride({ reduceMotion: true });
    if (params.state === "quiet") useThings.getState().load("done");
    else if (params.state || params.at) useThings.getState().load("default");
    if (params.state === "offline") usePresence.getState().setSnapshot({ isOffline: true });
    if (params.autoplay === "settings") {
      // the gear's push, scripted: Settings as a sheet over Today
      const t = setTimeout(() => router.push("/settings"), 1500);
      return () => clearTimeout(t);
    }
    if (params.autoplay?.startsWith("sylo")) {
      // a tap on Sylo, scripted: Your Sylo over Today (`sylo-routines` opens that section): the sheet,
      // or on the web beside the sidebar the right panel
      const section = sectionAlias(params.autoplay?.split("-")[1]);
      const t = setTimeout(() => openYourSylo({ section }), 1500);
      return () => clearTimeout(t);
    }
    if (params.autoplay === "pull") {
      let stop = () => {};
      const t = setTimeout(() => (stop = poke.devPlay()), 1500);
      return () => {
        clearTimeout(t);
        stop();
      };
    }
    if (params.autoplay === "unlock") {
      // the quick unseal, as a tap on Unlock starts it
      const t = setTimeout(() => void unlockPod(), 1800);
      return () => clearTimeout(t);
    }
    if (params.autoplay === "read") {
      // the first read lands (with `state=loading`): the bones give way to the day, in place
      // (`&delay=<ms>`: later, e.g. past a dev build's launch splash on a simulator)
      const t = setTimeout(() => setRead("read"), Number(params.delay) || 2600);
      return () => clearTimeout(t);
    }
    if (params.autoplay === "retry") {
      // Try again on the read notice, as a tap makes it (with `state=unread|offline`): the notice leaves as the read lands
      const t = setTimeout(() => readAgain("button"), 2500);
      return () => clearTimeout(t);
    }
    if (params.autoplay !== "errand") return;
    const t = setTimeout(() => {
      useChat.getState().reset();
      useChat.getState().send(FLIGHT_PROMPT);
    }, 1500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => () => clearTimeout(timer.current), []);

  const calendarRead = read === "read";
  const sampleDay = useMemo(() => buildDay(things, now, calendarRead, edits), [things, now, calendarRead, edits]);
  const sampleAhead = useMemo(() => comingUp(now, 6, calendarRead), [now, calendarRead]);
  const sampleNeeds = useMemo(
    (): NeedEntry[] =>
      things
        .filter((each) => each.state === "needs")
        .sort((a, b) => b.lineAt - a.lineAt)
        .map((each) => ({
          thing: each,
          open: () => openThing(each.id),
          act: {
            id: "chat",
            label: t`Answer in Chat`,
            hint: puts(each.draft),
            run: () => openInChat(each.draft),
          },
        })),
    [things],
  );
  const day = live?.day ?? sampleDay;
  const ahead = live?.ahead ?? sampleAhead;
  const needs = live?.needs ?? sampleNeeds;
  // the first read: the sample connector's, or a signed-in build's first sync
  const loading = live ? live.loading : read === "loading";
  const said = heroLines(factsOfDay(day, needs.length, live?.answering ?? false), now);
  // a quiet day is a page of its own (the greeting, Sylo, the hero and one line), never an empty timeline
  const quiet = !!live && !loading && !needs.length && emptyDay(day) && !ahead.length && !live.unavailable;
  const podWords = podLine({ podState: pod, isOffline: offline });
  const presenceLabel = t`${name}. ${podWords}`;
  const presenceHint = t`Opens ${name}’s page: what it did, what it asked, and how you like things done`;
  const lastReadAt = stamp(readAt);
  const lastRead = t`Last read ${lastReadAt}`;

  const notice = live
    ? live.unavailable
    : offline
      ? t`You’re offline. This is what I had at ${lastReadAt}.`
      : read === "failed"
        ? t`I couldn’t read your calendar today, so I can’t call the day clear. Below is only what I’m doing.`
        : null;

  const heading = (
    <>
      <Text variant="subheadline.strong" color="secondary" style={styles.date}>
        {dateLine(now)}
      </Text>
      <Text variant="title.1" accessibilityRole="header" style={styles.greeting}>
        {greeting(now)}
      </Text>
    </>
  );

  // the hero's sentences: what needs you in your ink, the rest a step quieter; one Text, so it reads as one thought
  const heroText = (
    <Text
      variant="title.3"
      lineBreakStrategyIOS="push-out"
      style={styles.heroText}
      // the pull's plain path: the same read, without the gesture (the sample's; a signed-in day is live)
      accessibilityActions={live ? undefined : [{ name: "read", label: t`Read your day again` }]}
      onAccessibilityAction={live ? undefined : () => readAgain("button")}
    >
      {unbroken(said.lead, true)}
      {said.rest ? (
        <Text variant="title.3" color="secondary" style={styles.heroRest}>
          {/* no word alone on the last line ("so / far.") */}
          {` ${unbroken(said.rest, true)}`}
        </Text>
      ) : null}
    </Text>
  );

  const hero = (
    <>
      {/* who "I" is in the paragraph below, and where it is: chip 32 + PodPulse + pod line */}
      {/* tap Sylo: its own page, Your Sylo (the sheet; on the web beside the sidebar, the right panel) */}
      <PressableScale
        onPressIn={prefetchYourSylo}
        onPress={() => openYourSylo()}
        pressScale="pressLarge"
        accessibilityRole="button"
        accessibilityLabel={presenceLabel}
        accessibilityHint={presenceHint}
        style={styles.presence}
      >
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden style={{ marginTop: Math.max(0, (podLineH - CHIP) / 2) }}>
          {/* stills, no glow; the ring holds still (the Needs card owns the page's moving light) */}
          <SyloPresence size={CHIP} live={false} glow={false} moving={false} accessibilityLabel="" />
        </View>
        <View style={[styles.presenceLine, { paddingTop: Math.max(0, (CHIP - podLineH) / 2) }]}>
          <Text variant="subheadline.strong">{name}</Text>
          <Text variant="subheadline" color="tertiary">
            ·
          </Text>
          {/* the page's one ambient loop, except while the skeleton breathes */}
          <PodPulse size={13} moving={!loading} color={colors.text.secondary} />
          {/* the pod line swaps in place when the pod changes (a status line, tens a day);
              the line there when the tab appears holds still */}
          <LayoutAnimationConfig skipEntering>
            <Animated.View key={podWords} entering={motion.swapIn} exiting={motion.swapOut} style={styles.podWords}>
              <Text variant="subheadline" color="secondary">
                {podWords}
              </Text>
            </Animated.View>
          </LayoutAnimationConfig>
        </View>
      </PressableScale>
      {/* the hero is made of the day, so it waits for the read with it */}
      <Skeleton loading={loading} bones={<SummaryBones />} style={styles.summary}>
        {heroText}
      </Skeleton>

      {notice ? (
        // the RefreshNotice: what happened and one way to fix it; the day stays below. When a
        // read lands it leaves as a thing leaves its group, and what's below settles into its place
        <Animated.View
          key="notice"
          layout={reflow}
          entering={motion.enter}
          exiting={motion.exit}
          accessibilityLiveRegion="polite"
          style={[styles.notice, { backgroundColor: colors.status.warningSubtle }]}
        >
          <Text variant="subheadline" lineBreakStrategyIOS="push-out" style={styles.noticeText}>
            {unbroken(notice, true)}
          </Text>
          {/* the Needs card's reply capsule; busy, it keeps its label (dimmed) and the spinner sits beside it. A signed-in day
              reconnects on its own, so it offers nothing to press */}
          {live ? null : (
            <View style={styles.noticeAct}>
              <InkPill label={t`Try again`} onPress={() => readAgain("button")} busy={!!trying} />
              {trying ? <ActivityIndicator size="small" color={colors.text.secondary} /> : null}
            </View>
          )}
        </Animated.View>
      ) : null}
    </>
  );

  // Needs you is its own row over one row a card, so a long day does not mount every card at once
  const needsTitle = needs.length ? (
    <Animated.View layout={reflow} style={styles.section}>
      <SectionTitle title={t`Needs you`} />
    </Animated.View>
  ) : null;
  const needCards = needs.map((n, i) => (
    // the cards there when the tab appears sit still (never again on a scroll back); one that arrives later rises in, as a thing arrives in Things
    <LayoutAnimationConfig key={n.thing.id} skipEntering>
      <Animated.View layout={reflow} entering={motion.enter} exiting={motion.exit} style={i === 0 ? null : styles.card}>
        <NeedsCard thing={n.thing} derived={derive(n.thing, now)} now={now} lit={i === 0} onOpen={n.open} act={n.act} />
      </Animated.View>
    </LayoutAnimationConfig>
  ));

  const yourDay = (
    // beside the hero it starts level with the date, not a section gap below it
    <Animated.View layout={reflow} style={[styles.section, wide && styles.sectionBeside]}>
      <SectionTitle title={t`Your day`} />
      {/* not read yet: the day's bones, one light across them and the summary's (ui/Skeleton) */}
      <Skeleton loading={loading} label={t`Loading your day`} bones={<DayBones allDay={!live} />}>
        <DayTimeline
          day={day}
          now={now}
          calendar={live ? "none" : calendarRead ? "read" : "unread"}
          showEarlier={__DEV__ && params.earlier === "1"}
          devSwipe={__DEV__ ? DEV_SWIPES.find((d) => d === params.swipe) : undefined}
          devEarlier={__DEV__ && params.autoplay === "earlier"}
        />
      </Skeleton>
      {live && CALENDAR_CONNECTABLE && !loading ? <ConnectCalendar /> : null}
    </Animated.View>
  );

  // (a signed-in day's first read shows no Coming up bones: most days have nothing dated ahead but routines)
  const comingUpSection =
    (loading && !live) || ahead.length ? (
      <Animated.View layout={reflow} style={styles.section}>
        <SectionTitle title={t`Coming up`} />
        <Skeleton loading={loading} bones={<ComingUpBones />}>
          <ComingUp days={ahead} now={now} />
        </Skeleton>
      </Animated.View>
    ) : null;

  // a quiet day: Sylo itself, the hero under it, and one line; nothing that reads as an empty list
  const quietDay = (
    // the stage fills about half the window and holds Sylo at its middle: under the greeting, never stuck to it
    <View style={[styles.quiet, wide && styles.quietWide, { minHeight: Math.round(windowH * QUIET_SHARE) }]}>
      <PressableScale
        onPressIn={prefetchYourSylo}
        onPress={() => openYourSylo()}
        pressScale="pressLarge"
        accessibilityRole="button"
        accessibilityLabel={presenceLabel}
        accessibilityHint={presenceHint}
        style={styles.quietSylo}
      >
        {/* nothing else on the page moves, so Sylo may: its idle loop and its ring (Reduce Motion holds both still) */}
        <SyloPresence size={STAGE} accessibilityLabel="" />
      </PressableScale>
      <Text variant="title.3" align="center" lineBreakStrategyIOS="push-out" style={styles.quietHero}>
        {unbroken(said.lead, true)}
        {said.rest ? (
          <Text variant="title.3" color="secondary" style={styles.heroRest}>
            {`\n${unbroken(said.rest, true)}`}
          </Text>
        ) : null}
      </Text>
      <Text variant="subheadline" color="tertiary" align="center" style={styles.quietLine}>
        {t`What I do today shows up here.`}
      </Text>
    </View>
  );

  // after an unlock here, the day rises in behind the card (content rises on `settle`), for the rows mounted as it happens only
  const riseIn = rising ? (reduced ? CALM_IN : RISE) : undefined;
  const sealed = (
    // keyed apart from the day below: two unkeyed views in one slot are one view to React, which
    // swapped their children in a frame and never played the card's exit or the day's rise
    <Animated.View key="sealed" exiting={LEAVE} style={wide && styles.sealedWide}>
      <SealedCard name={name} />
    </Animated.View>
  );
  // The rows: the date and greeting, the hero, a card a need, the day, what's coming, the footnote. The wide web keeps its two columns in one row.
  const pieces: Piece[] = wide
    ? [
        {
          key: "wide",
          node: (
            <>
              {/* the date and greeting stay put through a seal or an unlock; only what's under them changes */}
              {closed || quiet ? heading : null}
              {closed ? (
                sealed
              ) : (
                <Animated.View key="day" entering={riseIn}>
                  {quiet ? (
                    quietDay
                  ) : (
                    <View style={[styles.columns, { gap: frame.gap }]}>
                      <View style={styles.half}>
                        {heading}
                        {hero}
                        {needsTitle}
                        <View style={styles.cards}>{needCards}</View>
                      </View>
                      <View style={styles.half}>
                        {yourDay}
                        {comingUpSection}
                      </View>
                    </View>
                  )}
                </Animated.View>
              )}
            </>
          ),
        },
      ]
    : [
        { key: "heading", node: heading },
        closed
          ? { key: "sealed", node: sealed }
          : quiet
            ? { key: "quiet", node: <Animated.View entering={riseIn}>{quietDay}</Animated.View> }
            : { key: "hero", node: <Animated.View entering={riseIn}>{hero}</Animated.View> },
      ];
  if (!wide && !closed && !quiet) {
    if (needsTitle) pieces.push({ key: "needs", node: needsTitle });
    needs.forEach((n, i) => pieces.push({ key: `need-${n.thing.id}`, node: needCards[i] }));
    pieces.push({ key: "day", node: <Animated.View entering={riseIn}>{yourDay}</Animated.View> });
    if (comingUpSection) pieces.push({ key: "coming", node: <Animated.View entering={riseIn}>{comingUpSection}</Animated.View> });
  }
  // the sample-data build says its day is a sample; a signed-in day is yours, and says nothing of itself
  if (!live) {
    pieces.push({
      key: "foot",
      node: (
        <Animated.View layout={reflow}>
          <View style={[styles.rule, { backgroundColor: colors.separator }]} />
          <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out" style={wide && styles.footWide}>
            {unbroken(
              closed
                ? t`A sample of sealing, so you can see how it works: in this preview nothing is encrypted, and unlocking doesn’t use your keys yet.`
                : t`A sample day, so you can see how Today works: your calendar and ${name}’s checks are examples. In this preview, ${name} doesn’t check, book or buy anything on its own.`,
              true,
            )}
          </Text>
        </Animated.View>
      ),
    });
  }

  const page = (
    <PlaceList
      keepId="today"
      {...PAGE_SCROLL}
      // a list that fills after its bones fits the window at first, which is "the end" to a keeper that holds the end: it carried the filled list to the bottom
      keepsEnd={false}
      ref={listRef}
      style={styles.fill}
      contentContainerStyle={StyleSheet.flatten([
        styles.content,
        { paddingHorizontal: frame.gutter, paddingTop: insets.top, paddingBottom: insets.bottom + CLEAR },
      ])}
      data={pieces}
      keyExtractor={pieceKey}
      renderItem={renderPiece}
      estimatedItemSize={ROW_ESTIMATE}
      // a row holds its own press state: never reused for another piece of the day
      recycleItems={false}
      ListHeaderComponent={
        <PageFrame split>
          <TabTitle />
        </PageFrame>
      }
      // iOS pulls to poke (its handler, which also tells the fade where the page scrolls); elsewhere the fade's own handler
      onScroll={Platform.OS === "ios" ? (poke.onScroll as never) : (edge.onScroll as never)}
      scrollEventThrottle={16}
      // Android: the system pull (the calm twin of the iOS poke; its overscroll never passes the top). iOS pulls to
      // poke (PullPoke.tsx); the web has no pull
      refreshControl={
        Platform.OS === "android" && !closed && !live ? <RefreshControl refreshing={trying === "pull"} onRefresh={() => readAgain("pull")} /> : undefined
      }
      {...withEdgeSizes(edge, devScroll)}
    />
  );

  const top = <TabHeader progress={edge.progress} />;
  return (
    <View style={[styles.fill, { backgroundColor: colors.bg.canvas }]}>
      {Platform.OS === "ios" ? (
        // the pull-to-poke window peeks over the page and its header fade
        <WithPoke poke={poke} reading={trying !== null} note={trying ? t`Reading your day…` : lastRead}>
          {page}
          {top}
        </WithPoke>
      ) : (
        <>
          {page}
          {top}
        </>
      )}
      <NavVeil bottom={insets.bottom} />
    </View>
  );
}

/** iOS: the page and the pull-to-poke window over it (it peeks from under the status bar). */
function WithPoke({ children, poke, reading, note }: { children: ReactNode; poke: ReturnType<typeof usePullPoke>; reading: boolean; note: string }) {
  return (
    <View style={styles.fill}>
      {children}
      <PullPokeView poke={poke} reading={reading} note={note} />
    </View>
  );
}

/** One row of the page's list: the date and greeting, the hero, a need's card, the day, what's coming, the footnote. */
type Piece = { key: string; node: ReactNode };

const pieceKey = (piece: Piece) => piece.key;

/** About a card's height: the list measures each row as it draws it. */
const ROW_ESTIMATE = 240;

const renderPiece = ({ item }: { item: Piece }) => <PageFrame split>{item.node}</PageFrame>;

/** Things' own page, in its own tab (the list stays beneath it). */
function openThing(id: string) {
  router.navigate(`/things/${id}` as Href);
}

function SectionTitle({ title }: { title: string }) {
  return (
    <Text variant="title.3" accessibilityRole="header" {...H2} style={styles.sectionTitle}>
      {title}
    </Text>
  );
}

/** A second-level heading (react-native-web renders it <h2>; native ignores the level). */
const H2 = { "aria-level": 2 } as object;

/** Dev: `?swipe=` plays one of these on the first row with actions (SwipeRow's `dev`). */
const DEV_SWIPES = ["open", "open-end", "arm", "perform", "perform-end"] as const;

/** pt between the last line and the glass (the bar's own inset is in the safe area). */
const CLEAR = 24;
/** The hero's chip. */
const CHIP = 32;
/** Sylo on a quiet day: the page's one figure (the 16 / 24 / 32 … scale's 112, under the art's sharp 128). */
const STAGE = 112;
/** How much of the window a quiet day's stage takes, Sylo at its middle (a little above the screen's own). */
const QUIET_SHARE = 0.56;

/** The quiet row that offers a calendar, once a connector serves one (`CALENDAR_CONNECTABLE`). */
function ConnectCalendar() {
  useLanguageUpdates();
  const { colors } = useTheme();
  // in the timeline's title column, under its last row
  const { width: timeW } = useTimeColumn();
  return (
    <PressableScale
      onPress={() => openSettingsPage("connectors")}
      pressScale="pressSmall"
      accessibilityRole="link"
      accessibilityHint={t`Opens Connectors in Settings`}
      style={[styles.connect, { marginStart: timeW + MARK_W + MARK_GAP }]}
    >
      <Text variant="footnote" style={{ color: colors.text.link }}>
        <Trans>Connect your calendar</Trans>
      </Text>
    </PressableScale>
  );
}

/**
 * The day rising in after an unlock: 8 pt up and in, on `settle` (the unseal's last beat),
 * once the sealed card has faded (`quick`), so the two never overlap.
 */
const RISE = FadeInDown.delay(duration.quick)
  .springify()
  .stiffness(springs.settle.stiffness)
  .damping(springs.settle.damping)
  .mass(1)
  .withInitialValues({ opacity: 0, transform: [{ translateY: 8 }] })
  .reduceMotion(ReduceMotion.Never);

/**
 * The sealed card leaving, and the calm twin of the day's rise (under Reduce Motion
 * a crossfade of ≤ 200 ms, no travel; before, Reduce Motion cut straight from the card to the day).
 * The twin is chosen here from `reduced` (the root's ReducedMotionConfig keeps Reanimated's own check
 * out of it). The day's first read lands through ui/Skeleton's own crossfade.
 */
const LEAVE = FadeOut.duration(duration.quick).reduceMotion(ReduceMotion.Never);
const CALM_IN = FadeIn.duration(duration.quick).reduceMotion(ReduceMotion.Never);

const styles = StyleSheet.create({
  fill: { flex: 1 },
  content: { paddingTop: 4, paddingBottom: CLEAR },
  // as the placeholder had it: starts well under the large title and status bar, fades above the lede
  // (it bleeds past the page's gutters to the window's edges: the frame gives them)
  // two even columns (even, as any split should be): up to 2 × 520 and a 56 pt gap (the frame's)
  columns: { flexDirection: "row", alignItems: "flex-start" },
  half: { flex: 1, minWidth: 0 },
  footWide: { maxWidth: layout.prose },
  date: { marginTop: 2 },
  greeting: { marginTop: 4 },
  presence: { flexDirection: "row", alignItems: "flex-start", gap: 12, marginTop: 16 },
  presenceLine: { flex: 1, flexDirection: "row", alignItems: "center", flexWrap: "wrap", columnGap: 6, rowGap: 2 },
  podWords: { flexShrink: 1 },
  sealedWide: { maxWidth: layout.prose },
  // above the notice: when a read lands, the hero's new sentence never draws under the leaving notice
  summary: { marginTop: 12, maxWidth: 480, zIndex: 1 },
  // Sylo's words read as words, not a heading: the title's size, the body's weight
  heroText: { fontWeight: "400" },
  heroRest: { fontWeight: "400" },
  quiet: { alignItems: "center", justifyContent: "center", paddingVertical: 32 },
  quietWide: { alignSelf: "center", width: "100%", maxWidth: layout.prose },
  quietSylo: { borderRadius: radius.full },
  quietHero: { marginTop: 24, maxWidth: 320, fontWeight: "400" },
  quietLine: { marginTop: 12, maxWidth: 320 },
  connect: { alignSelf: "flex-start", marginTop: 8, minHeight: 44, justifyContent: "center" },
  notice: { marginTop: 16, padding: 16, borderRadius: radius.card, borderCurve: "continuous", gap: 12 },
  noticeText: { fontWeight: "500" },
  noticeAct: { flexDirection: "row", alignItems: "center", gap: 12 },
  // Things' section rhythm, so the two tabs read as one family
  section: { marginTop: 32 },
  sectionBeside: { marginTop: 2 },
  sectionTitle: { marginBottom: 12 },
  cards: { gap: 12 },
  // a need's card under the one before it (the first sits under the section's own title)
  card: { marginTop: 12 },
  rule: { height: StyleSheet.hairlineWidth, marginTop: 32, marginBottom: 16 },
});
