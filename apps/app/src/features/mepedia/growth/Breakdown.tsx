/**
 * What the period's facts were about: one stacked bar, a slice for each kind of page a fact sits on (person, project, place, decision, idea,
 * work, …), and under it a legend with each kind's share. The kinds are the fact model's own, in the pages' own colours; a sensitive fact is a
 * "Private" slice, since it names no kind.
 *
 *   ▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇▇
 *   ● Person 39%   ● Project 21%   ● Place 15%   ● Decision 8%
 */
import { t } from "@lingui/core/macro";
import { memo } from "react";
import { StyleSheet, View } from "react-native";

import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { Text } from "@/ui";

import { kindColor } from "../palette";
import { KIND_WORD } from "../words";
import type { KindKey } from "./aggregate";

/** The legend names this many kinds; the rest are one "Other" entry, so it never grows past a couple of lines. */
export const LEGEND = 5;

export type Slice = { key: string; label: string; n: number; kind: KindKey | "other" };

/** The slices to draw: the kinds as they are, the smallest folded into "Other" past `LEGEND`. */
export function slicesOf(kinds: readonly { kind: KindKey; n: number }[]): Slice[] {
  const label = (kind: KindKey) => (kind === "private" ? t`Private` : KIND_WORD[kind]);
  const named = kinds
    .slice(0, kinds.length > LEGEND ? LEGEND - 1 : LEGEND)
    .map((each) => ({ key: each.kind, label: label(each.kind), n: each.n, kind: each.kind }));
  const rest = kinds.slice(named.length).reduce((sum, each) => sum + each.n, 0);
  return rest > 0 ? [...named, { key: "other", label: t`Other`, n: rest, kind: "other" as const }] : named;
}

export const Breakdown = memo(function Breakdown({ kinds }: { kinds: readonly { kind: KindKey; n: number }[] }) {
  useLanguageUpdates();
  const { colors, scheme } = useTheme();
  const slices = slicesOf(kinds);
  const total = Math.max(
    1,
    slices.reduce((sum, each) => sum + each.n, 0),
  );
  const color = (kind: Slice["kind"]) => (kind === "other" || kind === "private" ? colors.text.tertiary : kindColor(kind, scheme));
  const words = slices.map((each) => `${each.label} ${Math.round((each.n / total) * 100)}%`).join(", ");
  return (
    <View style={styles.box} accessible accessibilityLabel={t`What the facts were about: ${words}`}>
      <View style={styles.stack}>
        {slices.map((each) => (
          <View key={each.key} style={{ flexGrow: each.n, flexBasis: 0, minWidth: 3, height: 10, backgroundColor: color(each.kind) }} />
        ))}
      </View>
      <View style={styles.legend}>
        {slices.map((each) => (
          <View key={each.key} style={styles.item}>
            <View style={[styles.dot, { backgroundColor: color(each.kind) }]} />
            <Text variant="footnote" color="secondary">
              {each.label}
            </Text>
            <Text variant="footnote" style={styles.tabular}>
              {Math.round((each.n / total) * 100)}%
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
});

const styles = StyleSheet.create({
  box: { gap: 10 },
  stack: { flexDirection: "row", borderRadius: 5, overflow: "hidden", gap: 2 },
  legend: { flexDirection: "row", flexWrap: "wrap", columnGap: 16, rowGap: 6 },
  item: { flexDirection: "row", alignItems: "center", gap: 6 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  tabular: { fontVariant: ["tabular-nums"] },
});
