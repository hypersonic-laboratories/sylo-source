/**
 * The Unlock Log (Settings, General): every time your data was opened, as this device read and checked it. The checks come first, then the
 * entries, newest first, under the day each was logged.
 *
 *   Every time your data was opened: by your devices, by your Sylo while they sleep, …
 *   This device's checks
 *   ┌ ⚠ Shown as suspect: 1 entry                Show only these ┐   only when there is one: red, a glyph and the words
 *   │ ✓ All 14 entries link up, as this device checked them.   ⌄ │   the core's own lines; a press opens the rest of what was checked
 *   │ ◷ Releases haven't been compared with …                    │
 *   │ Last read 09:41                                 Read again │   or "2 new entries · Show": what arrived while you read waits here
 *   └────────────────────────────────────────────────────────────┘
 *        (a fork puts what was found, its two hashes and the control over the key that showed it here, over the last row, never folded)
 *   Today
 *   ┌ (⚿) 09:32                                                ⌄ ┐   its time first, as a log reads; a press opens the whole entry
 *   │     Your Sylo was let in while you chatted                 │   in place
 *   │     This device                                            │
 *   │     Can open your conversation and memory                  │
 *   ├ (⚠) 03:12                                                ⌄ ┤   suspect: tinted, its glyph a warning, and why, never folded
 *   │     Opened 2 items of your memory                          │
 *   │     The backend, for your Sylo, under a permission …       │
 *   │     ⚠ Shown as suspect                                     │
 *   │     No device of yours logged the permission it names.     │
 *   └────────────────────────────────────────────────────────────┘
 *   [ Show older entries ]
 *
 * - It draws a view (./model.ts) and nothing else: no core, no build check. The signed-in build and the sample build hand it the same shape.
 * - Who opened what, when, for what, why an entry is suspect and how each check came out are the core's sentences, whole
 *   (core/unlock-log/words.ts). Nothing is clipped: every line wraps, and an entry opens to every field the core gave of it.
 * - A tick stands only beside a line whose own check passed. A check not made yet has a clock, never a tick.
 * - What is suspect or failed is marked three ways at once (colour, a glyph, words), sits where it happened, and counts at the top however
 *   far down it is.
 * - Each state has words: can't be read here, reading, couldn't be reached (with when it was last read), nothing opened yet. A later read
 *   that didn't reach the backend says so at the top of the checks card: the core's sentence speaks of "what's below", and the checks are
 *   from the last read as much as the entries are.
 * - The half-minute read never moves the list: what it brings waits behind a count in the checks' last row, whose place is already there.
 *   A read you ask for (pull down, or Read again) shows what it brought. After the rows move, for whatever reason (that read landing, new
 *   or older entries, the filter, the card above them resizing), a press on a row rests for a moment, so a finger already on its way never
 *   opens the row that slid under it. The pull's own spinner turns only for a pull.
 * - Motion: an opened entry's detail fades in over 250 ms with 4 pt of rise, the chevron turns in the same time on `out`, nothing
 *   overshoots. Reduce Motion: the fade alone, and the chevron is placed.
 */
import { t } from "@lingui/core/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useEffect, useRef, useState } from "react";
import { ActivityIndicator, Platform, RefreshControl, StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";

import { LOG_WORDS } from "@/core/unlock-log/words";
import { announce, cssEase, distance, duration, haptic, radius, typeScale, useReducedMotion, useTheme } from "@/design";
import { takesPress } from "@/features/chat/cards/rest";
import { appearStyle } from "@/features/chat/motion";
import { NOTE } from "@/features/settings/page-air";
import { GroupTitle, SettingsPage, STACK_AT, TextAction } from "@/features/settings/parts";
import { Empty } from "@/features/sylo/parts";
import { useNow } from "@/features/things/useNow";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, FINE_POINTER, lastWordsTogether, PressableScale, Text } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";
import { COPY, showAllLines } from "./copy";
import { type LogScreen, useLogScreen } from "./live";
import type { CheckLine, Day, EntryGlyph, EntryRow, Fact, ForkView, LogView, Tone } from "./model";
import { useUnlockLogSource } from "./source";

type Glyph = SymbolViewProps["name"];

const WARN: Glyph = { ios: "exclamationmark.triangle.fill", android: "warning", web: "warning" };
const LOOK: Glyph = { ios: "exclamationmark.circle", android: "error", web: "error" };
const TICK: Glyph = { ios: "checkmark.circle.fill", android: "check_circle", web: "check_circle" };
const CLOCK: Glyph = { ios: "clock", android: "schedule", web: "schedule" };
const INFO: Glyph = { ios: "info.circle", android: "info", web: "info" };
const CHEVRON: Glyph = { ios: "chevron.down", android: "expand_more", web: "expand_more" };
const NO_READ: Glyph = { ios: "lock.slash", android: "block", web: "block" };

const ENTRY_GLYPH: Record<EntryGlyph, Glyph> = {
  permission: { ios: "key", android: "key", web: "key" },
  opened: { ios: "doc.text.magnifyingglass", android: "description", web: "description" },
  changed: { ios: "pencil", android: "edit", web: "edit" },
  released: { ios: "clock.arrow.circlepath", android: "update", web: "update" },
  unknown: { ios: "questionmark", android: "help", web: "help" },
  sealed: { ios: "lock", android: "lock", web: "lock" },
};

/** Web: the keyboard ring sits inside a row, where the card's rounded clip can't cut it away (as Settings' rows). */
const INSET_RING = Platform.OS === "web" ? ({ outlineOffset: -3 } as object) : null;
/** Told to a screen reader when it changes, without taking its focus. */
const LIVE = { accessibilityLiveRegion: "polite", "aria-live": "polite" } as const;
/** How many lines of one field show before the rest fold behind "Show all". */
const FOLD_AT = 8;

export function UnlockLogScreen() {
  useLanguageUpdates();
  const { colors } = useTheme();
  const source = useUnlockLogSource();
  const now = useNow();
  const screen = useLogScreen(source, { now });
  return (
    <SettingsPage
      title={LOG_WORDS.title}
      // the web has no pull: its Read again is in the checks' last row, as it is everywhere
      refreshControl={
        Platform.OS === "web" || screen.view.kind === "unavailable" ? undefined : (
          // its spinner turns only for a pull: turned for "Read again" too, a phone moves the whole page down to show it, under the finger
          <RefreshControl refreshing={screen.isPulling} onRefresh={() => void screen.ask("pull")} tintColor={colors.text.secondary} />
        )
      }
    >
      <LogBody screen={screen} />
    </SettingsPage>
  );
}

/** The page under its title: one of the states with words, or the log. */
export function LogBody({ screen }: { screen: LogScreen }) {
  useLanguageUpdates();
  const { view } = screen;
  // iOS reads no live region: a state that arrives by itself is said as it appears
  const said = view.kind === "log" ? undefined : view.words;
  useEffect(() => {
    announce(said, { assertive: view.kind === "unreached", shownIn: "live-region" });
  }, [said, view.kind]);

  if (view.kind === "log") return <Log view={view} screen={screen} />;
  return (
    <>
      <Lede />
      <View style={styles.section}>
        <StateCard view={view} isAsking={screen.isAsking} onRead={() => void screen.ask()} />
      </View>
    </>
  );
}

function Lede() {
  return (
    <Text variant="body" color="secondary" lineBreakStrategyIOS="push-out" style={styles.lede}>
      {lastWordsTogether(LOG_WORDS.intro)}
    </Text>
  );
}

/** The log can't be shown: it can't be read here, it is being read for the first time, or the first read didn't reach the backend. */
function StateCard({ view, isAsking, onRead }: { view: Exclude<LogView, { kind: "log" }>; isAsking: boolean; onRead: () => void }) {
  const { colors } = useTheme();
  const fontScale = useFontScale();
  const down = Math.max(0, (typeScale.body.lineHeight * fontScale - 20) / 2);
  return (
    <View style={[styles.card, styles.state, { backgroundColor: colors.bg.surface }]}>
      <View
        style={styles.stateWords}
        accessible
        accessibilityRole={view.kind === "reading" ? "progressbar" : "text"}
        accessibilityLabel={view.words}
        accessibilityState={{ busy: view.kind === "reading" }}
        accessibilityLiveRegion="polite"
        aria-live="polite"
        aria-busy={view.kind === "reading"}
      >
        <View style={[styles.stateMark, { marginTop: down }]}>
          {view.kind === "reading" ? (
            <ActivityIndicator size="small" color={colors.text.secondary} />
          ) : (
            <SymbolView name={view.kind === "unavailable" ? NO_READ : LOOK} size={20} tintColor={colors.text.secondary} />
          )}
        </View>
        <Text variant="body" lineBreakStrategyIOS="push-out" style={styles.flex}>
          {lastWordsTogether(view.words)}
        </Text>
      </View>
      {view.kind === "unreached" ? (
        <View style={styles.stateAction}>
          <TextAction label={LOG_WORDS.refresh} onPress={onRead} busy={isAsking} hint={COPY.refreshHint} under />
        </View>
      ) : null}
    </View>
  );
}

function Log({ view, screen }: { view: Extract<LogView, { kind: "log" }>; screen: LogScreen }) {
  const { colors } = useTheme();
  const [open, setOpen] = useState<ReadonlySet<number>>(() => new Set());
  // when the rows last moved by something other than the row under the finger: a press on a row rests after it (cards/rest.ts). The rows
  // themselves changing place is the screen's to say (`listMovedAt`: a read landing, new or older entries, the filter); the card above
  // them growing or shrinking is seen here
  const movedAt = useRef<number | undefined>(undefined);
  const moved = () => {
    movedAt.current = Date.now();
  };
  const toggle = (seq: number) => {
    const now = Date.now();
    if (!takesPress(movedAt.current, now) || !takesPress(screen.listMovedAt, now)) return;
    haptic("select");
    setOpen((before) => {
      const next = new Set(before);
      if (!next.delete(seq)) next.add(seq);
      return next;
    });
  };
  // said as they appear (iOS reads no live region): a problem at once, entries that arrived when the last line is done
  const { summary, held } = view;
  const problem = [summary.suspectsLine, ...summary.lines.filter((line) => line.tone === "problem").map((line) => line.text)].filter(Boolean).join(" ");
  useEffect(() => {
    announce(problem, { assertive: true, shownIn: "live-region" });
  }, [problem]);
  const waiting = held?.text;
  useEffect(() => {
    announce(waiting, { shownIn: "live-region" });
  }, [waiting]);
  // and a later read that didn't reach the backend, which a read asked for can end in
  const { unreachable } = view;
  useEffect(() => {
    announce(unreachable, { shownIn: "live-region" });
  }, [unreachable]);

  return (
    <>
      {view.empty ? null : <Lede />}
      {/* a failed check or a suspect entry, told as it appears wherever a screen reader's focus is (iOS is told above) */}
      <Text style={styles.offscreen} accessibilityLiveRegion="assertive" aria-live="assertive">
        {problem}
      </Text>
      <GroupTitle>{COPY.checks}</GroupTitle>
      <Checks
        view={view}
        screen={screen}
        onResize={moved}
        onRead={() => void screen.ask()}
        onShowNew={() => {
          moved();
          screen.showNew();
        }}
        onFilter={() => {
          moved();
          screen.setFilter(view.filter === "suspect" ? "all" : "suspect");
        }}
      />
      {view.days.map((day) => (
        <DayCard key={day.key} day={day} open={open} onToggle={toggle} />
      ))}
      {view.empty ? (
        <View style={[styles.card, styles.section, { backgroundColor: colors.bg.surface }]}>
          <Empty title={view.empty.title} line={view.empty.line} />
        </View>
      ) : null}
      {view.older > 0 ? (
        <View style={styles.older}>
          <Button
            variant="secondary"
            label={LOG_WORDS.more}
            haptic={null}
            onPress={() => {
              moved();
              screen.showOlder();
            }}
            accessibilityHint={COPY.olderHint}
          />
        </View>
      ) : null}
    </>
  );
}

type ChecksProps = {
  view: Extract<LogView, { kind: "log" }>;
  screen: LogScreen;
  onResize: () => void;
  onRead: () => void;
  onShowNew: () => void;
  onFilter: () => void;
};

/** What this device checked, in the core's lines, with the rest one press away; then when it was read, and reading it again. */
function Checks({ view, screen, onResize, onRead, onShowNew, onFilter }: ChecksProps) {
  useLanguageUpdates();
  const { colors, isDark } = useTheme();
  const reduced = useReducedMotion();
  const [open, setOpen] = useState(false);
  const [hovered, setHovered] = useState(false);
  const height = useRef(0);
  const { summary, held } = view;
  const { isAsking } = screen;
  const stacked = useFontScale() >= STACK_AT;
  const heldProblem = held?.tone === "problem";
  const showNewLabel = COPY.showNew;
  const heldText = held?.text ?? "";
  return (
    <View
      style={[styles.card, { backgroundColor: colors.bg.surface }]}
      onLayout={(e) => {
        // the rows under this card move when it grows or shrinks
        const next = e.nativeEvent.layout.height;
        if (height.current !== 0 && Math.abs(next - height.current) > 0.5) onResize();
        height.current = next;
      }}
    >
      {/* a read that didn't reach the backend comes before everything it speaks of: the core's sentence says "What's below is from the last
          read", and the checks are from that read as much as the entries are. Told to a screen reader as it appears */}
      {view.unreachable ? (
        <View
          style={[styles.unreachable, { borderBottomColor: colors.separator }]}
          accessible
          accessibilityLabel={view.unreachable}
          accessibilityLiveRegion="polite"
          aria-live="polite"
        >
          <FirstLineGlyph name={LOOK} tint={colors.status.warningText} line={typeScale.footnote.lineHeight} />
          <Text variant="footnote" lineBreakStrategyIOS="push-out" style={styles.flex}>
            {lastWordsTogether(view.unreachable)}
          </Text>
        </View>
      ) : null}
      {summary.suspectsLine ? (
        <View style={[styles.flag, stacked && styles.flagStacked, { backgroundColor: colors.status.dangerSubtle }]}>
          <View style={styles.flagWords} accessible accessibilityLabel={summary.suspectsLine}>
            <FirstLineGlyph name={WARN} tint={colors.status.dangerText} line={typeScale["subheadline.strong"].lineHeight} />
            <Text variant="subheadline.strong" color="danger" style={styles.flex}>
              {summary.suspectsLine}
            </Text>
          </View>
          <TextAction
            label={view.filter === "suspect" ? COPY.showAll : COPY.onlySuspect}
            onPress={onFilter}
            hint={view.filter === "suspect" ? COPY.showAllHint : COPY.onlySuspectHint}
            under={stacked}
          />
        </View>
      ) : null}
      <PressableScale
        onPress={() => {
          haptic("select");
          setOpen(!open);
        }}
        pressScale="pressLarge"
        accessibilityRole="button"
        accessibilityLabel={summary.label}
        accessibilityHint={open ? COPY.checksHintOpen : COPY.checksHintClosed}
        accessibilityState={{ expanded: open }}
        onHoverIn={FINE_POINTER ? () => setHovered(true) : undefined}
        onHoverOut={FINE_POINTER ? () => setHovered(false) : undefined}
        style={[styles.checks, INSET_RING]}
        containerStyle={hovered ? { backgroundColor: isDark ? colors.bg.surfaceRaised : colors.bg.muted } : undefined}
        testID="unlock-log-checks"
      >
        <View style={styles.lines}>
          {summary.lines.map((line) => (
            <CheckLineRow key={line.key} line={line} />
          ))}
        </View>
        <Chevron open={open} line={typeScale.subheadline.lineHeight} />
      </PressableScale>
      {open ? (
        <Animated.View style={[styles.checkFacts, appearStyle(reduced, 0, distance.micro)]}>
          <Facts facts={summary.facts} />
        </Animated.View>
      ) : null}
      {summary.fork ? <Fork fork={summary.fork} screen={screen} /> : null}
      {/* a read on its way and entries that arrived are told to a screen reader as they change; the time of the last read, which changes
          every minute, is not */}
      <View style={[styles.foot, stacked && styles.footStacked, { borderTopColor: colors.separator }]}>
        <View style={styles.footWords} {...(held || isAsking ? LIVE : null)}>
          {held && heldProblem ? <FirstLineGlyph name={WARN} tint={colors.status.dangerText} line={typeScale.footnote.lineHeight} /> : null}
          <Text variant="footnote" color={held ? (heldProblem ? "danger" : "primary") : "secondary"} style={[styles.flex, styles.tabular]}>
            {held ? held.text : isAsking ? LOG_WORDS.reading : (view.lastRead ?? "")}
          </Text>
        </View>
        {held ? (
          <TextAction label={COPY.showNew} name={t`${showNewLabel}: ${heldText}`} onPress={onShowNew} hint={COPY.showNewHint} under={stacked} />
        ) : (
          <TextAction label={LOG_WORDS.refresh} onPress={onRead} busy={isAsking} hint={COPY.refreshHint} under={stacked} />
        )}
      </View>
    </View>
  );
}

/** What a fork is and who showed it, its two hashes, and setting that key's checkpoints aside on this device where the core allows it. */
function Fork({ fork, screen }: { fork: ForkView; screen: LogScreen }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const { setAside } = fork;
  const failed = screen.didSetAsideFail && setAside !== undefined ? COPY.setAsideFailed : undefined;
  useEffect(() => {
    announce(failed, { shownIn: "live-region" });
  }, [failed]);
  return (
    <View style={[styles.fork, { borderTopColor: colors.separator }]} testID="unlock-log-fork">
      {fork.lines.map((line) => (
        <Text key={line} variant="subheadline" lineBreakStrategyIOS="push-out" style={styles.tabular}>
          {lastWordsTogether(line)}
        </Text>
      ))}
      <Facts facts={fork.facts} />
      {setAside ? (
        <View style={[styles.forkAside, { borderTopColor: colors.separator }]}>
          <TextAction label={setAside.action} onPress={() => void screen.setAside()} busy={screen.isSettingAside} hint={COPY.setAsideHint} under />
          <Text variant="footnote" color="secondary" lineBreakStrategyIOS="push-out">
            {setAside.note} {lastWordsTogether(COPY.setAsideForGood)}
          </Text>
          <Text variant="footnote" color="danger" style={failed ? null : styles.none} {...LIVE}>
            {failed ?? ""}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

function toneGlyph(tone: Tone): Glyph {
  switch (tone) {
    case "good":
      return TICK;
    case "waiting":
      return CLOCK;
    case "caution":
      return LOOK;
    case "problem":
      return WARN;
    default:
      return INFO;
  }
}

function useToneTint(tone: Tone): string {
  const { colors } = useTheme();
  switch (tone) {
    case "good":
      return colors.status.successText;
    case "caution":
      return colors.status.warningText;
    case "problem":
      return colors.status.dangerText;
    default:
      return colors.text.secondary;
  }
}

/** One line of the checks: its glyph says how it stands, and a problem is red as well as marked and worded. */
function CheckLineRow({ line }: { line: CheckLine }) {
  const { colors } = useTheme();
  const tint = useToneTint(line.tone);
  return (
    <View style={[styles.line, line.tone === "problem" && [styles.lineProblem, { backgroundColor: colors.status.dangerSubtle }]]}>
      <FirstLineGlyph name={toneGlyph(line.tone)} tint={tint} line={typeScale.subheadline.lineHeight} size={16} />
      <Text variant="subheadline" color={line.tone === "problem" ? "danger" : "primary"} lineBreakStrategyIOS="push-out" style={[styles.flex, styles.tabular]}>
        {lastWordsTogether(line.text)}
      </Text>
    </View>
  );
}

/** A glyph centred on the first line of the text beside it, at any text size. */
function FirstLineGlyph({ name, tint, line, size = 14 }: { name: Glyph; tint: string; line: number; size?: number }) {
  const fontScale = useFontScale();
  return <SymbolView name={name} size={size} tintColor={tint} style={{ width: size, height: size, marginTop: Math.max(0, (line * fontScale - size) / 2) }} />;
}

/** A day of the log: its heading, then its entries in one card. */
function DayCard({ day, open, onToggle }: { day: Day; open: ReadonlySet<number>; onToggle: (seq: number) => void }) {
  const { colors } = useTheme();
  return (
    <View>
      <GroupTitle>{day.title}</GroupTitle>
      <View style={[styles.card, { backgroundColor: colors.bg.surface }]}>
        {day.rows.map((row, at) => (
          <Entry key={row.seq} row={row} open={open.has(row.seq)} isFirst={at === 0} onToggle={() => onToggle(row.seq)} />
        ))}
      </View>
    </View>
  );
}

/** One entry: what happened, who did it and for what, in the core's words, and its time. It opens in place to everything the core gave. */
function Entry({ row, open, isFirst, onToggle }: { row: EntryRow; open: boolean; isFirst: boolean; onToggle: () => void }) {
  const { colors, isDark } = useTheme();
  const reduced = useReducedMotion();
  const [hovered, setHovered] = useState(false);
  const isFlagged = row.standing === "suspect" || row.standing === "failed";
  const checkTint = useToneTint(row.check ?? "plain");
  return (
    <View style={isFlagged ? { backgroundColor: colors.status.dangerSubtle } : null}>
      {/* the line over a row is the row's own, so a marked row's colour runs to the card's edge */}
      {isFirst ? null : <View style={[styles.hairline, { backgroundColor: colors.separator }]} />}
      <PressableScale
        onPress={onToggle}
        pressScale="pressLarge"
        accessibilityRole="button"
        accessibilityLabel={row.label}
        accessibilityHint={open ? COPY.entryHintOpen : COPY.entryHintClosed}
        accessibilityState={{ expanded: open }}
        onHoverIn={FINE_POINTER ? () => setHovered(true) : undefined}
        onHoverOut={FINE_POINTER ? () => setHovered(false) : undefined}
        style={[styles.row, INSET_RING]}
        containerStyle={hovered ? { backgroundColor: isDark ? colors.bg.surfaceRaised : colors.bg.muted } : undefined}
        testID={`unlock-log-entry-${row.seq}`}
      >
        <View style={[styles.disc, { backgroundColor: isFlagged ? colors.bg.surface : colors.bg.sunken }]}>
          <SymbolView
            name={isFlagged ? WARN : ENTRY_GLYPH[row.glyph]}
            size={20}
            weight="regular"
            tintColor={isFlagged ? colors.status.dangerText : colors.text.primary}
          />
        </View>
        <View style={styles.body}>
          <Text variant="footnote" color="secondary" style={styles.tabular}>
            {row.time}
          </Text>
          <Text variant="body">{row.what}</Text>
          <Text variant="subheadline" color="secondary">
            {row.who}
          </Text>
          {row.detail ? (
            <View style={styles.detail}>
              {row.check && row.check !== "plain" ? (
                <FirstLineGlyph name={toneGlyph(row.check)} tint={checkTint} line={typeScale.footnote.lineHeight} size={13} />
              ) : null}
              <Text variant="footnote" color={row.check === "problem" ? "danger" : "secondary"} style={styles.flex}>
                {row.detail}
              </Text>
            </View>
          ) : null}
          {row.suspect.length > 0 ? (
            <View style={styles.suspect}>
              <View style={styles.detail}>
                <FirstLineGlyph name={WARN} tint={colors.status.dangerText} line={typeScale["subheadline.strong"].lineHeight} size={13} />
                <Text variant="subheadline.strong" color="danger" style={styles.flex}>
                  {LOG_WORDS.suspect}
                </Text>
              </View>
              {row.suspect.map((reason) => (
                <Text key={reason} variant="footnote" color="danger">
                  {reason}
                </Text>
              ))}
            </View>
          ) : null}
        </View>
        <Chevron open={open} line={typeScale.footnote.lineHeight} />
      </PressableScale>
      {open ? (
        <Animated.View style={[styles.entryFacts, appearStyle(reduced, 0, distance.micro)]}>
          <Facts facts={row.facts} />
        </Animated.View>
      ) : null}
    </View>
  );
}

/** The chevron turns as its row opens: `fast` on `out`, no overshoot; placed at once under Reduce Motion. */
function Chevron({ open, line }: { open: boolean; line: number }) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  const fontScale = useFontScale();
  return (
    <Animated.View
      style={[
        styles.chevron,
        // on the first line, at any text size
        { marginTop: Math.max(0, (line * fontScale - CHEVRON_BOX) / 2) },
        {
          transform: [{ rotate: open ? "180deg" : "0deg" }],
          transitionProperty: "transform",
          transitionDuration: reduced ? 0 : duration.fast,
          transitionTimingFunction: cssEase.out,
        },
      ]}
    >
      <SymbolView name={CHEVRON} size={13} weight="semibold" tintColor={colors.text.tertiary} />
    </Animated.View>
  );
}

/** Fields as a name and its lines, each whole. An id is set in a fixed-width face and can be selected; a long list folds until asked for. */
function Facts({ facts }: { facts: readonly Fact[] }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const stacked = useFontScale() >= STACK_AT;
  const [unfolded, setUnfolded] = useState<ReadonlySet<string>>(() => new Set());
  return (
    <View style={[styles.facts, { borderTopColor: colors.separator }]}>
      {facts.map((fact, at) => {
        const key = `${fact.label}-${at}`;
        const factLabel = fact.label;
        const factLines = fact.lines.join("; ");
        const factNote = fact.note ?? "";
        const showAllLabel = showAllLines(fact.lines.length);
        const isFolded = fact.lines.length > FOLD_AT && !unfolded.has(key);
        const lines = isFolded ? fact.lines.slice(0, FOLD_AT) : fact.lines;
        return (
          <View key={key} style={[styles.fact, stacked && styles.factStacked]}>
            <View
              style={[styles.factWords, stacked && styles.factStacked]}
              accessible
              accessibilityLabel={fact.note ? t`${factLabel}: ${factLines}. ${factNote}` : t`${factLabel}: ${factLines}`}
            >
              <Text variant="footnote" color="tertiary" style={stacked ? null : styles.factLabel}>
                {fact.label}
              </Text>
              <View style={styles.factValue}>
                {lines.map((line, n) => (
                  // a field's lines keep their order, and two may read the same: the place is the key
                  <Text key={n} variant={fact.isCode ? "mono.small" : "footnote"} selectable style={styles.tabular}>
                    {line}
                  </Text>
                ))}
                {fact.note ? (
                  <Text variant="caption" color="tertiary">
                    {fact.note}
                  </Text>
                ) : null}
              </View>
            </View>
            {isFolded ? (
              <View style={stacked ? null : styles.factMore}>
                <TextAction
                  label={showAllLines(fact.lines.length)}
                  name={t`${factLabel}: ${showAllLabel}`}
                  onPress={() => setUnfolded((before) => new Set(before).add(key))}
                  hint={COPY.foldHint}
                  under
                />
              </View>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

const CHEVRON_BOX = 16;
/** Where a row's words start: its padding, the plate (Settings' 40 pt one, so a log entry's icon is the size of every row's), the gap. The hairlines and an opened entry's fields start there too. */
const DISC = 40;
const WORDS_INSET = 16 + DISC + 12;
const FACT_LABEL = 104;

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  offscreen: { position: "absolute", width: 1, height: 1, opacity: 0 },
  tabular: { fontVariant: ["tabular-nums"] },
  // Settings' lede: the page's first words, on the cards' 16 pt inset
  lede: NOTE,
  section: { marginTop: 24 },
  card: { borderRadius: radius.card, borderCurve: "continuous", overflow: "hidden" },
  state: { paddingHorizontal: 16, paddingVertical: 16, gap: 4 },
  stateWords: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  stateMark: { width: 20, height: 20, alignItems: "center", justifyContent: "center" },
  // under the words, on their edge (the mark and its gap)
  stateAction: { marginStart: 32 },
  flag: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 16, paddingVertical: 6, minHeight: 52 },
  flagStacked: { flexDirection: "column", alignItems: "stretch", gap: 0, paddingTop: 12 },
  flagWords: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "flex-start", gap: 8 },
  checks: { flexDirection: "row", alignItems: "flex-start", gap: 12, paddingHorizontal: 16, paddingVertical: 14 },
  lines: { flex: 1, minWidth: 0, gap: 8 },
  line: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  // a failed check sits in a red band of its own, its words kept on the other lines' edge
  lineProblem: { borderRadius: radius.tile, borderCurve: "continuous", paddingVertical: 8, paddingHorizontal: 10, marginHorizontal: -10 },
  checkFacts: { paddingHorizontal: 16, paddingBottom: 12 },
  fork: { paddingHorizontal: 16, paddingTop: 12, gap: 8, borderTopWidth: StyleSheet.hairlineWidth },
  forkAside: { paddingTop: 4, paddingBottom: 12, borderTopWidth: StyleSheet.hairlineWidth },
  none: { height: 0 },
  unreachable: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  foot: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    minHeight: 52,
    paddingHorizontal: 16,
    paddingVertical: 4,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  footStacked: { flexDirection: "column", alignItems: "stretch", gap: 0, paddingTop: 12 },
  footWords: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "flex-start", gap: 8 },
  hairline: { height: StyleSheet.hairlineWidth, marginStart: WORDS_INSET },
  row: { flexDirection: "row", alignItems: "flex-start", gap: 12, minHeight: 52, paddingHorizontal: 16, paddingVertical: 12 },
  // Settings' 40 pt plate, at the top of the row beside the time and what happened: the same size as every list row's
  disc: { width: DISC, height: DISC, borderRadius: radius.tile, borderCurve: "continuous", alignItems: "center", justifyContent: "center" },
  body: { flex: 1, minWidth: 0, gap: 2 },
  detail: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  suspect: { gap: 2, marginTop: 4 },
  chevron: { width: CHEVRON_BOX, height: CHEVRON_BOX, alignItems: "center", justifyContent: "center" },
  entryFacts: { paddingStart: WORDS_INSET, paddingEnd: 16, paddingBottom: 12 },
  facts: { borderTopWidth: StyleSheet.hairlineWidth },
  fact: { paddingVertical: 8 },
  factWords: { flexDirection: "row", alignItems: "flex-start", gap: 12 },
  factStacked: { flexDirection: "column", gap: 2 },
  factLabel: { width: FACT_LABEL },
  factValue: { flex: 1, minWidth: 0, gap: 4 },
  factMore: { marginStart: FACT_LABEL + 12 },
  older: { marginTop: 24 },
});
