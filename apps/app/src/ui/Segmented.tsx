/**
 * Segmented: a few words in a track, one chosen ("A little | Some | A lot"). The track is a well a step off the sheet (it shows in dark, where
 * `bg.sunken` is the sheet's own colour), the chosen word sits in an ink pill, and every segment is a 44 pt target. A radio group: a screen reader
 * hears the group's name and which is chosen. Unavailable (nothing can be changed just now) it stays drawn and takes no press.
 *
 *   <Segmented label="How much it matters" options={STEPS} value={here} onChange={set} />
 *   <Segmented size="compact" ... />   // a store page's own: 28 pt, hugging its words, the chosen one a light thumb (pressed at 44)
 */
import { StyleSheet, View } from "react-native";

import { layout, radius, useTheme } from "@/design";

import { ONE_LINE } from "./oneLine";
import { PressableScale } from "./PressableScale";
import { useWell } from "./SheetParts";
import { Text } from "./Text";

export type SegmentedOption<T extends string | number> = { id: T; label: string; hint?: string };

const INSET = 2;

export function Segmented<T extends string | number>({
  label,
  options,
  value,
  onChange,
  disabled = false,
  size = "default",
}: {
  /** The group's name, for a screen reader. */
  label: string;
  options: readonly SegmentedOption<T>[];
  value: T | undefined;
  /** Absent where nothing can be changed. */
  onChange?: (id: T) => void;
  disabled?: boolean;
  size?: "default" | "compact";
}) {
  const { colors, isDark } = useTheme();
  const compact = size === "compact";
  const well = useWell();
  const off = disabled || onChange === undefined;
  return (
    <View
      style={[styles.track, compact ? styles.trackCompact : null, { backgroundColor: well, borderColor: colors.border.subtle }]}
      accessibilityRole="radiogroup"
      accessibilityLabel={label}
    >
      {options.map((option) => {
        const on = option.id === value;
        return (
          <PressableScale
            key={String(option.id)}
            onPress={off || on ? undefined : () => onChange?.(option.id)}
            disabled={off}
            haptic="select"
            // the chosen segment is already the answer: a press on it changes nothing, so it neither ticks (PressableScale) nor squeezes
            pressScale={on ? 1 : "pressSmall"}
            accessibilityRole="radio"
            accessibilityLabel={option.label}
            accessibilityState={{ selected: on, disabled: off }}
            {...(on || option.hint === undefined ? null : { accessibilityHint: option.hint })}
            containerStyle={compact ? styles.slotCompact : styles.slot}
            style={[
              styles.segment,
              compact ? styles.segmentCompact : null,
              on &&
                (compact
                  ? { backgroundColor: isDark ? "rgba(255,255,255,.18)" : "#FFFFFF", boxShadow: "0 1px 2px rgba(0,0,0,.14)" }
                  : { backgroundColor: colors.bg.inverse }),
            ]}
          >
            <Text
              variant={compact ? "footnote" : "subheadline.strong"}
              style={[
                styles.word,
                compact ? { fontWeight: "600" } : null,
                {
                  color: on
                    ? compact
                      ? colors.text.primary
                      : colors.text.inverse
                    : off
                      ? colors.text.tertiary
                      : compact
                        ? colors.text.secondary
                        : colors.text.primary,
                },
              ]}
              {...ONE_LINE}
            >
              {option.label}
            </Text>
          </PressableScale>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  track: { flexDirection: "row", padding: INSET, borderRadius: radius.full, borderCurve: "continuous", borderWidth: StyleSheet.hairlineWidth },
  slot: { flex: 1 },
  // compact hugs its words; each segment's 28 pt face is padded to a 44 pt press the track's own height takes back
  trackCompact: { alignSelf: "flex-start" },
  slotCompact: { paddingVertical: 8, marginVertical: -8 },
  segmentCompact: { minHeight: 28, paddingHorizontal: 16 },
  word: { flexShrink: 0, textAlign: "center" },
  segment: { width: "100%", minHeight: layout.hit, borderRadius: radius.full, borderCurve: "continuous", alignItems: "center", justifyContent: "center" },
});
