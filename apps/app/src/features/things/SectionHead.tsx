/**
 * A Tasks section's heading, which is also the control that folds the section: a coloured dot, the name with its count, and a chevron. The heading holds
 * the button, so both are heard. Now, To Do, Routines and Done are all headed with this one.
 */

import { t } from "@lingui/core/macro";
import { SymbolView } from "expo-symbols";
import { StyleSheet, View } from "react-native";
import { layout, useTheme, withAlpha } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { MARK_COL, MARK_GAP } from "./row-layout";
import { sectionWords } from "./tasks";

/** A second-level heading (react-native-web renders it <h2>; native ignores the level). */
const H2 = { "aria-level": 2 } as object;

export function SectionHead({
  title,
  count,
  dot,
  tone,
  open,
  onPress,
}: {
  title: string;
  count: number;
  /** The dot's colour. */
  dot: string;
  tone: "accent" | "success" | "secondary";
  open: boolean;
  onPress: () => void;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <View accessibilityRole="header" {...H2}>
      <PressableScale
        onPress={onPress}
        pressScale="pressLarge"
        accessibilityRole="button"
        accessibilityLabel={sectionWords(title, count)}
        accessibilityState={{ expanded: open }}
        accessibilityHint={open ? t`Folds this section` : t`Shows this section`}
        style={styles.head}
      >
        <View style={[styles.dotRing, { backgroundColor: withAlpha(dot, 0.2) }]}>
          <View style={[styles.dot, { backgroundColor: dot }]} />
        </View>
        <Text variant="headline" color={tone} style={styles.title}>
          {title}
        </Text>
        {count > 0 ? (
          <Text variant="headline" color="tertiary" style={styles.count}>
            {count}
          </Text>
        ) : null}
        <View style={styles.grow} />
        <SymbolView
          name={
            open
              ? { ios: "chevron.down", android: "expand_more", web: "expand_more" }
              : { ios: "chevron.right", android: "chevron_right", web: "chevron_right" }
          }
          size={12}
          weight="semibold"
          tintColor={colors.text.tertiary}
          style={styles.chevron}
        />
      </PressableScale>
    </View>
  );
}

const DOT = 8;
const styles = StyleSheet.create({
  // the heading's mark sits in the rows' mark column, so a section and its tasks line up down the left edge
  head: { flexDirection: "row", alignItems: "center", gap: MARK_GAP, minHeight: layout.hit },
  dotRing: { width: MARK_COL, height: MARK_COL, borderRadius: MARK_COL / 2, alignItems: "center", justifyContent: "center" },
  dot: { width: DOT, height: DOT, borderRadius: DOT / 2 },
  title: { fontWeight: "600" },
  count: { fontWeight: "500", fontVariant: ["tabular-nums"] },
  grow: { flex: 1 },
  chevron: { width: 12, height: 12 },
});
