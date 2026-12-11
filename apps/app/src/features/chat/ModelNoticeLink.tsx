/**
 * The way from a model-trouble line to Model settings: one quiet chip under the line ("Model settings ›"), the size and look of the started-task chip.
 * What the line itself says is the server's (./model-notice.ts); this only opens the page where the person switches provider or model.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { StyleSheet, View } from "react-native";
import { radius, useTheme } from "@/design";
import { openModelPage } from "@/features/settings/model-routes";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";

const NEXT: SymbolViewProps["name"] = { ios: "chevron.right", android: "chevron_right", web: "chevron_right" };

export function ModelNoticeLink() {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <View style={styles.row}>
      <PressableScale
        onPress={openModelPage}
        accessibilityRole="link"
        accessibilityLabel={t`Model settings`}
        accessibilityHint={t`Switch to a different provider or model`}
        pressScale="press"
        testID="model-notice-link"
        containerStyle={styles.hit}
        style={[styles.chip, { backgroundColor: colors.bg.muted }]}
      >
        <Text variant="subheadline" color="secondary" numberOfLines={1}>
          <Trans>Model settings</Trans>
        </Text>
        <SymbolView name={NEXT} size={12} weight="semibold" tintColor={colors.text.secondary} />
      </PressableScale>
    </View>
  );
}

const styles = StyleSheet.create({
  row: { alignItems: "flex-start" },
  chip: { flexDirection: "row", alignItems: "center", gap: 6, minHeight: 36, paddingHorizontal: 14, borderRadius: radius.full, borderCurve: "continuous" },
  // the chip is 36 pt tall and takes its room in the list as 36: the touch box around it is PressableScale's hitSlop (8 either way = 52), not layout,
  // so the row has no space of its own (./row-gap)
  hit: { maxWidth: "100%" },
});
