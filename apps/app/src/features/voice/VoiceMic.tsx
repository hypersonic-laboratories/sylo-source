/**
 * The mic in the composer's trailing slot. A tap starts recording: the capsule turns into the pill (./VoiceRecorderBar.tsx), whose buttons
 * stop, send or discard it. It is only ever on screen while no take is on.
 */

import { SymbolView } from "expo-symbols";
import { StyleSheet } from "react-native";
import { markStart } from "@/core/perf/marks";
import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale } from "@/ui";

import { HIT, INSET, SLOT } from "./geometry";
import { micHint, micLabel } from "./phrases";
import { warmRecorder } from "./recorder";
import type { VoiceTake } from "./use-voice-take";

export function VoiceMic({ take, focusable = true }: { take: VoiceTake; focusable?: boolean }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  return (
    <PressableScale
      onPressIn={() => warmRecorder(true)}
      onPress={() => {
        markStart("voice");
        void take.controller.start();
      }}
      pressScale="pressSmall"
      focusable={focusable}
      accessibilityRole="button"
      accessibilityLabel={micLabel()}
      accessibilityHint={micHint()}
      containerStyle={styles.hit}
      style={[styles.disc, { backgroundColor: colors.bg.muted }]}
      testID="voice-mic"
    >
      <SymbolView name={{ ios: "mic.fill", android: "mic", web: "mic" }} size={17} weight="bold" tintColor={colors.text.secondary} />
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  hit: { width: HIT, height: HIT, padding: INSET },
  disc: { width: SLOT, height: SLOT, borderRadius: SLOT / 2, alignItems: "center", justifyContent: "center" },
});
