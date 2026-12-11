/**
 * The head of a task's detail, as Sylo RS draws one: where it stands as a filled pill at the left and the time at the right, the title in bold, one line
 * under it (what the task is doing now while it works or waits, what it found once it is over), and once it is over a short account of it. It is the first
 * thing every task's detail shows, a browser task's too: its live browser, the details card and the timeline come after it (./TaskBody.tsx). The words come
 * from ./activity.ts `headOf`. Every word of a task is plain text.
 *
 *   [ In progress ]                                 Running for 11 min
 *   Find a flight from SFO to Lisbon
 *   Comparing baggage fees on the two nonstops
 *   ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━──────────────────
 *
 *   [ Completed ]                                     Ended 9:04 AM
 *   Review MGL invoice email
 *   Reviewed MGL invoice and year-end close emails
 *   I read the email from Taylor about the account being locked for a billing issue, and checked Sean's reply about the year-end close.
 */
import { t } from "@lingui/core/macro";
import { StyleSheet, View } from "react-native";

import { radius, useTheme } from "@/design";
import { barOf } from "@/features/things/bar";
import { ProgressBar } from "@/features/things/ProgressBar";
import { stamp } from "@/features/things/time";
import { useLanguageUpdates } from "@/i18n/updates";
import { ChipRow, ChipWord, PressableScale, Text } from "@/ui";

import { titleWords } from "../../fx/plain-title";
import { headOf } from "./activity";
import { HEAD_LINES } from "./head-words";
import { keepsGoingWords } from "./keeps-going";
import { pillWords, span, type Task, type TaskStatus } from "./task";

/** The pill's own colours: a tint of its meaning behind words that keep 4.5:1 on it, in both themes. */
export function usePillColors(status: TaskStatus): { readonly fill: string; readonly ink: string; readonly dot: string } {
  const { colors } = useTheme();
  switch (status) {
    case "running":
      return { fill: colors.accent.subtle, ink: colors.accent.text, dot: colors.accent.solid };
    case "queued":
      return { fill: colors.bg.sunken, ink: colors.text.secondary, dot: colors.text.tertiary };
    case "needs":
      return { fill: colors.status.warningSubtle, ink: colors.status.warningText, dot: colors.status.warningSolid };
    case "done":
      return { fill: colors.status.successSubtle, ink: colors.status.successText, dot: colors.status.successSolid };
    case "failed":
      return { fill: colors.status.dangerSubtle, ink: colors.status.dangerText, dot: colors.status.dangerSolid };
    case "stopped":
      return { fill: colors.bg.sunken, ink: colors.text.secondary, dot: colors.text.tertiary };
  }
}

/** Where a task stands, as a filled pill with a dot: Completed, In progress, Needs you, Failed, Stopped. */
export function StatusPill({ status }: { status: TaskStatus }) {
  const pill = usePillColors(status);
  return (
    <View style={[styles.pill, { backgroundColor: pill.fill }]} accessible accessibilityLabel={pillWords(status)} testID="task-status">
      <View style={[styles.dot, { backgroundColor: pill.dot }]} />
      <ChipWord variant="caption" style={[styles.pillText, { color: pill.ink }]}>
        {pillWords(status)}
      </ChipWord>
    </View>
  );
}

/** Whose helper this task is: "Helping with <task>", which opens that task when the host can. */
const runningFor = (time: string): string => t`Running for ${time}`;
const endedAt = (when: string): string => t`Ended ${when}`;

function Parent({ id, title, onOpen }: { id: string; title: string; onOpen: ((id: string) => void) | undefined }) {
  useLanguageUpdates();
  const helped = titleWords(title);
  const line = (
    <Text variant="footnote" color={onOpen ? "link" : "tertiary"} wholeWords>
      {t`Helping with ${helped}`}
    </Text>
  );
  if (!onOpen) return line;
  return (
    <PressableScale
      onPress={() => onOpen(id)}
      accessibilityRole="link"
      accessibilityLabel={t`Helping with ${helped}. Open it`}
      pressScale="press"
      containerStyle={styles.parent}
      testID="task-parent"
    >
      {line}
    </PressableScale>
  );
}

/**
 * The head of the detail a person reads first: where it stands and for how long, the title, what it is doing now while it works or waits or what it found
 * once it is over, its short account of it, the site its last page was on, and a progress bar when the run gives one. Its words come from ./activity.ts.
 */
export function TaskHead({ task, now, onOpen }: { task: Task; now: number; onOpen?: (id: string) => void }) {
  const { colors } = useTheme();
  const live = task.status === "running";
  const bar = barOf(live ? "running" : task.status === "needs" || task.status === "queued" ? "waiting" : "over", task.progress);
  const { line, live: moving, summary, whole } = headOf(task);
  return (
    <View style={styles.head} testID="task-header">
      <ChipRow style={styles.pillRow}>
        <StatusPill status={task.status} />
        <Text variant="footnote" color="tertiary" style={styles.tabular} testID="task-time">
          {task.endedAt === undefined ? runningFor(span(now - task.startedAt)) : endedAt(stamp(task.endedAt))}
        </Text>
      </ChipRow>
      <View style={styles.titleRow}>
        {task.emoji === "" ? null : (
          <Text variant="title.2" accessible={false} importantForAccessibility="no-hide-descendants" testID="task-emoji">
            {task.emoji}
          </Text>
        )}
        <Text variant="title.2" accessibilityRole="header" wholeWords style={styles.titleText}>
          {titleWords(task.title)}
        </Text>
      </View>
      {line === undefined ? null : moving ? (
        <Text variant="callout" color="secondary" accessibilityLiveRegion="polite" testID="task-now">
          {line}
        </Text>
      ) : (
        <Text variant="headline" style={styles.outcome} numberOfLines={HEAD_LINES.outcome} testID="task-outcome">
          {line}
        </Text>
      )}
      {summary === undefined ? null : (
        <>
          {/* the one line is the answer and the paragraph is the rest: a hairline gives the two their room */}
          <View style={[styles.rule, { backgroundColor: colors.separator }]} testID="task-head-divider" />
          <Text variant="body" color="secondary" numberOfLines={whole === true ? undefined : HEAD_LINES.summary} testID="task-summary">
            {summary}
          </Text>
        </>
      )}
      {task.browser === true && !live && task.status !== "needs" && task.status !== "queued" && task.site ? (
        <Text variant="footnote" color="secondary" testID="task-site">
          {`On ${task.site}`}
        </Text>
      ) : null}
      {task.keepsUntil !== undefined && live ? (
        <Text variant="footnote" color="secondary" testID="task-keeps-going">
          {keepsGoingWords(task.keepsUntil, now)}
        </Text>
      ) : null}
      {task.parentId !== undefined && task.parentTitle !== undefined ? <Parent id={task.parentId} title={task.parentTitle} onOpen={onOpen} /> : null}
      {bar.kind === "none" ? null : <ProgressBar percent={bar.kind === "percent" ? bar.percent : undefined} />}
    </View>
  );
}

const styles = StyleSheet.create({
  head: { gap: 10 },
  // a ChipRow: at the largest text size the time goes under the pill, never over it
  pillRow: { justifyContent: "space-between" },
  pill: { flexDirection: "row", alignItems: "center", gap: 6, borderRadius: radius.full, paddingHorizontal: 10, paddingVertical: 5 },
  pillText: { fontWeight: "600" },
  dot: { width: 7, height: 7, borderRadius: 3.5 },
  tabular: { fontVariant: ["tabular-nums"] },
  outcome: { fontWeight: "400" },
  rule: { height: StyleSheet.hairlineWidth, marginVertical: 4 },
  titleRow: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  titleText: { flex: 1, minWidth: 0 },
  parent: { alignSelf: "flex-start", minHeight: 44, justifyContent: "center" },
});
