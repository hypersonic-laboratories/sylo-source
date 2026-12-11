/**
 * KindChips: the map's legend, and its filter. One chip per group of kinds that has pages, each with
 * the dots of its kinds' colours (a kind's colour always sits beside its name).
 *
 *   ( All )  ( ●● People 6 )  ( ● Places 4 )  ( ●●● Plans 3 )  ( ●● Work 4 )  ( ● Interests 2 )
 *
 * Picking a group lights its pages on the map and narrows the index to it; picking it again (or
 * All) shows everything. The picked chip takes your blue (accent.subtle + accent.text). `select`
 * haptic. Chips scroll sideways when they don't fit; they never wrap into a second row.
 */

import { t } from "@lingui/core/macro";
import { ScrollView, StyleSheet, View } from "react-native";
import { layout, radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import type { PageEntry } from "./pages/source";
import { inIndex } from "./pages/view";
import { GROUPS, type Group, groupOf, kindColor } from "./palette";

export function KindChips({
  pages,
  focus,
  onFocus,
}: {
  pages: readonly (Pick<PageEntry, "id" | "kind" | "name"> & { lead?: unknown; article?: unknown })[];
  focus: Group | null;
  onFocus: (g: Group | null) => void;
}) {
  useLanguageUpdates();
  const { colors, scheme } = useTheme();
  const groups = GROUPS.map((g) => {
    const mine = pages.filter((p) => inIndex(p) && groupOf(p) === g.id);
    const kinds = g.kinds.filter((k) => mine.some((p) => p.kind === k));
    return { ...g, count: mine.length, kinds };
  }).filter((g) => g.count > 0);

  const chip = (id: Group | null, label: string, count: number | null, dots: string[]) => {
    const on = focus === id;
    return (
      <PressableScale
        key={id ?? "all"}
        onPress={() => onFocus(on && id ? null : id)}
        haptic="select"
        pressScale="pressSmall"
        accessibilityRole="button"
        accessibilityState={{ selected: on }}
        accessibilityLabel={count === null ? label : `${label}, ${count}`}
        hitSlop={6}
        containerStyle={styles.hit}
        style={[
          styles.chip,
          { backgroundColor: on ? colors.accent.subtle : colors.bg.sunken, boxShadow: on ? `inset 0 0 0 1px ${colors.accent.border}` : undefined },
        ]}
      >
        {dots.length ? (
          <View style={styles.dots}>
            {dots.map((c, i) => (
              <View key={c} style={[styles.dot, { backgroundColor: c, marginStart: i ? -3 : 0, borderColor: on ? colors.bg.canvas : colors.bg.sunken }]} />
            ))}
          </View>
        ) : null}
        <Text variant="subheadline.strong" style={{ color: on ? colors.accent.text : colors.text.primary }}>
          {label}
        </Text>
        {count !== null ? (
          <Text variant="subheadline" style={[styles.count, { color: on ? colors.accent.text : colors.text.tertiary }]}>
            {String(count)}
          </Text>
        ) : null}
      </PressableScale>
    );
  };

  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row} style={styles.scroller} accessibilityRole="tablist">
      {chip(null, t`All`, null, [])}
      {groups.map((g) =>
        chip(
          g.id,
          g.label,
          g.count,
          g.kinds.map((k) => kindColor(k, scheme)),
        ),
      )}
    </ScrollView>
  );
}

// the drawn chip is 34 dp and sits centred in a 44 dp press box that the row really takes: a box that overlapped its neighbour
// through a negative margin was clipped to 34 dp by the scroll view, which is what a screen reader and a UI dump read.
const DRAWN = 34;

const styles = StyleSheet.create({
  // why the negative margin: chips scroll to the screen's edge (content bleeds) but start on the gutter.
  scroller: { marginHorizontal: -layout.gutter.compact, flexGrow: 0 },
  row: { gap: 8, paddingHorizontal: layout.gutter.compact },
  hit: { minHeight: layout.hit, justifyContent: "center" },
  chip: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: DRAWN, paddingHorizontal: 13, borderRadius: radius.full, borderCurve: "continuous" },
  dots: { flexDirection: "row", alignItems: "center" },
  dot: { width: 9, height: 9, borderRadius: 5, borderWidth: 1.5 },
  count: { fontVariant: ["tabular-nums"] },
});
