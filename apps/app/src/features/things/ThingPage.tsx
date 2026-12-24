/**
 * A thing's page, the words and acts themselves: its state, title and Sylo's line, the chat it belongs
 * to, its acts, then Next, Where it stands and What Sylo did. The route (ThingDetail, /things/[id]) shows
 * it in the task's sheet over the list (ThingSheet). Everything about it is in ThingDetail's header.
 *
 * It draws a part only when the thing has it (./derive.ts `pageParts`), and its acts and words come from
 * the screen's source (./shape.ts): a sample thing has a record, facts and what comes next; one of your
 * Sylo's background runs has a state, a label and a chat, and its page is those and nothing made up.
 *
 * An act that can't be taken back (`final`: stopping a run) counts only once its button has stood still
 * for a moment (features/chat/cards/rest.ts): the words above it change by themselves, and a press on its
 * way to something else must not land on a button that slid under it. While it is on its way it shows its
 * own words ("Stopping…") dimmed and takes no second press.
 */

import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type ReactNode, useEffect, useRef } from "react";
import { type LayoutChangeEvent, StyleSheet, View } from "react-native";
import Animated, { LayoutAnimationConfig } from "react-native-reanimated";
import { announce, layout, typeScale, useScreenFocused, useTheme } from "@/design";
import { unbroken, useFirstLine } from "@/features/chat/cards/parts";
import { RequestOnPage, useRequestDrawn } from "@/features/people/requests/RequestInTasks";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useAgentName } from "@/state/onboarding";
import { Button, DiscStack, PressableScale, Text } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";
import { Activity } from "./Activity";
import { actsKey, leadsAway, type PageWords, pageNews, takesAct } from "./acts";
import { Checkbox } from "./Checkbox";
import { derive, nextWords, pageParts, record, stateWords } from "./derive";
import { useListMotion } from "./motion";
import { ProgressBar } from "./ProgressBar";
import { REMINDER_EMOJI } from "./reminders";
import { STACK_AT } from "./row-layout";
import { thingTitle } from "./run-title";
import { Sparkline } from "./Sparkline";
import type { ThingAct, ThingsSource } from "./shape";
import { ThingMark } from "./ThingMark";
import { Unavailable } from "./ThingsParts";
import { TodoButton, TodoDescription } from "./TodoParts";
import { short } from "./time";
import { isClosed, type Thing } from "./types";

/** The record's summary discs: inline with its count line, the 16 step of the scale (as every meta line). */
const DISC = 16;
/** A 16 pt disc with its 1.5 pt ring each side. */
const DISC_BOX = DISC + 3;

/** Below this column width (× the text scale) the two acts stack instead of sitting side by side. */
const ACTS_ROW_MIN = 340;

export function ThingPage({
  thing,
  source,
  now,
  width,
  leave,
}: {
  thing: Thing;
  /** Its words and acts (./shape.ts). */
  source: ThingsSource;
  now: number;
  /** The column's width (the price line spans it). */
  width: number;
  /** The sheet the page is in closes, then `then` runs: an act that opens Chat goes through it, so Chat comes forward with no sheet over it. */
  leave?: ((then: () => void) => void) | undefined;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const name = useAgentName();
  const motion = useListMotion();
  const reflow = motion.settle;
  const fontScale = useFontScale();
  // from xxxLarge a fact's label sits over its value: a 76 pt label column broke "Sta / tus" at AX5
  const stacked = fontScale > STACK_AT;
  // the two acts sit side by side when both fit; in a narrow column (the wide web's pane, a small phone,
  // large text) they stack at the column's width, the same size, instead of wrapping into a ragged pair
  const actsStacked = width < ACTS_ROW_MIN * fontScale;
  const discTop = useFirstLine(typeScale.footnote.lineHeight, DISC_BOX);
  // the state's mark sits on its words' first line, and the words wrap inside the column at large text
  const stateMarkTop = useFirstLine(typeScale.footnote.lineHeight, 16);
  const d = derive(thing, now);
  const lineWhen = d.lineAt === null ? "" : short(d.lineAt, now);
  const percent = Math.round(thing.progress ?? 0);
  const chatName = thing.chat?.name ?? "";
  const parts = pageParts(thing, now);
  const stepsWords = plural(d.stepCount, { one: "# step", other: "# steps" });
  const sitesWords = plural(d.sites.length, { one: "# site", other: "# sites" });
  const next = nextWords(thing, now);
  const closed = isClosed(thing.state);
  const acts = source.acts(thing);
  const chat = source.openChat(thing);
  const said = source.said(thing);
  const state = stateWords(thing, now, source.words.on);
  const request = useRequestDrawn(thing);
  // a to-do's state is one word and its time apart (the card's header: the state at the start, the time at the end)
  const [stateOnly = state, ...stateRest] = state.split(" · ");
  const stateTime = stateRest.join(" · ");
  // when the acts last showed, changed their words or moved on the page (the words above them change by themselves), by the clock a
  // press is read with: a final act rests from then (./acts.ts)
  const movedAtRef = useRef<number | undefined>(undefined);
  const actsYRef = useRef<number | undefined>(undefined);
  const shown = actsKey(thing.id, acts);
  useEffect(() => {
    movedAtRef.current = Date.now();
  }, [shown]);
  const onActsLayout = (e: LayoutChangeEvent) => {
    const y = e.nativeEvent.layout.y;
    if (actsYRef.current !== undefined && actsYRef.current !== y) movedAtRef.current = Date.now();
    actsYRef.current = y;
  };
  const press = (act: ThingAct) => () => {
    if (!takesAct(act, movedAtRef.current, Date.now())) return;
    if (leave && leadsAway(act)) leave(act.run);
    else act.run();
  };
  // what changes on the page by itself is spoken as it changes (iOS reads no live region; Android and the web read the ones below), and
  // only while the page is the one on screen: under another tab its reader isn't there to hear it
  const focused = useScreenFocused();
  const busy = acts.find((act) => act.busy)?.label ?? null;
  const heardRef = useRef<PageWords | undefined>(undefined);
  useEffect(() => {
    const words: PageWords = { id: thing.id, state: thing.state, stateWords: state.replace(" · ", ", "), busy, said };
    const news = pageNews(heardRef.current, words);
    heardRef.current = words;
    if (focused) announce(news, { shownIn: "live-region" });
  }, [thing.id, thing.state, state, busy, said, focused]);
  return (
    <LayoutAnimationConfig skipEntering>
      {/* the state swaps in place when you stop or finish it (and back, with Undo). A to-do's box stays put and celebrates; only its words swap. */}
      {thing.todo && source.todo ? (
        <View style={styles.state}>
          <Checkbox
            id={thing.id}
            checked={thing.state === "done"}
            onToggle={() => source.todo?.tick(thing, thing.state !== "done")}
            label={request?.title ?? thingTitle(thing)}
            top={stateMarkTop}
          />
          <Animated.View
            key={thing.state}
            entering={motion.swapIn}
            exiting={motion.swapOut}
            style={styles.stateWords}
            accessible
            accessibilityLabel={state.replace(" · ", ", ")}
            accessibilityLiveRegion="polite"
            {...LIVE}
          >
            <Text variant="footnote" color="secondary" style={styles.stateText}>
              {stateOnly}
            </Text>
          </Animated.View>
          {/* its time, flush to the right edge, where the task card puts the time of a task */}
          {stateTime ? (
            <Text variant="footnote" color="tertiary" style={[styles.tabular, styles.stateTime]}>
              {stateTime}
            </Text>
          ) : null}
        </View>
      ) : (
        <Animated.View
          key={thing.state}
          entering={motion.swapIn}
          exiting={motion.swapOut}
          style={styles.state}
          accessible
          accessibilityLabel={state.replace(" · ", ", ")}
          accessibilityLiveRegion="polite"
          {...LIVE}
        >
          <View style={{ marginTop: stateMarkTop }}>
            <ThingMark state={thing.state} dial={d.dial} size={16} />
          </View>
          <Text variant="footnote" color="secondary" style={styles.stateText}>
            {state}
          </Text>
        </Animated.View>
      )}
      {/* a task's emoji hangs in a column of its own, so a second line starts under the words, not under the emoji; no word alone on a
          title's last line elsewhere ("Sony WH-1000XM6 under / $400"), but a task's title wraps the page's full width */}
      <View style={styles.titleRow}>
        {thing.todo?.emoji || thing.reminder ? (
          <Text variant="title.1" accessible={false} importantForAccessibility="no" {...HIDDEN_WEB}>
            {thing.todo?.emoji ?? REMINDER_EMOJI}
          </Text>
        ) : null}
        <Text variant="title.1" accessibilityRole="header" lineBreakStrategyIOS="push-out" wholeWords style={styles.titleText}>
          {request?.title ?? (thing.todo ? thing.title : unbroken(thingTitle(thing), true))}
        </Text>
      </View>
      {parts.line && thing.line ? (
        <Text variant="body.long" lineBreakStrategyIOS="push-out" style={styles.line}>
          {unbroken(thing.line, true)}
        </Text>
      ) : null}
      {parts.byline && d.lineAt !== null ? <Text variant="caption" color="tertiary" style={styles.tabular}>{t`${name} · ${lineWhen}`}</Text> : null}
      {/* a to-do: what it is and its one button, then its subtasks below */}
      {thing.todo && source.todo ? (
        <>
          <TodoDescription thing={thing} />
          <TodoButton thing={thing} todo={source.todo} />
        </>
      ) : null}
      {/* made from a contact's card: what they wrote, and the way to it in the chat */}
      <RequestOnPage thing={thing} leave={leave} />
      {/* how far along, when your Sylo says so; nothing at all otherwise */}
      {thing.progress !== undefined && !closed ? (
        <View style={styles.progress}>
          <ProgressBar percent={thing.progress} />
          <Text variant="caption" color="tertiary" style={styles.tabular}>{t`${percent}% done`}</Text>
        </View>
      ) : null}
      {/* what it was asked to do, in the run's own brief */}
      {parts.brief && thing.brief ? (
        <Animated.View layout={reflow} style={styles.section}>
          <Heading>
            <Trans>The brief</Trans>
          </Heading>
          <Text variant="body" color="secondary" lineBreakStrategyIOS="push-out">
            {unbroken(thing.brief, true)}
          </Text>
        </Animated.View>
      ) : null}
      {/* the list can't be read right now: what this page says is how the thing stood when it last could (a page of its own has no
          list beside it to say so) */}
      {source.unavailable ? <Unavailable words={source.unavailable} /> : null}

      {/* the chat it belongs to, and the way there */}
      {parts.chat && thing.chat ? (
        <View style={[styles.chat, { borderColor: colors.separator }]}>
          <Text variant="subheadline" color="secondary" style={styles.chatName} accessibilityLabel={t`In ${chatName}`}>
            {t`In ${chatName}`}
          </Text>
          {chat ? (
            <PressableScale
              // it opens Chat: the sheet closes first, as the acts that lead away do
              onPress={() => (leave ? leave(chat.run) : chat.run())}
              haptic="select"
              accessibilityRole="button"
              accessibilityLabel={chat.label}
              accessibilityHint={chat.hint}
              style={styles.chatOpen}
            >
              <Text variant="subheadline.strong" style={{ color: colors.text.link }}>
                {chat.label}
              </Text>
            </PressableScale>
          ) : null}
        </View>
      ) : null}

      {acts.length ? (
        <View style={[styles.actions, actsStacked && styles.actionsStacked]} onLayout={onActsLayout}>
          {acts.map((act, i) =>
            i === 0 ? (
              <Button
                key={act.id}
                label={act.label}
                block={actsStacked}
                {...(act.quiet ? { variant: "secondary" as const } : null)}
                haptic="select"
                disabled={!!act.busy}
                onPress={press(act)}
                accessibilityHint={act.hint}
              />
            ) : (
              <Animated.View key={act.id} entering={motion.enter} exiting={motion.exit}>
                <Button
                  label={act.label}
                  variant="secondary"
                  block={actsStacked}
                  // on its way: its own words ("Stopping…") on an unavailable face, and no second press. Never a spinner: the words say
                  // it, and they change when your Sylo answers or the wait runs out
                  disabled={!!act.busy}
                  // a final act carries its own haptic when it is taken (the source's), never one for a press that didn't count
                  haptic={act.final ? null : undefined}
                  onPress={press(act)}
                  accessibilityHint={act.hint}
                />
              </Animated.View>
            ),
          )}
        </View>
      ) : null}
      {/* what became of the last thing asked of it: heard as it lands */}
      {said ? (
        <Animated.View key={said} entering={motion.swapIn} exiting={motion.swapOut} style={styles.said} accessibilityLiveRegion="polite" {...LIVE}>
          <Text variant="footnote" color="secondary" lineBreakStrategyIOS="push-out">
            {unbroken(said, true)}
          </Text>
        </Animated.View>
      ) : null}

      {parts.series && thing.series ? (
        <Animated.View layout={reflow} style={styles.section}>
          <Heading>
            <Trans>On each check</Trans>
          </Heading>
          <Sparkline series={thing.series} width={width} height={88} labelled />
        </Animated.View>
      ) : null}

      {parts.next && next && !closed ? (
        <Animated.View key="next" layout={reflow} entering={motion.enter} exiting={motion.exit} style={styles.section}>
          <Heading>
            <Trans>Next</Trans>
          </Heading>
          <Text variant="body" color="secondary" lineBreakStrategyIOS="push-out">
            {unbroken(next, true)}
          </Text>
        </Animated.View>
      ) : null}

      {parts.facts && thing.facts ? (
        <Animated.View layout={reflow} style={styles.section}>
          <Heading>
            <Trans>Where it stands</Trans>
          </Heading>
          <View style={[styles.facts, { borderColor: colors.separator }]}>
            {thing.facts.map((f, i) => (
              <View
                key={f.label}
                style={[styles.fact, stacked && styles.factStacked, i > 0 ? { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.separator } : null]}
                accessible
                accessibilityLabel={t`${f.label}: ${f.value}`}
              >
                <Text variant="footnote" color="tertiary" style={stacked ? null : styles.factLabel}>
                  {f.label}
                </Text>
                <Text variant="subheadline" style={[stacked ? styles.factValueStacked : styles.factValue, styles.tabular]}>
                  {f.value}
                </Text>
              </View>
            ))}
          </View>
        </Animated.View>
      ) : null}

      {parts.record ? (
        <Animated.View layout={reflow} style={thing.todo ? styles.sectionRuled : styles.section}>
          {/* a to-do's page: title, what it is and its button, then a line, then what happened, kept apart */}
          {thing.todo ? <View style={[styles.divider, { backgroundColor: colors.separator }]} /> : null}
          <Heading big={!!thing.todo}>
            <Trans>Activity</Trans>
          </Heading>
          {source.words.activityNote && !thing.todo ? (
            <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out" style={styles.activityNote}>
              {unbroken(source.words.activityNote, true)}
            </Text>
          ) : null}
          {d.sites.length ? (
            <View style={styles.summary}>
              <DiscStack domains={d.sites} size={DISC} ring={colors.bg.canvas} style={{ marginTop: discTop }} />
              <Text variant="footnote" color="secondary" style={[styles.summaryText, styles.tabular]}>
                {t`${stepsWords} · ${sitesWords}`}
              </Text>
            </View>
          ) : null}
          <Activity entries={record(thing, now)} now={now} />
        </Animated.View>
      ) : null}

      {source.words.pageNote ? (
        <Animated.View layout={reflow}>
          <View style={[styles.rule, { backgroundColor: colors.separator }]} />
          <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out">
            {unbroken(source.words.pageNote, true)}
          </Text>
        </Animated.View>
      ) : null}
    </LayoutAnimationConfig>
  );
}

/** react-native-web: out of the accessibility tree (aria-hidden), as accessibilityElementsHidden is on iOS. */
const HIDDEN_WEB = { "aria-hidden": true } as object;

/** react-native-web: a polite live region, as accessibilityLiveRegion is on Android. */
const LIVE = { "aria-live": "polite" } as object;

function Heading({ children, count, big }: { children: ReactNode; count?: string | null; big?: boolean }) {
  return (
    <View style={styles.headingRow}>
      <Text variant={big ? "title.2" : "headline"} accessibilityRole="header" {...H2}>
        {children}
      </Text>
      {count ? (
        <Text variant="footnote" color="tertiary" style={styles.tabular}>
          {count}
        </Text>
      ) : null}
    </View>
  );
}

/** A second-level heading (react-native-web renders it <h2>; native ignores the level). */
const H2 = { "aria-level": 2 } as object;

const styles = StyleSheet.create({
  state: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  stateWords: { flexShrink: 1 },
  stateTime: { marginStart: "auto" },
  stateText: { flexShrink: 1, fontWeight: "500" },
  titleRow: { flexDirection: "row", alignItems: "flex-start", gap: 10, marginTop: 8 },
  titleText: { flex: 1, minWidth: 0 },
  progress: { gap: 6, marginTop: 4 },
  line: { marginTop: 10, marginBottom: 6 },
  // the chat it belongs to: its name, and the way there at the row's end (a 44 pt target)
  chat: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 12,
    marginTop: 16,
    minHeight: layout.hit,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  chatName: { flexGrow: 1, flexShrink: 1, minWidth: 0, paddingVertical: 10 },
  chatOpen: { minHeight: layout.hit, justifyContent: "center" },
  said: { marginTop: 12, maxWidth: 520 },
  actions: { flexDirection: "row", flexWrap: "wrap", gap: 10, marginTop: 20 },
  actionsStacked: { flexDirection: "column", flexWrap: "nowrap" },
  section: { marginTop: 32 },
  sectionRuled: { marginTop: 28 },
  divider: { height: StyleSheet.hairlineWidth, marginBottom: 24 },
  headingRow: { flexDirection: "row", alignItems: "baseline", gap: 10, marginBottom: 16 },
  facts: { borderTopWidth: StyleSheet.hairlineWidth, borderBottomWidth: StyleSheet.hairlineWidth },
  // baseline: the label reads on the value's first line
  fact: { flexDirection: "row", alignItems: "baseline", gap: 12, paddingVertical: 10 },
  factStacked: { flexDirection: "column", alignItems: "stretch", gap: 2 },
  factLabel: { width: 76 },
  // grow and shrink from its own width (not flex: 1's zero basis, which a stacked column would collapse)
  factValue: { flexGrow: 1, flexShrink: 1, minWidth: 0 },
  // stacked (a column) it is only as tall as its words: a grow style would take its height from the list row's container
  factValueStacked: { flexShrink: 1, minWidth: 0 },
  activityNote: { marginBottom: 16, maxWidth: 520 },
  summary: { flexDirection: "row", alignItems: "flex-start", gap: 8, marginBottom: 16 },
  summaryText: { flexShrink: 1 },
  rule: { height: StyleSheet.hairlineWidth, marginTop: 32, marginBottom: 16 },
  tabular: { fontVariant: ["tabular-nums"] },
});
