/**
 * The kinds filter over an import's facts: (All) and a chip for each kind of page the facts sit on (Person 97, Place 13, …), in the breakdown's own
 * words and colours ("What it was about"), so the chips and the bar are one vocabulary. They wrap, so every kind is in view.
 */
import { t } from "@lingui/core/macro";
import { StyleSheet, View } from "react-native";

import { radius, useTheme } from "@/design";
import { count } from "@/i18n/format";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";

import { kindColor } from "../palette";
import type { FactKind } from "./import-facts";

export function FactKinds({
  kinds,
  value,
  onChange,
}: {
  kinds: readonly { id: FactKind; label: string; n: number }[];
  value: FactKind | null;
  onChange: (next: FactKind | null) => void;
}) {
  useLanguageUpdates();
  const { colors, scheme } = useTheme();
  const chip = (id: FactKind | null, label: string, n: number | null) => {
    const on = value === id;
    const num = n === null ? "" : count(n);
    return (
      <PressableScale
        key={id ?? "all"}
        onPress={() => onChange(on ? null : id)}
        haptic="select"
        pressScale="pressSmall"
        accessibilityRole="button"
        accessibilityState={{ selected: on }}
        accessibilityLabel={n === null ? label : t`${label}, ${num}`}
        hitSlop={6}
        style={[
          styles.chip,
          { backgroundColor: on ? colors.accent.subtle : colors.bg.sunken, boxShadow: on ? `inset 0 0 0 1px ${colors.accent.border}` : undefined },
        ]}
      >
        {id === null ? null : <View style={[styles.dot, { backgroundColor: id === "private" ? colors.text.tertiary : kindColor(id, scheme) }]} />}
        <Text variant="subheadline.strong" style={{ color: on ? colors.accent.text : colors.text.primary }}>
          {label}
        </Text>
        {n === null ? null : (
          <Text variant="subheadline" style={[styles.count, { color: on ? colors.accent.text : colors.text.tertiary }]}>
            {count(n)}
          </Text>
        )}
      </PressableScale>
    );
  };
  return (
    <View style={styles.row} accessibilityRole="tablist">
      {chip(null, t`All`, null)}
      {kinds.map((kind) => chip(kind.id, kind.label, kind.n))}
    </View>
  );
}

const DRAWN = 34;
const styles = StyleSheet.create({
  row: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  chip: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: DRAWN, paddingHorizontal: 13, borderRadius: radius.full, borderCurve: "continuous" },
  count: { fontVariant: ["tabular-nums"] },
});
