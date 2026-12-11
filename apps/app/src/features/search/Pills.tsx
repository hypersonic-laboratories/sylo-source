/**
 * The filter pills under the search field: All, then one for each kind of thing the search looks through. They wrap onto a second line when
 * they do not fit across, so none is ever cut off at the edge. Each is 34 pt tall (taller with large text) with a 44 pt target, and the lit
 * one is the accent's wash with its rim, as Ideas' section pills are.
 */
import { StyleSheet, View } from "react-native";

import { radius, useTheme } from "@/design";
import { PressableScale, Text } from "@/ui";

import type { Filter, FilterPill } from "./model";

const SLOP = { top: 5, bottom: 5, left: 2, right: 2 };

export function Pills({ pills, lit, gutter, onChoose }: { pills: readonly FilterPill[]; lit: Filter; gutter: number; onChoose: (filter: Filter) => void }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.row, { paddingHorizontal: gutter }]} accessibilityRole="tablist">
      {pills.map((pill) => {
        const on = pill.id === lit;
        return (
          <PressableScale
            key={pill.id}
            onPress={() => onChoose(pill.id)}
            haptic="select"
            pressScale="pressSmall"
            hitSlop={SLOP}
            accessibilityRole="tab"
            accessibilityState={{ selected: on }}
            accessibilityLabel={pill.label}
            style={[
              styles.pill,
              { backgroundColor: on ? colors.accent.subtle : colors.bg.sunken, boxShadow: on ? `inset 0 0 0 1px ${colors.accent.border}` : undefined },
            ]}
          >
            <Text variant="subheadline.strong" style={{ color: on ? colors.accent.text : colors.text.primary }}>
              {pill.label}
            </Text>
          </PressableScale>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", gap: 8, paddingVertical: 6, alignItems: "center" },
  pill: { minHeight: 34, paddingHorizontal: 14, paddingVertical: 6, borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
});
