/**
 * DayTimeline: today from midnight to midnight on one rail. A little of the past (the last two
 * receipts; the rest one tap away), the present at a blue Now line, and what's left of the day.
 *
 *      ⌃ 5 more earlier today
 *   8:04 AM  (✓)  Checked canada.ca              receipts: Sylo's checks and errands, done
 *                 Maya’s passport renewal · In progress
 *   9:23 AM  (✓)  Found 2 morning slots at Bloor Dental
 *                 Dentist, a morning next week · 1 step  (B)
 *   ─ 9:41 AM ───────────────────────────────    now, in your blue
 *    Now     (◠)  Reading reviews of Casa Lume     what Sylo is on (a still arc: no spinner on a page)
 *                 Dinner for four
 *   12 PM    ( )  Check aircanada.com              what's left: Sylo's next looks…
 *                 Air Canada refund
 *   3:30 PM   ▍   Dental cleaning                  …and your calendar, a blue bar (blue is you)
 *                 3:30–4:30 PM · Bloor Dental
 *
 * Every row opens its thing in Things or its page in Mepedia.
 * Static: a day is read, not watched (no entrance motion on a tab); the Now line
 * moves by the minute with the clock. Opening the earlier rows is a reflow on `settle`.
 *
 * The rail runs from the first mark to the last, never past either: one hairline under the whole day
 * (so it stays whole while rows open, close and settle), and the first and last items cover it in the
 * canvas outside their mark's middle (computed from the type, so it holds at every text size, and it
 * moves with its row). The cover sits outside the swipe, so a swiped row slides over a still rail.
 * Every change after the day is on screen moves as Things does (motion.ts): opening or closing the
 * earlier rows, a check you ran with Check now (it runs under Now, then lands as a receipt), the clock
 * moving a look into the past. Leaving rows go first, the rest settle, new rows arrive once the gap has
 * opened, so no two lines ever overlap; what's there when the tab appears sits still.
 */

import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type Href, router } from "expo-router";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { LayoutAnimationConfig } from "react-native-reanimated";
import { radius, type TypeToken, useTheme } from "@/design";
import { unbroken } from "@/features/chat/cards/parts";
import { useListMotion } from "@/features/things/motion";
import { ThingMark } from "@/features/things/ThingMark";
import { clock, stamp } from "@/features/things/time";
import { useLanguageUpdates } from "@/i18n/Provider";
import { DiscStack, PressableScale, type SwipeAction, SwipeGroup, SwipeRow, Text } from "@/ui";
import type { AgendaItem } from "./agenda";
import { AGENDA_GLYPH, DISC, lineMiddle, MARK_GAP, MARK_PAD, MARK_W, ROW_PAD, useTimeColumn } from "./columns";
import type { Day, DayRow } from "./day";
import { useDayEdits } from "./edits";
import { momentHint, openMoment } from "./live";
import type { MomentMark } from "./live-day";
import { ahead } from "./words";

/** Receipts shown above Now before "N more earlier today". */
const TAIL = 2;
/** The chevron on "N more earlier today", and the box most marks sit in (a calendar event's bar is taller). */
const CHEVRON = 11;
const MARK = 16;
const BAR = 20;
/** A site disc with its 1.5 pt ring each side. */
const DISC_BOX = DISC + 3;
/** The Now line: its pill's height and the room over and under it. */
const NOW_PILL = 22;
const NOW_V = 8;

export function DayTimeline({
  day,
  now,
  calendar,
  showEarlier = false,
  devSwipe,
  devEarlier = false,
}: {
  day: Day;
  now: number;
  /** Your calendar: read, couldn't be read, or none connected (a signed-in build's: the day is only your Sylo's). */
  calendar: "read" | "unread" | "none";
  showEarlier?: boolean;
  /** Dev: a scripted swipe on the first row that has actions. */
  devSwipe?: "open" | "open-end" | "arm" | "perform" | "perform-end";
  /** Dev: open the earlier rows as a tap does, then close them again (the reflow, filmed). */
  devEarlier?: boolean;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const motion = useListMotion();
  const { width: timeW, fontScale } = useTimeColumn();
  const [allEarlier, setAllEarlier] = useState(showEarlier);
  const hiddenEarlier = Math.max(0, day.earlier.length - TAIL);
  const earlierMore = plural(hiddenEarlier, { one: "# more earlier today", other: "# more earlier today" });
  const earlier = allEarlier ? day.earlier : day.earlier.slice(-TAIL);
  // an event that's on right now sits with what Sylo is doing, under the Now line
  const ongoing = day.later.filter((r) => r.kind === "agenda" && r.at <= now);
  const later = day.later.filter((r) => !(r.kind === "agenda" && r.at <= now));
  const live = [...ongoing, ...day.now];
  const firstWithActions =
    __DEV__ && devSwipe ? later.find((r) => (r.kind === "look" && !r.done) || (r.kind === "agenda" && r.item.kind === "reminder"))?.id : undefined;
  useEffect(() => {
    if (!__DEV__ || !devEarlier) return;
    const timers = [setTimeout(() => setAllEarlier(true), 2500), setTimeout(() => setAllEarlier(false), 6000)];
    return () => timers.forEach(clearTimeout);
  }, [devEarlier]);
  const reflow = motion.settle;
  // the rail's ends: the first item covers it above its mark, the last item with a mark below its own
  const startAt: "more" | "earlier" | "now" = hiddenEarlier ? "more" : earlier.length ? "earlier" : "now";
  const endAt: "later" | "live" | "now" = later.length ? "later" : live.length ? "live" : "now";
  const moreMiddle = ROW_PAD + lineMiddle("footnote", fontScale);

  return (
    <View>
      {day.allDay.length ? (
        <View style={styles.allDay}>
          {day.allDay.map((a) => (
            <AllDay key={a.id} item={a} />
          ))}
        </View>
      ) : null}

      <SwipeGroup>
        {/* the clip keeps the last item's cover inside the day */}
        <View style={styles.track}>
          <LayoutAnimationConfig skipEntering>
            <View pointerEvents="none" style={[styles.rail, { start: timeW + MARK_W / 2 - RAIL / 2, backgroundColor: colors.border.subtle }]} />
            {hiddenEarlier ? (
              <View>
                <RailEnd x={timeW} middle={moreMiddle} start />
                <PressableScale
                  onPress={() => setAllEarlier(!allEarlier)}
                  pressScale="pressLarge"
                  accessibilityRole="button"
                  accessibilityState={{ expanded: allEarlier }}
                  accessibilityLabel={allEarlier ? t`Show less of earlier today` : earlierMore}
                  style={styles.more}
                >
                  <View style={{ width: timeW }} />
                  <View style={styles.markCol}>
                    <View style={[styles.markPad, { marginTop: moreMiddle - ROW_PAD - CHEVRON / 2 - MARK_PAD, backgroundColor: colors.bg.canvas }]}>
                      <SymbolView
                        name={{
                          ios: allEarlier ? "chevron.down" : "chevron.up",
                          android: allEarlier ? "expand_more" : "expand_less",
                          web: allEarlier ? "expand_more" : "expand_less",
                        }}
                        size={CHEVRON}
                        weight="semibold"
                        tintColor={colors.text.tertiary}
                      />
                    </View>
                  </View>
                  <Text variant="footnote" style={[styles.flex, { color: colors.text.link }]}>
                    {allEarlier ? "Show less" : earlierMore}
                  </Text>
                </PressableScale>
              </View>
            ) : null}

            {earlier.map((r, i) => (
              <Animated.View key={r.id} layout={reflow} entering={motion.enter} exiting={motion.exit}>
                <Row row={r} now={now} past start={startAt === "earlier" && i === 0} />
              </Animated.View>
            ))}

            <Animated.View layout={reflow}>
              <View>
                <RailEnd x={timeW} middle={NOW_V + NOW_PILL / 2} start={startAt === "now"} end={endAt === "now"} />
                <NowLine now={now} timeW={timeW} />
              </View>
              {live.length ? (
                // "Now" once, on the first row: what's running is all now
                live.map((r, i) => (
                  <Animated.View key={r.id} layout={reflow} entering={motion.enter} exiting={motion.exit}>
                    <Row row={r} now={now} live first={i === 0} end={endAt === "live" && i === live.length - 1} />
                  </Animated.View>
                ))
              ) : (
                <Animated.View key="nothing-running" layout={reflow} entering={motion.enter} exiting={motion.exit} style={styles.idleRow}>
                  <View style={{ width: timeW }} />
                  <View style={styles.markCol} />
                  <Text variant="footnote" color="tertiary" style={styles.flex}>
                    <Trans>Nothing running right now.</Trans>
                  </Text>
                </Animated.View>
              )}
              {later.map((r, i) => (
                <Animated.View key={r.id} layout={reflow} entering={motion.enter} exiting={motion.exit}>
                  <Row row={r} now={now} end={i === later.length - 1} dev={r.id === firstWithActions ? devSwipe : undefined} />
                </Animated.View>
              ))}
              {!later.length ? (
                <Animated.View key="nothing-later" layout={reflow} entering={motion.enter} exiting={motion.exit} style={styles.idleRow}>
                  <View style={{ width: timeW }} />
                  <View style={styles.markCol} />
                  <Text variant="footnote" color="tertiary" style={styles.flex}>
                    {calendar === "read"
                      ? "Nothing else today."
                      : calendar === "none"
                        ? "Nothing else from me today."
                        : "Nothing else from me today. I couldn’t read your calendar."}
                  </Text>
                </Animated.View>
              ) : null}
            </Animated.View>
          </LayoutAnimationConfig>
        </View>
      </SwipeGroup>
    </View>
  );
}

/** Where a row goes, and what a screen reader hears of it: its thing in Things, its page in Mepedia, or a moment's own place. */
function pressOf(row: DayRow): { run: () => void; hint: string } | null {
  if (row.kind === "moment") {
    const open = row.open;
    return open ? { run: () => openMoment(open), hint: momentHint(open) } : null;
  }
  if (row.kind === "agenda") {
    const href = row.item.thingId ? (`/things/${row.item.thingId}` as Href) : row.item.pageId ? (`/mepedia/${row.item.pageId}` as Href) : null;
    return href ? { run: () => router.navigate(href), hint: row.item.thingId ? t`Opens it in Tasks` : t`Opens its page in Mepedia` } : null;
  }
  const href = `/things/${row.thingId}` as Href;
  return { run: () => router.navigate(href), hint: t`Opens it in Tasks` };
}

type RowProps = {
  row: DayRow;
  now: number;
  past?: boolean;
  live?: boolean;
  first?: boolean;
  /** The rail starts at this row's mark (the first item), or ends at it (the last). */
  start?: boolean;
  end?: boolean;
  dev?: "open" | "open-end" | "arm" | "perform" | "perform-end";
};

function Row({ row, now, past = false, live = false, first = true, start = false, end = false, dev }: RowProps) {
  const { colors } = useTheme();
  const { width: timeW, stacked, fontScale } = useTimeColumn();
  const checking = useDayEdits((s) => row.kind === "look" && s.checking[row.thingId] !== undefined);
  const press = pressOf(row);
  const words = rowWords(row, now, live, past);
  const time = live && !first ? "" : words.time;
  // skipped, or a reminder you've done: still on the day, set aside (struck through, quieter)
  const aside = (row.kind === "look" && row.skipped) || (row.kind === "agenda" && row.done !== undefined);
  const timeStyle = [
    styles.tabular,
    { color: live ? colors.accent.text : past || aside ? colors.text.tertiary : colors.text.secondary, fontWeight: live ? "600" : "400" },
  ] as const;
  const { leading, trailing } = rowActions(row, checking);
  const actions = [leading, trailing].filter((a): a is SwipeAction => !!a);
  // the mark sits level with the first line: the title's, or the time's once it has moved into the row
  const title: TypeToken = row.kind === "agenda" ? "headline" : "subheadline";
  const middle = lineMiddle(stacked && time ? "footnote" : title, fontScale);
  const box = isBar(row) ? BAR : MARK;
  // the discs ride the sub line's first row when it wraps
  const discTop = Math.max(0, lineMiddle("footnote", fontScale) - DISC_BOX / 2);

  return (
    <View>
      <RailEnd x={timeW} middle={ROW_PAD + middle} start={start} end={end} />
      <SwipeRow leading={leading} trailing={trailing} enabled={actions.length > 0} dev={dev}>
        <PressableScale
          onPress={press?.run}
          disabled={!press}
          pressScale="pressLarge"
          accessibilityLabel={[words.time, words.title, words.sub, row.kind === "agenda" && !aside ? row.item.note : null].filter(Boolean).join(". ")}
          accessibilityHint={press?.hint}
          // the swipe's actions without the gesture (VoiceOver actions rotor, TalkBack's actions menu)
          accessibilityActions={actions.length ? actions.map((a) => ({ name: a.key, label: a.label })) : undefined}
          onAccessibilityAction={actions.length ? (e) => actions.find((a) => a.key === e.nativeEvent.actionName)?.run() : undefined}
          style={styles.row}
        >
          {/* the time sits on the title's baseline, whatever the title's size */}
          {stacked ? null : (
            <Text variant="footnote" style={[{ width: timeW }, ...timeStyle]}>
              {time}
            </Text>
          )}
          <View style={styles.markCol}>
            <View style={[styles.markPad, { marginTop: middle - box / 2 - MARK_PAD, backgroundColor: colors.bg.canvas }]}>
              <Mark row={row} past={past} />
            </View>
          </View>
          <View style={styles.body}>
            {stacked && time ? (
              <Text variant="footnote" style={[...timeStyle]}>
                {time}
              </Text>
            ) : null}
            <Text variant={title} style={[past || aside ? { color: aside ? colors.text.tertiary : colors.text.secondary } : null, aside && styles.struck]}>
              {words.title}
            </Text>
            {words.sub ? (
              <View style={styles.subRow}>
                <Text
                  variant="footnote"
                  color={past || aside ? "tertiary" : "secondary"}
                  lineBreakStrategyIOS="push-out"
                  style={[styles.shrink, styles.tabular]}
                >
                  {unbroken(words.sub, true)}
                </Text>
                {row.kind === "work" && row.sites.length ? (
                  <DiscStack domains={row.sites} size={DISC} ring={colors.bg.canvas} style={{ marginTop: discTop }} />
                ) : null}
              </View>
            ) : null}
            {row.kind === "agenda" && row.item.note && !past && !aside ? (
              <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out">
                {unbroken(row.item.note, true)}
              </Text>
            ) : null}
          </View>
        </PressableScale>
      </SwipeRow>
    </View>
  );
}

/**
 * Where the rail starts or ends: the canvas over it above the first mark's middle, or below the last
 * one's (to the day's foot, which clips it). Drawn after the rail, so it covers it; never on the mark.
 */
function RailEnd({ x, middle, start = false, end = false }: { x: number; middle: number; start?: boolean; end?: boolean }) {
  const { colors } = useTheme();
  const at = { start: x + MARK_W / 2 - COVER / 2, backgroundColor: colors.bg.canvas };
  return (
    <>
      {start ? <View pointerEvents="none" style={[styles.cover, at, { top: 0, height: middle }]} /> : null}
      {end ? <View pointerEvents="none" style={[styles.cover, at, { top: middle, bottom: -COVER_RUN }]} /> : null}
    </>
  );
}

/** Your calendar's events are a bar, not a glyph. */
function isBar(row: DayRow): boolean {
  return row.kind === "agenda" && row.done === undefined && !AGENDA_GLYPH[row.item.kind];
}

/**
 * What a swipe on a row does, one moment at a time (edits.ts). Only where there's a choice worth a
 * gesture: Sylo's next check (run it now, or skip this one) and Sylo's reminders (done, or an hour
 * later). Your calendar is yours to change in Calendar; receipts and running steps have nothing to undo.
 */
function rowActions(row: DayRow, checking: boolean): { leading?: SwipeAction; trailing?: SwipeAction } {
  const edits = useDayEdits.getState();
  if (row.kind === "look" && !row.done) {
    return {
      leading: checking
        ? undefined
        : {
            key: "checkNow",
            label: t`Check now`,
            icon: { ios: "arrow.clockwise", android: "refresh", web: "refresh" },
            tone: "you",
            run: () => edits.checkNow(row.thingId, `${row.label}: ${row.thing}`),
          },
      trailing: row.skipped
        ? { key: "unskip", label: t`Don’t skip`, icon: { ios: "arrow.uturn.backward", android: "undo", web: "undo" }, run: () => edits.unskip(row) }
        : { key: "skip", label: t`Skip`, icon: { ios: "forward.end", android: "skip_next", web: "skip_next" }, run: () => edits.skip(row) },
    };
  }
  if (row.kind === "agenda" && row.item.kind === "reminder" && row.item.from === "sylo") {
    return row.done !== undefined
      ? {
          leading: {
            key: "notDone",
            label: t`Not done`,
            icon: { ios: "arrow.uturn.backward", android: "undo", web: "undo" },
            run: () => edits.markNotDone(row),
          },
        }
      : {
          leading: { key: "done", label: t`Done`, icon: { ios: "checkmark", android: "check", web: "check" }, tone: "you", run: () => edits.markDone(row) },
          trailing: { key: "later", label: t`Later`, icon: { ios: "clock", android: "schedule", web: "schedule" }, run: () => edits.later(row) },
        };
  }
  return {};
}

function rowWords(row: DayRow, now: number, live: boolean, past: boolean): { time: string; title: string; sub: string } {
  switch (row.kind) {
    case "moment":
      // a moment that happened keeps its minutes (a log); one ahead is said as a time ahead ("6 PM")
      return { time: live ? t`Now` : past ? stamp(row.at) : clock(row.at), title: row.title, sub: row.sub ?? "" };
    case "look": {
      if (row.done) return { time: stamp(row.at), title: row.label, sub: [row.thing, row.found, row.asked ? t`You asked` : null].filter(Boolean).join(" · ") };
      const thing = row.thing;
      return { time: clock(row.at), title: ahead(row.label), sub: row.skipped ? t`Skipped · ${thing}` : row.thing };
    }
    case "work": {
      const steps = plural(row.steps, { one: "# step", other: "# steps" });
      return { time: stamp(row.at), title: row.label, sub: `${row.thing} · ${steps}` };
    }
    case "doing":
      return { time: t`Now`, title: row.label, sub: row.thing };
    case "agenda": {
      const a = row.item;
      if (row.done !== undefined) {
        const doneAt = clock(row.done);
        return { time: clock(a.at), title: a.title, sub: t`Done at ${doneAt}` };
      }
      // a span only when it has an end (the time column already says when a moment starts)
      const span = a.end ? `${clock(a.at)}–${clock(a.end)}` : null;
      const until = a.end ? clock(a.end) : "";
      const when = live && a.end ? t`Now, until ${until}` : span;
      const from = row.movedFrom !== undefined ? clock(row.movedFrom) : "";
      const moved = row.movedFrom !== undefined ? t`Moved from ${from}` : null;
      const sub = [when, moved, a.where, a.from === "calendar" ? t`Calendar` : null].filter(Boolean).join(" · ");
      return { time: live ? t`Now` : clock(a.at), title: a.title, sub };
    }
  }
}

/** A moment's mark: how a run ended (Things' own marks), a run going, or the glyph of what it is. */
const MOMENT_GLYPH: Partial<Record<MomentMark, { ios: string; material: string }>> = {
  routine: AGENDA_GLYPH.routine ?? undefined,
  note: { ios: "text.badge.plus", material: "note_add" },
  page: { ios: "doc.text", material: "description" },
  // Your Sylo's Stickers wears the same
  sticker: { ios: "seal", material: "kid_star" },
};

function Mark({ row, past }: { row: DayRow; past: boolean }) {
  const { colors } = useTheme();
  if (row.kind === "moment") {
    const g = MOMENT_GLYPH[row.mark];
    if (!g) return <ThingMark state={row.mark as "done" | "stopped" | "failed" | "ended" | "on"} size={MARK} />;
    return (
      <View style={styles.glyph}>
        <SymbolView
          name={{ ios: g.ios, android: g.material, web: g.material } as SymbolViewProps["name"]}
          size={13}
          weight="semibold"
          tintColor={past ? colors.text.tertiary : colors.text.secondary}
        />
      </View>
    );
  }
  if (row.kind === "look")
    return row.done ? (
      <ThingMark state="done" size={MARK} />
    ) : (
      <View style={[styles.ring, { borderColor: colors.text.tertiary, opacity: row.skipped ? 0.45 : 1 }]} />
    );
  if (row.kind === "agenda" && row.done !== undefined) return <ThingMark state="done" size={MARK} />;
  if (row.kind === "work") return <ThingMark state="done" size={MARK} />;
  if (row.kind === "doing") return <ThingMark state="on" size={MARK} />;
  const g = AGENDA_GLYPH[row.item.kind];
  // your calendar: a bar in your blue; Sylo's reminders and dates: their glyph
  if (!g)
    return (
      <View style={[styles.bar, { backgroundColor: row.item.from === "calendar" ? colors.accent.solid : colors.text.tertiary, opacity: past ? 0.5 : 1 }]} />
    );
  return (
    <View style={styles.glyph}>
      <SymbolView
        name={{ ios: g.ios, android: g.material, web: g.material } as SymbolViewProps["name"]}
        size={13}
        weight="semibold"
        tintColor={colors.text.tertiary}
      />
    </View>
  );
}

/** The present: a hairline in your blue across the day, the time in a pill on the time column. */
function NowLine({ now, timeW }: { now: number; timeW: number }) {
  const { colors } = useTheme();
  const clockNow = stamp(now);
  const nowLabel = t`Now, ${clockNow}`;
  return (
    <View style={styles.now} accessible accessibilityRole="text" accessibilityLabel={nowLabel}>
      {/* your bubble's own blue and white (5.1:1 light, 4.8:1 dark) */}
      <View style={[styles.nowPill, { minWidth: Math.max(timeW, 66) - 6, backgroundColor: colors.bubble.meBg }]}>
        <Text variant="caption.strong" numberOfLines={1} maxFontSizeMultiplier={1.3} style={[styles.tabular, { color: colors.bubble.meText }]}>
          {stamp(now)}
        </Text>
      </View>
      <View style={[styles.nowLine, { backgroundColor: colors.accent.solid }]} />
    </View>
  );
}

/** A day-long item (a due date, a trip day): a chip above the rail. */
function AllDay({ item }: { item: AgendaItem }) {
  const { colors } = useTheme();
  const title = item.title;
  const note = item.note ?? "";
  const href = item.thingId ? (`/things/${item.thingId}` as Href) : item.pageId ? (`/mepedia/${item.pageId}` as Href) : null;
  return (
    <PressableScale
      onPress={href ? () => router.navigate(href) : undefined}
      disabled={!href}
      pressScale="pressSmall"
      accessibilityLabel={t`All day: ${title}. ${note}`}
      style={[styles.chip, { backgroundColor: colors.bg.sunken }]}
    >
      <SymbolView
        name={{
          ios: item.kind === "due" ? "flag.fill" : "calendar",
          android: item.kind === "due" ? "flag" : "event",
          web: item.kind === "due" ? "flag" : "event",
        }}
        size={12}
        weight="semibold"
        tintColor={colors.text.secondary}
      />
      <Text variant="footnote" style={styles.chipText}>
        {item.title}
      </Text>
      <Text variant="footnote" color="tertiary">
        <Trans>All day</Trans>
      </Text>
    </PressableScale>
  );
}

/** The rail's width; the cover at its ends is a little wider, so no edge of it shows. */
const RAIL = 1.5;
const COVER = RAIL + 2;
/** How far past the last mark the cover reaches (the track clips it at the day's foot). */
const COVER_RUN = 4000;

const styles = StyleSheet.create({
  allDay: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 12 },
  chip: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 32, paddingHorizontal: 12, borderRadius: radius.full, borderCurve: "continuous" },
  chipText: { fontWeight: "600" },
  more: { flexDirection: "row", alignItems: "flex-start", paddingVertical: ROW_PAD },
  // baseline: the time column reads on the title's first line (footnote beside headline or subheadline)
  row: { flexDirection: "row", alignItems: "baseline", paddingVertical: ROW_PAD },
  idleRow: { flexDirection: "row", alignItems: "flex-start", paddingVertical: ROW_PAD },
  markCol: { width: MARK_W, alignSelf: "flex-start", alignItems: "center", marginEnd: MARK_GAP },
  body: { flex: 1, minWidth: 0, gap: 2 },
  subRow: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  flex: { flex: 1, minWidth: 0 },
  // the discs follow the words, not the row's end
  shrink: { flexShrink: 1 },
  struck: { textDecorationLine: "line-through" },
  ring: { width: 12, height: 12, borderRadius: 6, borderWidth: 1.5, marginVertical: 2 },
  glyph: { width: MARK, height: MARK, alignItems: "center", justifyContent: "center" },
  markPad: { paddingVertical: MARK_PAD, alignItems: "center" },
  track: { overflow: "hidden" },
  // through the mark column's middle (its start follows the time column), the whole day long
  rail: { position: "absolute", top: 0, bottom: 0, width: RAIL },
  cover: { position: "absolute", width: COVER },
  bar: { width: 4, height: BAR, borderRadius: 2 },
  now: { flexDirection: "row", alignItems: "center", marginVertical: NOW_V },
  nowPill: { minHeight: NOW_PILL, borderRadius: radius.full, borderCurve: "continuous", alignItems: "center", justifyContent: "center", paddingHorizontal: 8 },
  nowLine: { flex: 1, height: 1.5, borderRadius: 1, marginStart: 6 },
  tabular: { fontVariant: ["tabular-nums"] },
});
