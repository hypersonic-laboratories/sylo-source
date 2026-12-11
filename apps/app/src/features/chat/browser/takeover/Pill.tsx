// The viewer's pill: a tonal, borderless button on the dark page (Take control, Stop task, Hand back), shared by the takeover and its calm error screen.
import { StyleSheet } from "react-native";

import { layout, radius } from "../../../../design";
import { PressableScale, Text } from "../../../../ui";
import { PANEL } from "./TakeoverPanel";

/** A tonal pill, filled and borderless (Stop task, Cancel); `primary` is the brand's white one (Take control). */
export function Pill({
  label,
  onPress,
  height = layout.control,
  primary,
  hint,
  accessibilityLabel,
  compact,
}: {
  label: string;
  onPress: () => void;
  height?: number;
  primary?: boolean;
  hint?: string;
  /** When the spoken name says more than the words on the pill (it starts with them). */
  accessibilityLabel?: string;
  /** In a narrow column (the landscape rail): less room at the sides. (Words wrap to a second line before they are ever cut, in any pill.) */
  compact?: boolean;
}) {
  return (
    <PressableScale
      onPress={onPress}
      haptic={primary ? "heavy" : "select"}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={hint}
      style={[styles.pill, compact ? styles.compact : null, { minHeight: height, backgroundColor: primary ? PANEL.primary : PANEL.tonal }]}
    >
      <Text variant="headline" align="center" numberOfLines={2} style={{ color: primary ? PANEL.onPrimary : PANEL.text }}>
        {label}
      </Text>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  pill: {
    minHeight: layout.control,
    borderRadius: radius.full,
    borderCurve: "continuous",
    alignItems: "center",
    justifyContent: "center",
    paddingHorizontal: 20,
  },
  compact: { paddingHorizontal: 10, paddingVertical: 8 },
});
