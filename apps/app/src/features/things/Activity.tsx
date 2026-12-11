/**
 * Activity: what Sylo did for a task, newest first, as a timeline: a thin thread down the leading edge with a
 * mark on it for each entry, the entry's title, a few lines of what it found, and when. The marks are the Work Ledger's StepMark (a step in
 * progress is the still running arc, never a spinner here: nothing is running in front of you), the title is the step, the lines under it are
 * what it found or said (or, for a step with sub-actions, the chain of them: "Opened tap.pt → Filled Toronto to Lisbon"), the site is a
 * letter disc, and the time is under them. A long watch sums up its older looks in one line. The record ends where the task began: "Added
 * <title>", with what you asked, in your own words, under it. The rail is the app's one (@/ui/Timeline), the same as a task's steps.
 *
 * Static: a timeline is read, not watched (no entrance motion; the page is pushed by the native stack). Only your own act moves it: Stop
 * watching or Mark done lands your step at the top (and Undo takes it back) as the list moves a task (motion.ts), inside the page's
 * LayoutAnimationConfig.
 *
 * At every text size the mark sits level with the title's first line; from xxxLarge the site's disc moves under the title, so a title wraps
 * between words instead of breaking inside one beside a disc that grew too.
 */
import { t } from "@lingui/core/macro";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";

import { typeScale } from "@/design";
import { StepMark } from "@/fx";
import { useLanguageUpdates } from "@/i18n/Provider";
import { LetterDisc, QuietMark, Text, TIMELINE_MARK, TimelineRow, useFirstLine } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";
import type { Entry } from "./derive";
import { useListMotion } from "./motion";
import { STACK_AT } from "./row-layout";
import { moment, stamp, timelineDay } from "./time";

/** A site's disc: 16, the inline step of the scale, as the Work Ledger's steps. */
const DISC = 16;
/** Between one entry and the next. */
const STEP_GAP = 26;

export function Activity({ entries, now }: { entries: Entry[]; now: number }) {
  useLanguageUpdates();
  const motion = useListMotion();
  const reflow = motion.settle;
  return (
    <View>
      {entries.map((e, i) => {
        // a day's label leads its first entry (the entries are newest first, so it is the day's latest)
        const prev = entries[i - 1];
        const day = e.kind === "step" ? timelineDay(e.at, now) : null;
        const heads = day !== null && (prev === undefined || prev.kind !== "step" || timelineDay(prev.at, now) !== day);
        return (
          <Animated.View key={e.id} layout={reflow} entering={motion.enter} exiting={motion.exit}>
            {heads ? (
              <Text variant="footnote" color="tertiary" accessibilityRole="header" style={[styles.day, i > 0 ? styles.dayLater : null]}>
                {day}
              </Text>
            ) : null}
            <Item entry={e} now={now} thread={i < entries.length - 1} gap={i < entries.length - 1} />
          </Animated.View>
        );
      })}
    </View>
  );
}

function Item({ entry, now, thread, gap }: { entry: Entry; now: number; thread: boolean; gap: boolean }) {
  useLanguageUpdates();
  const stacked = useFontScale() > STACK_AT;
  const discTop = useFirstLine(typeScale.subheadline.lineHeight, DISC);
  const last = !thread;
  if (entry.kind === "earlier") {
    return (
      <View accessible accessibilityLabel={entry.text}>
        <TimelineRow mark={<QuietMark dotted />} lineHeight={typeScale.subheadline.lineHeight} last={last} gap={gap ? STEP_GAP : 0}>
          <Text variant="subheadline" color="tertiary">
            {entry.text}
          </Text>
        </TimelineRow>
      </View>
    );
  }
  const running = entry.state === "running";
  const when = running ? "" : (moment(entry.at, now) ?? "");
  const label = entry.label;
  const said = running
    ? t`In progress: ${label}`
    : entry.state === "done"
      ? t`Done: ${label}, ${when}`
      : entry.state === "failed"
        ? t`Failed: ${label}, ${when}`
        : t`Stopped: ${label}, ${when}`;
  const a11y = `${said}${entry.detail ? `. ${entry.detail}` : ""}${entry.actions?.length ? `. ${entry.actions.join(", ")}` : ""}`;
  return (
    <View accessible accessibilityLabel={a11y}>
      <TimelineRow
        mark={<StepMark state={entry.state} moving={false} size={TIMELINE_MARK} />}
        lineHeight={typeScale.subheadline.lineHeight}
        last={last}
        gap={gap ? STEP_GAP : 0}
      >
        <View style={styles.labelRow}>
          <Text
            variant="subheadline"
            color={entry.state === "failed" ? "danger" : running ? "primary" : "secondary"}
            lineBreakStrategyIOS="push-out"
            wholeWords
            style={[styles.label, running ? styles.now : null]}
          >
            {entry.label}
          </Text>
          {entry.site && !stacked ? <LetterDisc domain={entry.site} size={DISC} style={[styles.disc, { marginTop: discTop }]} /> : null}
        </View>
        {/* stacked, the title has the row to itself (a site's name is one long word) and the disc leads what's under it */}
        {stacked && entry.site ? <LetterDisc domain={entry.site} size={DISC} style={styles.discStacked} /> : null}
        {entry.detail ? (
          <Text variant="footnote" color="secondary" numberOfLines={3} lineBreakStrategyIOS="push-out" style={styles.detail}>
            {entry.detail}
          </Text>
        ) : null}
        {entry.actions?.length ? (
          <View style={styles.ticker}>
            {entry.actions.map((a, i) => (
              <View key={`${i}-${a}`} style={styles.tick}>
                <Text variant="footnote" color="secondary" style={styles.flex}>
                  {a}
                </Text>
                {/* the arrow trails its action, so a wrapped chain never starts a line with one */}
                {i < entry.actions!.length - 1 ? (
                  <Text variant="footnote" color="tertiary" style={styles.arrow} accessible={false}>
                    →
                  </Text>
                ) : null}
              </View>
            ))}
          </View>
        ) : null}
        {!running ? (
          <Text variant="footnote" color="tertiary" style={[styles.when, styles.tabular]}>
            {stamp(entry.at)}
          </Text>
        ) : null}
      </TimelineRow>
    </View>
  );
}

const styles = StyleSheet.create({
  // the disc rides the title's first line
  labelRow: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  label: { flex: 1, minWidth: 0 },
  now: { fontWeight: "600" },
  disc: { alignSelf: "flex-start" },
  discStacked: { marginVertical: 2 },
  detail: { marginTop: 2 },
  flex: { flexShrink: 1 },
  ticker: { flexDirection: "row", flexWrap: "wrap", marginTop: 2 },
  // each action may shrink and wrap inside the column, so a long one never runs past its edge
  tick: { flexDirection: "row", flexShrink: 1 },
  arrow: { marginHorizontal: 5 },
  when: { marginTop: 4 },
  // the date labels: small, upper case, spaced, a heavier grey than the body under them
  day: { marginBottom: 14, letterSpacing: 0.8, textTransform: "uppercase", fontWeight: "600" },
  dayLater: { marginTop: 6 },
  tabular: { fontVariant: ["tabular-nums"] },
});
