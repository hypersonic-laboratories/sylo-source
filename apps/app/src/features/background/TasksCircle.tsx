/**
 * The background tasks circle: the glass circle with the checklist glyph, level with the header's other circles, and the badge on it. It draws a
 * tally and does what it is told on a press, so Chat's button (./TasksButton.tsx, which reads the run book) and Remote's (a session's own tasks) are one
 * drawing:
 *
 *   rest      nothing running here: the checklist with its ring closed, in the secondary ink (quiet, but readable on dark glass), no badge (the icon is always there, so the sheet is one tap from anywhere)
 *   done      something finished while the app was open: the glyph in the full ink, still no badge
 *   working   the ring turns, and a small count says how many
 *   asking    an accent dot with a question mark: one needs your answer (it is asked in the chat too)
 *
 * Its name is "Background tasks", to the eye's large-content viewer and to a screen reader alike.
 */
import { t } from "@lingui/core/macro";
import { Platform, StyleSheet, View } from "react-native";

import { knockout, radius, typeScale, useTheme } from "@/design";
import { Glass, PressableScale, Text, useLiquidGlass } from "@/ui";
import { buttonLabel, buttonName } from "./button-label";
import { TASKS_GLYPH_BOX } from "./glyph-size";
import type { Tally } from "./model";
import { TaskGlyph } from "./TaskGlyph";

const SIZE = 44;

export function TasksCircle({ tally, onPress, hint = t`What your Sylo is working on in this chat` }: { tally: Tally; onPress: () => void; hint?: string }) {
  const { colors, elevation } = useTheme();
  const liquid = useLiquidGlass();
  const busy = tally.working > 0;
  const quiet = tally.working + tally.finished === 0;
  return (
    <View>
      <PressableScale
        onPress={onPress}
        pressScale={liquid ? 1 : "pressSmall"}
        accessibilityRole="button"
        accessibilityLabel={buttonLabel(tally)}
        accessibilityHint={hint}
        accessibilityShowsLargeContentViewer
        accessibilityLargeContentTitle={buttonName()}
        // where the system draws no glass of its own, the circle carries its own soft lift, as the header's other circles do
        style={[{ width: SIZE, height: SIZE, borderRadius: radius.full }, Platform.OS === "ios" ? null : { boxShadow: elevation.pill }]}
        containerStyle={{ borderRadius: radius.full }}
        testID="helpers-button"
      >
        <Glass interactive flat style={{ width: SIZE, height: SIZE, borderRadius: radius.full, alignItems: "center", justifyContent: "center" }}>
          <TaskGlyph size={TASKS_GLYPH_BOX} color={quiet ? colors.text.secondary : colors.text.primary} moving={busy && tally.asking === 0} />
        </Glass>
      </PressableScale>
      {tally.asking > 0 ? (
        <View pointerEvents="none" style={[styles.badge, styles.round, { backgroundColor: colors.accent.solid, borderColor: colors.bg.canvas }]}>
          <Text variant="caption2" allowFontScaling={false} style={[styles.badgeText, { color: colors.bubble.meText }]}>
            ?
          </Text>
        </View>
      ) : busy ? (
        <View pointerEvents="none" style={[styles.badge, { backgroundColor: colors.text.primary, borderColor: colors.bg.canvas }]}>
          <Text variant="caption2" allowFontScaling={false} style={[styles.badgeText, { color: colors.bg.canvas }]}>
            {tally.working > 9 ? "9+" : tally.working}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  badge: {
    position: "absolute",
    top: -1,
    end: -1,
    minWidth: 18,
    height: 18,
    paddingHorizontal: 4,
    borderRadius: 9,
    borderWidth: knockout.dot,
    alignItems: "center",
    justifyContent: "center",
  },
  round: { paddingHorizontal: 0, width: 18 },
  badgeText: {
    fontSize: typeScale.caption2.fontSize,
    lineHeight: typeScale.caption2.lineHeight,
    fontWeight: "700",
    fontVariant: ["tabular-nums"],
    textAlign: "center",
  },
});
