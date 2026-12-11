/**
 * How much a fact or a page matters: one calm bar (the Relevance meter's look), the step it is in as a word, whose word it is ("Set by
 * you" or your Sylo's guess), and, where it can be changed, three plain steps to tap (the same three a fact's sheet has). No number is shown: the figure is mostly a guess
 * until the person sets it, and a number would read as a measurement.
 *
 *   How much it matters                       A lot
 *   ▕████████████████████░░░░░░░░░░▏
 *   Your Sylo’s guess
 *   [ A little | Some | A lot ]
 */

import { t } from "@lingui/core/macro";
import { StyleSheet, View } from "react-native";
import { layout, radius, space, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { MeterBar } from "../RelevanceMeter";
import { ONE_LINE } from "./oneLine";
import { IMPORTANCE_STEPS, importanceView } from "./weight";

/** What a tap on a step says it does, whole for a fact and for a page. */
function stepHint(subject: "fact" | "page", label: string): string {
  const lower = label.toLowerCase();
  return subject === "fact" ? t`Sets how much this fact matters to ${lower}` : t`Sets how much this page matters to ${lower}`;
}

export function ImportanceBar({
  title,
  subject,
  importance,
  by,
  name,
  track,
  onSet,
  busy = false,
}: {
  title: string;
  subject: "fact" | "page";
  importance: number;
  by: "you" | undefined;
  name: string;
  /** The bar's groove, where the default would vanish (a sunken card). */
  track?: string;
  /** Sets how much it matters, to the number a step stands for; absent where nothing can be changed just now. */
  onSet?: (importance: number) => void;
  busy?: boolean;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const view = importanceView(importance, by, name, subject);
  return (
    <View style={styles.box}>
      <View accessible accessibilityRole="text" accessibilityLabel={view.heard}>
        <View style={styles.head}>
          <Text variant="subheadline.strong" style={styles.title}>
            {title}
          </Text>
          <Text variant="subheadline" color="secondary" style={styles.word} {...ONE_LINE}>
            {view.word}
          </Text>
        </View>
        <MeterBar value={view.fill} track={track} style={styles.bar} />
        <Text variant="footnote" color="tertiary" style={styles.by}>
          {view.by}
        </Text>
      </View>
      {onSet ? (
        <View style={[styles.steps, { backgroundColor: colors.bg.canvas }]} accessibilityRole="radiogroup" accessibilityLabel={title}>
          {IMPORTANCE_STEPS.map((step, i) => {
            const here = i === view.step;
            // the step it is in is the person's own word already, or a tap on it says the guess was right
            const same = here && by === "you";
            return (
              <PressableScale
                key={step.label}
                onPress={busy || same ? undefined : () => onSet(step.value)}
                disabled={busy}
                haptic="select"
                pressScale="pressSmall"
                accessibilityRole="radio"
                accessibilityLabel={step.label}
                accessibilityState={{ selected: here, disabled: busy }}
                accessibilityHint={same ? undefined : stepHint(subject, step.label)}
                containerStyle={styles.stepSlot}
                style={[styles.step, here && { backgroundColor: colors.bg.inverse }]}
              >
                <Text
                  variant="subheadline.strong"
                  style={[styles.stepWord, { color: here ? colors.text.inverse : busy ? colors.text.tertiary : colors.text.primary }]}
                  {...ONE_LINE}
                >
                  {step.label}
                </Text>
              </PressableScale>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

// Related lines sit 8 to 12 apart (the title and its bar, the bar and whose word it is); the steps are a group of their own, 16 below.
const styles = StyleSheet.create({
  box: { gap: space[16] },
  // the title gives way (it wraps) so the step's word stays beside it, whole
  head: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", columnGap: space[12] },
  title: { flexShrink: 1 },
  word: { flexShrink: 0 },
  stepWord: { flexShrink: 0, textAlign: "center" },
  bar: { marginTop: space[12] },
  by: { marginTop: space[8] },
  steps: { flexDirection: "row", padding: space[4], borderRadius: radius.full, borderCurve: "continuous" },
  stepSlot: { flex: 1 },
  step: { width: "100%", minHeight: layout.hit, borderRadius: radius.full, borderCurve: "continuous", alignItems: "center", justifyContent: "center" },
});
