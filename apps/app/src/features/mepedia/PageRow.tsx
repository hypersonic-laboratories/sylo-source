/**
 * PageRow: one page in a list (the index, a page's connections). A flat row on the canvas: the
 * page's disc, its name, and what it is to you; a tap opens it.
 *
 *   (M)  Maya                                   ›
 *        Your daughter · 5 lines
 *
 * `detail` replaces the second line (a connection says how it's related: "Her other parent").
 * One element for VoiceOver. Press: .98 (row > 200 pt).
 */

import { t } from "@lingui/core/macro";
import { SymbolView } from "expo-symbols";
import { StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { useFontScale } from "../../ui/useFontScale";
import { PageAvatar } from "./PageAvatar";
import type { PageEntry } from "./pages/source";

export const ROW_AVATAR = 40;
export const ROW_GAP = 14;
/** From this text scale a row's disc sits at the top, with its first line (the Toast's switch, xxxLarge). */
export const AX_TOP = 1.35;

export function PageRow({
  page,
  detail,
  onOpen,
  onHover,
  size = ROW_AVATAR,
  inset = 0,
  hint,
}: {
  page: PageEntry;
  detail?: string;
  onOpen: () => void;
  /** Web: the pointer came onto the row or left it (the panel's rows light their globe on the map). */
  onHover?: (inside: boolean) => void;
  size?: number;
  /** Side padding, where the row sits inside a card rather than on the canvas. */
  inset?: number;
  hint?: string;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  // at the largest sizes a row is many lines tall: the disc keeps to its name instead of floating mid-row
  const tall = useFontScale() >= AX_TOP;
  const second = detail ?? page.second;
  return (
    <PressableScale
      onPress={onOpen}
      onHoverIn={onHover ? () => onHover(true) : undefined}
      onHoverOut={onHover ? () => onHover(false) : undefined}
      pressScale="pressLarge"
      accessibilityRole="link"
      accessibilityLabel={`${page.name}. ${second}`}
      accessibilityHint={hint ?? t`Opens the page`}
      style={[styles.row, tall && styles.rowTall, inset > 0 && { paddingHorizontal: inset }]}
    >
      <PageAvatar page={page} size={size} />
      <View style={styles.body}>
        {/* at the largest sizes every word wraps (one line clipped "Casa Lu…") */}
        <Text variant="headline" numberOfLines={tall ? undefined : 1}>
          {page.name}
        </Text>
        <Text variant="subheadline" color="secondary" numberOfLines={tall ? undefined : 2} style={styles.tabular}>
          {second}
        </Text>
      </View>
      <SymbolView
        name={{ ios: "chevron.right", android: "chevron_right", web: "chevron_right" }}
        size={12}
        weight="semibold"
        tintColor={colors.text.tertiary}
        style={styles.chevron}
      />
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: ROW_GAP, paddingVertical: 10 },
  rowTall: { alignItems: "flex-start" },
  body: { flex: 1, minWidth: 0, gap: 1 },
  chevron: { width: 12, height: 12 },
  tabular: { fontVariant: ["tabular-nums"] },
});
