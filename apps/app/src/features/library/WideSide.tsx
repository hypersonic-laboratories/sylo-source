/** The desktop shell's Drive: the grid and list toggle, and the list's column heads. */
import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { StyleSheet, View } from "react-native";

import { radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { Glyph } from "./DriveFolders";
import type { DriveView } from "./drive-view";

export function ViewToggle({ view, onView }: { view: DriveView; onView: (v: DriveView) => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const seg = (v: DriveView, ios: string, web: string, label: string) => {
    const on = view === v;
    return (
      <PressableScale
        onPress={() => onView(v)}
        pressScale="pressSmall"
        accessibilityRole="radio"
        accessibilityState={{ checked: on }}
        accessibilityLabel={label}
        style={[styles.seg, on && { backgroundColor: colors.bg.surface, boxShadow: `inset 0 0 0 1px ${colors.border.subtle}` }]}
      >
        <Glyph ios={ios} web={web} size={17} tint={on ? colors.text.primary : colors.text.tertiary} />
      </PressableScale>
    );
  };
  return (
    <View style={[styles.toggle, { backgroundColor: colors.bg.sunken }]} accessibilityRole="radiogroup" aria-label={t`View`}>
      {seg("grid", "square.grid.2x2", "grid_view", t`Grid`)}
      {seg("list", "list.bullet", "view_list", t`List`)}
    </View>
  );
}

export function ListHead({ columns }: { columns: { from: boolean; when: boolean } }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <View style={[styles.listHead, { borderBottomColor: colors.separator }]} aria-hidden>
      <Text variant="caption.strong" color="tertiary" style={styles.headName}>
        <Trans>Name</Trans>
      </Text>
      {columns.from ? (
        <Text variant="caption.strong" color="tertiary" style={styles.headFrom}>
          <Trans context="where a file came from">From</Trans>
        </Text>
      ) : null}
      {columns.when ? (
        <Text variant="caption.strong" color="tertiary" style={styles.headWhen}>
          <Trans>Added</Trans>
        </Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  toggle: { flexDirection: "row", padding: 3, borderRadius: radius.tile, gap: 2 },
  seg: { width: 36, height: 30, borderRadius: radius.tile - 3, alignItems: "center", justifyContent: "center" },
  listHead: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 6,
    paddingBottom: 8,
    marginBottom: 4,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headName: { flex: 1, paddingStart: 36 + 12 },
  headFrom: { width: 168 },
  headWhen: { width: 76, textAlign: "right" },
});
