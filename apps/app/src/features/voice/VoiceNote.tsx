/**
 * One line at the top of the capsule for what a take needs to say: why a take could not be made or was dropped, with a way to mend a blocked
 * microphone. It goes by itself, or the person closes it.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { SymbolView } from "expo-symbols";
import { useEffect } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { canWriteAgain, failureWords, opensSettings, unwrittenWords, writeAgainLabel } from "./phrases";
import { openMicSettings } from "./recorder";
import { useVoiceUi } from "./ui-state";

const FAILURE_MS = 6000;

export function VoiceNote() {
  useLanguageUpdates();
  const { colors } = useTheme();
  const failure = useVoiceUi((s) => s.failure);
  const phase = useVoiceUi((s) => s.phase);
  const dismiss = useVoiceUi((s) => s.dismiss);
  const unwritten = useVoiceUi((s) => s.unwritten);
  const writeAgain = useVoiceUi((s) => s.writeAgain);
  const dismissUnwritten = useVoiceUi((s) => s.dismissUnwritten);

  const failed = phase === "error" && failure !== undefined;
  const mends = failed && opensSettings(failure);
  useEffect(() => {
    if (!failed || mends) return;
    const timer = setTimeout(dismiss, FAILURE_MS);
    return () => clearTimeout(timer);
  }, [failed, mends, dismiss]);

  // a take that could not be written down is kept in hand: the line says so, and offers another try where one could work
  if (phase === "stopped" && unwritten !== undefined) {
    return (
      <View style={styles.line} accessibilityRole="alert" accessibilityLiveRegion="polite" testID="voice-unwritten">
        <SymbolView name={{ ios: "exclamationmark.circle", android: "error_outline", web: "error_outline" }} size={14} tintColor={colors.status.dangerText} />
        <Text variant="footnote" color="secondary" style={styles.words}>
          {unwrittenWords(unwritten)}
        </Text>
        {canWriteAgain(unwritten) ? (
          <PressableScale
            onPress={writeAgain}
            pressScale="pressSmall"
            accessibilityRole="button"
            accessibilityLabel={writeAgainLabel()}
            containerStyle={styles.action}
            testID="voice-write-again"
          >
            <Text variant="footnote" color="accent">
              <Trans>Try again</Trans>
            </Text>
          </PressableScale>
        ) : null}
        <PressableScale onPress={dismissUnwritten} pressScale="pressSmall" accessibilityLabel={t`Dismiss`} containerStyle={styles.action}>
          <SymbolView name={{ ios: "xmark", android: "close", web: "close" }} size={12} weight="semibold" tintColor={colors.text.tertiary} />
        </PressableScale>
      </View>
    );
  }
  if (failed) {
    const words = failureWords(failure, Platform.OS === "web");
    return (
      <View style={styles.line} accessibilityRole="alert" accessibilityLiveRegion="polite">
        <SymbolView name={{ ios: "mic.slash.fill", android: "mic_off", web: "mic_off" }} size={14} tintColor={colors.status.dangerText} />
        <Text variant="footnote" color="secondary" style={styles.words}>
          {words}
        </Text>
        {mends && Platform.OS !== "web" ? (
          <PressableScale
            onPress={openMicSettings}
            pressScale="pressSmall"
            accessibilityRole="button"
            accessibilityLabel={t`Open Settings`}
            containerStyle={styles.action}
          >
            <Text variant="footnote" color="accent">
              <Trans>Open Settings</Trans>
            </Text>
          </PressableScale>
        ) : null}
        <PressableScale onPress={dismiss} pressScale="pressSmall" accessibilityLabel={t`Dismiss`} containerStyle={styles.action}>
          <SymbolView name={{ ios: "xmark", android: "close", web: "close" }} size={12} weight="semibold" tintColor={colors.text.tertiary} />
        </PressableScale>
      </View>
    );
  }
  return null;
}

const styles = StyleSheet.create({
  line: { flexDirection: "row", alignItems: "center", gap: 8, paddingStart: 16, paddingEnd: 8, paddingTop: 8 },
  words: { flex: 1 },
  action: { minHeight: 32, minWidth: 32, alignItems: "center", justifyContent: "center" },
});
