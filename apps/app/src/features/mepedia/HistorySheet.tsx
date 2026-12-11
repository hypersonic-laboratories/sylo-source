/**
 * A page's History, opened: a sheet over the page, the page behind it blurred (@/ui/DetailSheet), drawn as the Tasks timeline is:
 * a thin thread down the leading edge with a ringed dot for each change, the change in a sentence, and under it who made it and when, the
 * days labelled in small capitals. Nothing in it is a button: a sentence is shown whole, never behind a tap.
 *
 *   History
 *   7 changes
 *   ──────────────────────────────────────
 *   TODAY
 *   ○  Noted “She works at Mercy Hospital”
 *   │  Max · 2:14 PM
 *   ○  Added “Likes oat milk”
 *   │  Evan · 9:02 AM
 *   YESTERDAY
 *   ○  Created the article from the notes
 *      Max · 6:40 PM
 *
 * Worked out from what the page holds (./history): a forgotten fact is not in it, and the article's earlier versions are not kept, which the
 * line under the list says. With nothing to list, one quiet line says what will appear.
 */

import { plural, t } from "@lingui/core/macro";
import { SymbolView } from "expo-symbols";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { duration, ms, radius, space, typeScale, useTheme } from "@/design";
import { useFirstLine } from "@/features/chat/cards/parts";
import { useLanguageUpdates } from "@/i18n/Provider";
import { DetailSheet, Text } from "@/ui";
import { stamp } from "../things/time";
import { type HistoryEntry, historyDays } from "./history";
import { ago } from "./words";

/** The ringed dot of a change, as the Tasks timeline's rail draws it. */
const RING = 12;
/** The empty state's glyph disc. */
const DISC = 48;

export const HISTORY_WORDS = {
  get title() {
    return t`History`;
  },
  get none() {
    return t`Nothing has changed yet`;
  },
  get noneLine() {
    return t`When a fact is noted or the article is written, it is listed here.`;
  },
  get kept() {
    return t`Earlier versions of the article aren’t kept.`;
  },
};

export function changeCount(n: number): string {
  return plural(n, { one: "# change", other: "# changes" });
}

export function HistorySheet({ entries, now, onClose }: { entries: readonly HistoryEntry[]; now: number; onClose: () => void }) {
  useLanguageUpdates();
  const [leaving, setLeaving] = useState(false);
  const close = () => {
    setLeaving(true);
    setTimeout(onClose, ms(duration.quick));
  };
  return (
    <DetailSheet label={HISTORY_WORDS.title} docks leaving={leaving} onDismiss={close} header={<Heading count={entries.length} />}>
      {entries.length === 0 ? <Empty /> : <Timeline entries={entries} now={now} />}
    </DetailSheet>
  );
}

function Heading({ count }: { count: number }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.head, { borderBottomColor: colors.separator }]}>
      <Text variant="title.3" accessibilityRole="header">
        {HISTORY_WORDS.title}
      </Text>
      {count > 0 ? (
        <Text variant="subheadline" color="secondary">
          {changeCount(count)}
        </Text>
      ) : null}
    </View>
  );
}

function Timeline({ entries, now }: { entries: readonly HistoryEntry[]; now: number }) {
  const { colors } = useTheme();
  const { days, more } = historyDays(entries, now);
  const shown = days.reduce((n, group) => n + group.entries.length, 0);
  let at = 0;
  return (
    <View>
      {days.map((group, d) => (
        <View key={group.day}>
          <Day day={group.day} thread={d > 0} />
          {group.entries.map((entry) => (
            <Row key={entry.id} entry={entry} now={now} thread={++at < shown} />
          ))}
        </View>
      ))}
      <View style={[styles.rule, { backgroundColor: colors.separator }]} />
      <Text variant="footnote" color="tertiary">
        {more > 0
          ? `${plural(more, { one: "# older change is not shown.", other: "# older changes are not shown." })} ${HISTORY_WORDS.kept}`
          : HISTORY_WORDS.kept}
      </Text>
    </View>
  );
}

/** A day's label, in the text column: the thread runs past it, so it is one line from the first change to the last. */
function Day({ day, thread }: { day: string; thread: boolean }) {
  const { colors } = useTheme();
  return (
    <View style={styles.row}>
      <View style={styles.markCol}>{thread ? <View style={[styles.threadDay, { backgroundColor: colors.border.default }]} /> : null}</View>
      <Text variant="footnote" color="tertiary" accessibilityRole="header" style={styles.day}>
        {day}
      </Text>
    </View>
  );
}

function Row({ entry, now, thread }: { entry: HistoryEntry; now: number; thread: boolean }) {
  const { colors } = useTheme();
  const top = useFirstLine(typeScale.callout.lineHeight, RING);
  return (
    <View style={styles.row} accessible accessibilityLabel={`${entry.what}. ${entry.actor}, ${ago(entry.at, now)}`}>
      <View style={[styles.markCol, { paddingTop: top }]}>
        <View style={[styles.ring, { borderColor: colors.border.strong, backgroundColor: colors.bg.surfaceRaised }]} />
        {thread ? <View style={[styles.thread, { backgroundColor: colors.border.default }]} /> : null}
      </View>
      <View style={[styles.body, thread ? styles.bodyGap : null]}>
        <Text variant="callout" lineBreakStrategyIOS="push-out">
          {entry.what}
        </Text>
        <Text variant="footnote" color="tertiary" style={styles.tabular}>
          <Text variant="footnote" color="secondary" style={styles.actor}>
            {entry.actor}
          </Text>
          {` · ${stamp(entry.at)}`}
        </Text>
      </View>
    </View>
  );
}

function Empty() {
  const { colors } = useTheme();
  return (
    <View style={styles.empty} accessibilityLiveRegion="polite">
      <View style={[styles.disc, { backgroundColor: colors.bg.sheetWell }]} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <SymbolView name={{ ios: "clock.arrow.circlepath", android: "history", web: "history" }} size={22} weight="regular" tintColor={colors.text.secondary} />
      </View>
      <Text variant="headline" align="center">
        {HISTORY_WORDS.none}
      </Text>
      <Text variant="subheadline" color="secondary" align="center">
        {HISTORY_WORDS.noneLine}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  head: { gap: space[2], paddingBottom: space[12], borderBottomWidth: StyleSheet.hairlineWidth },
  day: { flex: 1, paddingBottom: space[12], letterSpacing: 0.8, textTransform: "uppercase", fontWeight: "600" },
  row: { flexDirection: "row", gap: space[14] },
  markCol: { width: RING, alignItems: "center" },
  ring: { width: RING, height: RING, borderRadius: RING / 2, borderWidth: 2 },
  // height 0 and grow: it fills the row's height, whatever the sentence's length
  threadDay: { width: 1.5, height: 0, flexGrow: 1, borderRadius: 1 },
  thread: { width: 1.5, height: 0, flexGrow: 1, marginTop: space[4], marginBottom: -1, borderRadius: 1 },
  body: { flex: 1, minWidth: 0, gap: space[2] },
  bodyGap: { paddingBottom: space[20] },
  actor: { fontWeight: "500" },
  tabular: { fontVariant: ["tabular-nums"] },
  rule: { height: StyleSheet.hairlineWidth, marginTop: space[20], marginBottom: space[12] },
  empty: { alignItems: "center", gap: space[8], paddingVertical: space[24], paddingHorizontal: space[8] },
  disc: { width: DISC, height: DISC, borderRadius: radius.full, alignItems: "center", justifyContent: "center", marginBottom: space[4] },
});
