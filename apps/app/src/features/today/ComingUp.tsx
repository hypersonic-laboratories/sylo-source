/**
 * ComingUp: the next six days, a few lines each, so today never hides tomorrow. Your calendar and
 * what Sylo has dated (a refund due, a reminder it promised, a time it keeps clear), by day.
 *
 *   Tomorrow · Sunday
 *     8 AM      ☾  Run with Sam             I keep Sunday mornings clear
 *   Tue, Oct 6
 *     9 AM      ▍  Team call                Arbour Studio · Calendar
 *     3:30 PM   ▍  Dental cleaning          Bloor Dental · Calendar
 *
 * Each line opens its thing in Things or its page in Mepedia. Static (a list you read). A day's lines
 * sit 16 apart and the days 32 (a group's gap at least twice its rows'); the time reads on
 * the title's baseline and the mark on its first line, at every text size (columns.ts).
 */

import { t } from "@lingui/core/macro";
import { type Href, router } from "expo-router";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { unbroken } from "@/features/chat/cards/parts";
import { routineHref } from "@/features/routines/model";
import { clock, date, weekday } from "@/features/things/time";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";

import type { AgendaItem } from "./agenda";
import { AGENDA_GLYPH, lineMiddle, MARK_GAP, MARK_W, useTimeColumn } from "./columns";

/** A line's padding over and under its words (lines sit 16 apart), and a day's extra room above it. */
const LINE_PAD = 8;
const DAY_GAP = 24;
/** The glyph's box, and the bar beside your calendar's events. */
const GLYPH = 12;
const BAR = 18;

export function ComingUp({ days, now }: { days: { day: number; items: AgendaItem[] }[]; now: number }) {
  useLanguageUpdates();
  return (
    <View style={styles.days}>
      {days.map((d) => (
        <View key={d.day}>
          <Text variant="subheadline.strong" accessibilityRole="header" style={styles.day}>
            {dayName(d.day, now)}
          </Text>
          {d.items.map((a) => (
            <Line key={`${a.id}-${d.day}`} item={a} />
          ))}
        </View>
      ))}
    </View>
  );
}

/** "Tomorrow · Sunday", then "Tue, Oct 6". */
function dayName(day: number, now: number): string {
  const tomorrow = new Date(now);
  tomorrow.setDate(tomorrow.getDate() + 1);
  if (new Date(day).toDateString() !== tomorrow.toDateString()) return date(day, now);
  const weekdayName = weekday(day);
  return t`Tomorrow · ${weekdayName}`;
}

function Line({ item }: { item: AgendaItem }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const { width: timeW, stacked, fontScale } = useTimeColumn();
  const href = item.thingId ? (`/things/${item.thingId}` as Href) : item.pageId ? (`/mepedia/${item.pageId}` as Href) : null;
  // a routine opens its page; anything else its thing in Things or its page in Mepedia
  const { routineId } = item;
  const press = routineId ? () => router.navigate(routineHref(routineId)) : href ? () => router.navigate(href) : undefined;
  const hint = item.routineId ? t`Opens the routine` : href ? (item.thingId ? t`Opens it in Tasks` : t`Opens its page in Mepedia`) : undefined;
  const time = item.allDay ? t`All day` : clock(item.at);
  const sub = item.note ?? [item.where, item.from === "calendar" ? t`Calendar` : null].filter(Boolean).join(" · ");
  const title = item.title;
  const glyph = AGENDA_GLYPH[item.kind];
  // the mark sits level with the first line: the title's, or the time's once it has moved into the line
  const middle = lineMiddle(stacked ? "footnote" : "subheadline", fontScale);
  return (
    <PressableScale
      onPress={press}
      disabled={!press}
      pressScale="pressLarge"
      accessibilityLabel={t`${time}. ${title}. ${sub}`}
      accessibilityHint={hint}
      style={styles.line}
    >
      {stacked ? null : (
        <Text variant="footnote" color="secondary" style={[styles.tabular, { width: timeW }]}>
          {time}
        </Text>
      )}
      <View style={[styles.mark, { paddingTop: Math.max(0, middle - (glyph ? GLYPH : BAR) / 2) }]}>
        {glyph ? (
          <SymbolView
            name={{ ios: glyph.ios, android: glyph.material, web: glyph.material } as SymbolViewProps["name"]}
            size={GLYPH}
            weight="semibold"
            tintColor={colors.text.tertiary}
          />
        ) : (
          <View style={[styles.bar, { backgroundColor: item.from === "calendar" ? colors.accent.solid : colors.text.tertiary }]} />
        )}
      </View>
      <View style={styles.body}>
        {stacked ? (
          <Text variant="footnote" color="secondary" style={styles.tabular}>
            {time}
          </Text>
        ) : null}
        <Text variant="subheadline">{item.title}</Text>
        {sub ? (
          // a note never leaves its last word alone ("…I check every 6 / hours")
          <Text variant="footnote" color="tertiary" lineBreakStrategyIOS="push-out">
            {unbroken(sub, true)}
          </Text>
        ) : null}
      </View>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  days: { gap: DAY_GAP },
  day: { marginBottom: 2 },
  // baseline: the time reads on the title's first line
  line: { flexDirection: "row", alignItems: "baseline", paddingVertical: LINE_PAD },
  mark: { width: MARK_W, alignSelf: "flex-start", alignItems: "center", marginEnd: MARK_GAP },
  bar: { width: 4, height: BAR, borderRadius: 2 },
  body: { flex: 1, minWidth: 0, gap: 2 },
  tabular: { fontVariant: ["tabular-nums"] },
});
