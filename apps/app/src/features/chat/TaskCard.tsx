/**
 * The card a turn leaves when it started background work: the Tasks screen's row brought into the thread, one card for the whole run.
 *
 *   (🏨  Finding hotels in Lisbon                  )     working: the step that moves, a ring that fills with the run's progress
 *   (    Comparing 14 hotels near Alfama        ◔ ›)
 *   (🏨  Finding hotels in Lisbon       [ Answer ])     needs you: tinted, the question whole on its own line
 *   (    Is $240 a night your limit?             )
 *   (🏨  Finding hotels in Lisbon              ✓ ›)     done: the one line of what it found and how long it took
 *   (🏨  Finding hotels in Lisbon   [ Try again ] )     failed: the red mark, and a way to ask again
 *
 * - One shape at one height: the Receipt's 20 pt corner and card elevation, a 40 pt tile 8 pt in. The name may take two lines (set when it starts);
 *   the step line takes one, and the question two, so a state change never moves the thread by more than the question's second line.
 * - It reads the run from the run book (./task-card.ts); no frame of its own. The whole card opens the task (`taskHref`); Answer opens it too, where the
 *   question is answered, and Try again starts the same task again as a new one with a silent op (no message), only where the connection takes it.
 * - Plain text throughout: a task's name and steps are no link, style or instruction.
 */

import { t } from "@lingui/core/macro";
import { router } from "expo-router";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { memo, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import Svg, { Circle } from "react-native-svg";
import { useTheme } from "@/design";
import { useChatHelpers } from "@/features/background/source";
import { taskHref } from "@/features/background/task";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Button, PressableScale, Text } from "@/ui";
import { canRetryLive, retryLive } from "./live-chat";
import { type TaskCardState, type TaskCardView, taskCardView } from "./task-card";

const GLYPH = {
  check: { ios: "checkmark", android: "check", web: "check" },
  next: { ios: "chevron.right", android: "chevron_right", web: "chevron_right" },
  bang: { ios: "exclamationmark", android: "priority_high", web: "priority_high" },
  dash: { ios: "minus", android: "remove", web: "remove" },
} satisfies Record<string, SymbolViewProps["name"]>;

const TILE = 40;
/** The mark, as the Receipt's: a 24 pt disc. */
const MARK = 24;
const RING_WIDTH = 2.5;
/** The Receipt's corner (half its 40 pt capsule): the card is its kin. */
const CORNER = 20;

/**
 * Reads the run book for this card's task and hands its face what the card says, word by word: the book moves for every task's every step (and
 * a sync replays them all), and a card whose own words did not move is not drawn again.
 */
export function TaskCard({ runId, title, emoji }: { runId: string; title: string; emoji: string }) {
  useLanguageUpdates();
  const { working, finished } = useChatHelpers();
  const helper = working.find((h) => h.id === runId) ?? finished.find((h) => h.id === runId);
  const view = taskCardView(helper, Date.now());
  return (
    <TaskCardFace
      runId={runId}
      title={title}
      emoji={emoji}
      state={view.state}
      line={view.line}
      tail={view.tail}
      progress={view.progress}
      label={view.label}
      canRetry={view.state === "failed" && canRetryLive()}
    />
  );
}

type FaceProps = { runId: string; title: string; emoji: string; canRetry: boolean } & Pick<TaskCardView, "state" | "line" | "label"> & {
    tail: string | undefined;
    progress: number | undefined;
  };

const TaskCardFace = memo(function TaskCardFace({ runId, title, emoji, state, line, tail, progress, label, canRetry }: FaceProps) {
  useLanguageUpdates();
  const { colors, elevation } = useTheme();
  const view: TaskCardView = { state, line, label, ...(tail === undefined ? {} : { tail }), ...(progress === undefined ? {} : { progress }) };
  const asking = view.state === "asking";
  const open = () => router.push(taskHref(runId));
  // Try again starts the task again as a new one (no message, no words): once pressed, this card keeps no second button for it
  const [again, setAgain] = useState(false);
  const canAgain = !again && canRetry;
  return (
    <View style={styles.row} testID="task-card" accessibilityLiveRegion="polite">
      <View style={[styles.card, { backgroundColor: colors.bg.surface, boxShadow: elevation.card }]}>
        {asking ? <View pointerEvents="none" style={[StyleSheet.absoluteFill, styles.tint, { backgroundColor: colors.accent.subtle }]} /> : null}
        <PressableScale
          onPress={open}
          accessibilityRole="button"
          accessibilityLabel={view.label}
          accessibilityHint={t`Opens the task`}
          pressScale="press"
          testID="task-card-open"
          containerStyle={styles.hit}
          style={styles.main}
        >
          <View style={[styles.tile, { backgroundColor: colors.bg.muted }]} importantForAccessibility="no-hide-descendants">
            <Text style={styles.emoji}>{emoji}</Text>
          </View>
          <View style={styles.words}>
            <Text variant="subheadline" numberOfLines={2} style={styles.name}>
              {title}
            </Text>
            <View style={styles.sub}>
              <Text variant="footnote" numberOfLines={asking || view.state === "failed" ? 2 : 1} color={asking ? "primary" : "secondary"} style={styles.line}>
                {view.line}
              </Text>
              {view.tail === undefined ? null : (
                <Text variant="footnote" color="secondary" numberOfLines={1} style={styles.tail}>
                  {`· ${view.tail}`}
                </Text>
              )}
            </View>
          </View>
        </PressableScale>
        <Trailing view={view} onAnswer={open} onAgain={canAgain ? () => setAgain(retryLive(runId)) : undefined} />
      </View>
    </View>
  );
});

function Trailing({ view, onAnswer, onAgain }: { view: TaskCardView; onAnswer: () => void; onAgain: (() => void) | undefined }) {
  const { colors } = useTheme();
  if (view.state === "asking")
    return <Button variant="accent" size="compact" block={false} label={t`Answer`} onPress={onAnswer} accessibilityHint={t`Opens the question`} />;
  return (
    <View style={styles.trail}>
      {view.state === "failed" && onAgain !== undefined ? <Button variant="soft" size="compact" block={false} label={t`Try again`} onPress={onAgain} /> : null}
      <Mark state={view.state} progress={view.progress} />
      {view.state === "failed" ? null : <SymbolView name={GLYPH.next} size={12} weight="semibold" tintColor={colors.text.tertiary} />}
    </View>
  );
}

/** The mark at the end: a ring that fills with the run's progress while it works, then the outcome. */
function Mark({ state, progress }: { state: TaskCardState; progress: number | undefined }) {
  const { colors } = useTheme();
  if (state === "past") return null;
  if (state === "working") {
    // a run that has told no progress is a ring turning: the Receipt's own spinner, not a ring stuck at nothing
    if (progress === undefined) return <ActivityIndicator size="small" color={colors.text.secondary} style={styles.spinner} />;
    const r = MARK / 2 - RING_WIDTH / 2;
    const c = 2 * Math.PI * r;
    const p = Math.min(100, Math.max(6, progress));
    return (
      <Svg width={MARK} height={MARK} style={styles.ring} testID="task-card-ring">
        <Circle cx={MARK / 2} cy={MARK / 2} r={r} stroke={colors.border.strong} strokeWidth={RING_WIDTH} fill="none" />
        <Circle
          cx={MARK / 2}
          cy={MARK / 2}
          r={r}
          stroke={colors.accent.solid}
          strokeWidth={RING_WIDTH}
          strokeLinecap="round"
          fill="none"
          strokeDasharray={`${(c * p) / 100} ${c}`}
        />
      </Svg>
    );
  }
  const fill = state === "done" ? colors.bg.inverse : state === "failed" ? colors.status.dangerSolid : colors.bg.muted;
  const glyph = state === "stopped" ? colors.text.secondary : colors.text.inverse;
  const name = state === "done" ? GLYPH.check : state === "failed" ? GLYPH.bang : GLYPH.dash;
  return (
    <View style={[styles.mark, { backgroundColor: fill }]} testID={`task-card-mark-${state}`}>
      <SymbolView name={name} size={11} weight="bold" tintColor={glyph} />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { alignItems: "stretch" },
  card: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minHeight: TILE + 16,
    padding: 8,
    paddingEnd: 14,
    borderRadius: CORNER,
    borderCurve: "continuous",
  },
  tint: { borderRadius: CORNER },
  hit: { flex: 1, minWidth: 0 },
  main: { flexDirection: "row", alignItems: "center", gap: 10 },
  tile: { width: TILE, height: TILE, borderRadius: TILE * 0.3, alignItems: "center", justifyContent: "center" },
  emoji: { fontSize: TILE / 2, lineHeight: TILE * 0.62 },
  words: { flex: 1, minWidth: 0 },
  name: { fontWeight: "600" },
  sub: { flexDirection: "row", gap: 4 },
  line: { flexShrink: 1 },
  // the time is never the part that is cut
  tail: { flexShrink: 0 },
  trail: { flexDirection: "row", alignItems: "center", gap: 10 },
  mark: { width: MARK, height: MARK, borderRadius: MARK / 2, alignItems: "center", justifyContent: "center" },
  ring: { transform: [{ rotate: "-90deg" }] },
  spinner: { transform: [{ scale: 0.7 }] },
});
