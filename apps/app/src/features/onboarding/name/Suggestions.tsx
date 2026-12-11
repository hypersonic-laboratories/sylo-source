/**
 * Suggestions: one-tap names (Juno · Maple · Otto · Rook · Pip).
 *
 * Chips are a radio group: the chip matching the field is selected (blue is you: accent.subtle +
 * accent.border, crossfaded 150). `select` haptic on tap. No motion on mount.
 * (The "four friends are on the way" line with its avatars is gone: the founder, 2026-10-05.)
 *
 * Composition: View(radiogroup, wrap) > PressableScale(chip)×5
 */

import { t } from "@lingui/core/macro";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import Animated from "react-native-reanimated";
import { cssEase, duration, layout, radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { cleanName, SUGGESTIONS } from "./names";

export function NameChips({ value, onPick }: { value: string; onPick: (name: string) => void }) {
  useLanguageUpdates();
  const { colors: c } = useTheme();
  const { width } = useWindowDimensions();
  const current = cleanName(value).toLowerCase();
  // why: the five fit one line at the default size: 14 a side (16 left "Pip" alone on a second line
  // on 393 pt iPhones and the web), 12 on the narrowest phones (a 343 pt column); 8 between targets kept
  const pad = width - layout.gutter.compact * 2 < NARROW ? 12 : 14;
  return (
    <View style={styles.chips} accessibilityRole="radiogroup" accessibilityLabel={t`Suggested names`}>
      {SUGGESTIONS.map((name) => {
        const selected = current === name.toLowerCase();
        return (
          <PressableScale
            key={name}
            onPress={() => onPick(name)}
            haptic="select"
            accessibilityRole="radio"
            accessibilityState={{ selected }}
            accessibilityLabel={name}
          >
            <Animated.View
              style={[
                styles.chip,
                {
                  paddingHorizontal: pad,
                  backgroundColor: selected ? c.accent.subtle : c.bg.sunken,
                  borderColor: selected ? c.accent.border : c.border.subtle,
                  transitionProperty: ["backgroundColor", "borderColor"],
                  transitionDuration: duration.quick,
                  transitionTimingFunction: cssEase.out,
                },
              ]}
            >
              <Text variant="subheadline.strong" color={selected ? "accent" : "secondary"}>
                {name}
              </Text>
            </Animated.View>
          </PressableScale>
        );
      })}
    </View>
  );
}

/** Below this column width the chips tighten to stay on one line. */
const NARROW = 352;

const styles = StyleSheet.create({
  chips: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", gap: 8 },
  // why: 36 tall reads as a chip; PressableScale's 8 pt hitSlop takes the target to 52 (>= 44)
  chip: {
    minHeight: 36,
    paddingHorizontal: 14,
    justifyContent: "center",
    borderRadius: radius.full,
    borderCurve: "continuous",
    borderWidth: 1,
  },
});
