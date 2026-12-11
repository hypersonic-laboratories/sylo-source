/**
 * An audio file in the thread: a round play button, the name, a waveform that fills as it plays and one line under it. It plays through the app's one audio
 * session, so the global player shows it at once and keeps it across every tab; the card shows where the session is whenever this file is its item.
 */
import { t } from "@lingui/core/macro";
import type { AttachmentRef } from "@sylo/protocol/client/attachments";
import { SymbolView } from "expo-symbols";
import { StyleSheet, View } from "react-native";

import { shareOf } from "@/audio/dock-model";
import { attachmentItem, driveItem } from "@/audio/items";
import { useAudioNow } from "@/audio/now-playing";
import { toggleAudio } from "@/audio/play-audio";
import { radius, useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { audioSourceOf, cardKey, cardLine } from "./audio-card";
import { useDesk } from "./desk";
import { fileCard } from "./model";

const WAVE = [5, 9, 14, 8, 12, 18, 11, 6, 13, 17, 9, 14, 7, 11, 16, 10, 6, 12, 15, 8, 5, 10, 13, 7, 11, 16, 9, 6, 12, 8, 5, 9];

export function AudioCard({ file, onOpen }: { file: AttachmentRef; onOpen: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const held = useDesk((d) => d.held[file.id]?.source !== undefined);
  const source = audioSourceOf(file, held);
  const state = useAudioNow((s) => s.state);
  const current = state?.current;
  const here =
    source !== undefined && current !== undefined && `${current.source?.kind ?? "file"}:${current.id}` === cardKey(source) && state?.status !== "idle";
  const playing = here && (state?.status === "playing" || state?.status === "loading");
  const share = here && state ? shareOf(state.positionMs, current?.durationMs ?? 0) : 0;
  const card = fileCard(file);
  const press = () => {
    if (source === undefined) {
      onOpen();
      return;
    }
    const facts = { id: source.id, name: file.name, sizeBytes: file.size, origin: { app: "chat", href: "/chat" } } as const;
    void (async () => {
      const item = source.kind === "file" ? await driveItem(facts) : attachmentItem(facts);
      if (item === undefined) onOpen();
      else await toggleAudio(item);
    })();
  };
  const line = cardLine({ here, playing, positionMs: state?.positionMs ?? 0, durationMs: current?.durationMs ?? 0, resting: card.detail });
  return (
    <View style={[styles.card, { backgroundColor: colors.bubble.themBg }]} testID="audio-card">
      <PressableScale
        onPress={press}
        accessibilityRole="button"
        accessibilityLabel={playing ? t`Pause ${file.name}` : t`Play ${file.name}`}
        style={[styles.play, { backgroundColor: colors.accent.solid }]}
        testID="audio-card-play"
      >
        <SymbolView
          name={{ ios: playing ? "pause.fill" : "play.fill", android: playing ? "pause" : "play_arrow", web: playing ? "pause" : "play_arrow" } as never}
          size={22}
          tintColor="#FFFFFF"
        />
      </PressableScale>
      <View style={styles.words}>
        <Text variant="subheadline.strong" numberOfLines={1}>
          {card.name}
        </Text>
        <View style={styles.wave} accessibilityElementsHidden importantForAccessibility="no">
          {WAVE.map((h, i) => (
            <View
              key={i}
              style={{ width: 3, height: h, borderRadius: 2, backgroundColor: i / WAVE.length < share ? colors.accent.solid : colors.border.strong }}
            />
          ))}
        </View>
        <Text variant="caption" color="secondary" numberOfLines={1} testID="audio-card-line">
          {line}
        </Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  card: { width: 292, maxWidth: "100%", flexDirection: "row", alignItems: "center", gap: 12, borderRadius: radius.bubble, padding: 10, paddingRight: 14 },
  play: { width: 44, height: 44, borderRadius: radius.full, alignItems: "center", justifyContent: "center" },
  words: { flex: 1, minWidth: 0 },
  wave: { flexDirection: "row", alignItems: "center", gap: 2, height: 20, marginTop: 2, overflow: "hidden" },
});
