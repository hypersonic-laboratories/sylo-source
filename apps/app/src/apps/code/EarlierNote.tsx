/**
 * What the top of a thread says while the page above it is on its way, or did not come and is asked for again: a small pill under the header, over the rows and
 * touching none of them (nothing in the list moves for it), so the top is never silent while earlier messages are being read in.
 */
import { t } from "@lingui/core/macro";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { Text } from "@/ui";

export function EarlierNote({ failing, top }: { readonly failing: boolean; readonly top: number }) {
  useLanguageUpdates();
  const { colors, elevation } = useTheme();
  const words = failing ? t`Could not load earlier messages. Trying again.` : t`Loading earlier messages`;
  return (
    <View pointerEvents="none" style={[styles.wrap, { top }]}>
      <View
        testID="code-earlier-note"
        accessibilityRole="progressbar"
        accessibilityLabel={words}
        accessibilityLiveRegion="polite"
        style={[styles.pill, { backgroundColor: colors.bg.surface, boxShadow: elevation.card }]}
      >
        {failing ? null : <ActivityIndicator size="small" color={colors.text.secondary} />}
        <Text variant="footnote" color="secondary">
          {words}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: "absolute", left: 0, right: 0, alignItems: "center" },
  pill: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, paddingVertical: 8, borderRadius: radius.full },
});
