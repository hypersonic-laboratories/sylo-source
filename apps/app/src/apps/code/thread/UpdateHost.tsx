/** A computer whose Sylo is older than the one that sends by session id: its sessions read here, and sending needs its update (the desktop app updates itself, so this passes in minutes). */
import { t } from "@lingui/core/macro";
import { StyleSheet, View } from "react-native";
import { radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/updates";
import { Text } from "@/ui";

export const updateWords = (hostName: string): string => t`Update Sylo on ${hostName} to send from here.`;

export function UpdateHost({ hostName }: { hostName: string }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <View style={[styles.card, { backgroundColor: colors.bg.sunken }]} accessibilityRole="alert">
      <Text variant="footnote" color="secondary">
        {updateWords(hostName)}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { paddingVertical: 10, paddingHorizontal: 14, borderRadius: radius.row, marginBottom: 8 },
});
