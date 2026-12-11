/**
 * The Drive's way into Trash: a row at the foot of its top level (testID `trash-entry`). It says how much is in Trash once that has been read, and otherwise how long
 * deleted items are kept.
 */
import { plural, t } from "@lingui/core/macro";
import { TRASH_DAYS } from "@sylo/protocol/client/files";
import { type Href, router } from "expo-router";
import { StyleSheet, View } from "react-native";
import { layout, radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { Glyph } from "./DriveFolders";
import { useLibrary } from "./store";

export function TrashEntry() {
  useLanguageUpdates();
  const { colors } = useTheme();
  const count = useLibrary((s) => (s.trash.read ? s.trash.files.length + s.trash.folders.length : undefined));
  const days = TRASH_DAYS;
  const line = count ? plural(count, { one: "# item", other: "# items" }) : t`Deleted items are kept for ${days} days`;
  return (
    <PressableScale
      testID="trash-entry"
      onPress={() => router.push("/drive/trash" as Href)}
      pressScale="pressLarge"
      accessibilityRole="button"
      accessibilityLabel={`${t`Trash`}, ${line}`}
      style={[styles.row, { backgroundColor: colors.bg.surface, borderColor: colors.border.subtle }]}
    >
      <Glyph ios="trash" web="delete" size={22} tint={colors.text.secondary} weight="regular" />
      <View style={styles.fill}>
        <Text variant="headline">{t`Trash`}</Text>
        <Text variant="footnote" color="secondary">
          {line}
        </Text>
      </View>
      <Glyph ios="chevron.right" web="chevron_right" size={16} tint={colors.text.tertiary} weight="semibold" />
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: 14,
    minHeight: layout.hit,
    paddingVertical: 12,
    paddingHorizontal: 16,
    marginBottom: 16,
    borderRadius: radius.tile,
    borderCurve: "continuous",
    borderWidth: StyleSheet.hairlineWidth,
  },
});
