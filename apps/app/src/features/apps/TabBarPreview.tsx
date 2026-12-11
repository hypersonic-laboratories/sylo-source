/**
 * The tab bar as it will look: a capsule of the Tab bar group's glyphs in order, Main chat lit, as the bar draws them. It is the real bar's
 * shape and spacing at its size, and it follows the group as the list below changes (a drop, a move from a menu). A line under it says when
 * the bar was full and an app made room (`hint`); that line is in the flow, as tall as its words at the person's text size (./hint-layout.ts), and
 * drawn only while it has something to say.
 *
 *   ( ◉ chat  ◌ ideas  ◌ feed  ◌ tasks  ◌ drive )
 *   The tab bar is full. Drive moves to your sidebar.
 */

import { t } from "@lingui/core/macro";
import { StyleSheet, View } from "react-native";
import { nav, navMaterial, radius, useTheme } from "@/design";
import { useWellFill } from "@/features/settings/shell/dialog";
import { useLanguageUpdates } from "@/i18n/updates";
import type { AppId } from "@/nav/apps";
import type { Surface } from "@/nav/surface";
import { AppGlyph } from "@/nav/sylonav/AppGlyph";
import { Text } from "@/ui";
import { hintLayout } from "./hint-layout";

const SLOT_W = 60;

export function TabBarPreview({ ids, labels, hint, surface }: { ids: readonly AppId[]; labels: string; hint: string | null; surface: Surface }) {
  useLanguageUpdates();
  const { colors, elevation, isDark } = useTheme();
  const well = useWellFill();
  const i = isDark ? 1 : 0;
  // beside the rail there is no tab bar to show (the rail is a column down the window's edge, in view while this is open): only the line about a full dock
  const bar = surface === "bar";
  return (
    <View style={bar ? styles.block : styles.railBlock}>
      {bar ? (
        <View
          accessible
          accessibilityRole="image"
          accessibilityLabel={t`Your tab bar: ${labels}`}
          testID="manage-preview"
          style={[styles.capsule, { backgroundColor: well, boxShadow: `${elevation.pill}, inset 0 0 0 1px ${colors.border.subtle}` }]}
        >
          {ids.map((id, index) => (
            <View key={id} style={[styles.slot, index === 0 && { backgroundColor: navMaterial.indicator[i], boxShadow: navMaterial.indicatorRim[i] }]}>
              <AppGlyph id={id} selected={index === 0} size={nav.icon} instant />
            </View>
          ))}
        </View>
      ) : null}
      {hint ? (
        <View style={hintLayout.box}>
          <Text variant="footnote" testID="manage-hint" style={[hintLayout.text, { color: colors.text.primary }]} accessibilityLiveRegion="polite">
            {hint}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  block: { alignItems: "center", marginBottom: 8 },
  // the slots give way together where six of them (Android's bar) are wider than a narrow sheet
  capsule: {
    flexDirection: "row",
    alignItems: "center",
    padding: nav.pad,
    height: nav.bar,
    borderRadius: radius.full,
    minWidth: SLOT_W + nav.pad * 2,
    maxWidth: "100%",
  },
  slot: { width: SLOT_W, flexShrink: 1, height: nav.bar - nav.pad * 2, borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  railBlock: { marginBottom: 8 },
});
