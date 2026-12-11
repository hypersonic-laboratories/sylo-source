/**
 * What a thread with nothing to show yet draws while its first answer is on the way: the chat's bones at the foot, and after `STILL_READING_MS` one quiet line under the header
 * saying the computer is still being read from. Both go the moment the first rows are drawn (the caller stops drawing this), so a slow open is never a bare canvas.
 */
import { t } from "@lingui/core/macro";
import { useEffect, useState } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { radius, useTheme } from "@/design";
import { ThreadWait } from "@/features/chat/ThreadWait";
import { useLanguageUpdates } from "@/i18n/updates";
import { Text } from "@/ui";

export const STILL_READING_MS = 8000;
export const stillReadingWords = (host: string): string => t`Still reading from ${host}`;

export function StillReading({ host, top }: { readonly host: string; readonly top: number }) {
  useLanguageUpdates();
  const { colors, elevation } = useTheme();
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setSlow(true), STILL_READING_MS);
    return () => clearTimeout(timer);
  }, []);
  const words = stillReadingWords(host);
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none" testID="code-thread-loading">
      <ThreadWait foot="rows" />
      {slow ? (
        <View style={[styles.wrap, { top }]}>
          <View
            testID="code-still-reading"
            accessibilityRole="progressbar"
            accessibilityLabel={words}
            accessibilityLiveRegion="polite"
            style={[styles.pill, { backgroundColor: colors.bg.surface, boxShadow: elevation.card }]}
          >
            <ActivityIndicator size="small" color={colors.text.secondary} />
            <Text variant="footnote" color="secondary">
              {words}
            </Text>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { position: "absolute", left: 0, right: 0, alignItems: "center" },
  pill: { flexDirection: "row", alignItems: "center", gap: 8, paddingHorizontal: 14, paddingVertical: 8, borderRadius: radius.full },
});
