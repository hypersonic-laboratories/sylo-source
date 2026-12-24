/**
 * The voice part of one of your message bubbles: a play button, the level bars with how much has played, the clock and the speed, with the
 * transcript (the bubble's own words) under it. The words are what your Sylo reads. A take still on its way is dimmed, and one turned away
 * says why under the bubble with a way to send it again. Playback is the app's one (./live.ts), so a clip goes on if its row scrolls away.
 */

import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { SymbolView } from "expo-symbols";
import { useMemo, useState } from "react";
import { ActivityIndicator, type LayoutChangeEvent, Pressable, StyleSheet, View } from "react-native";
import { useTheme, withAlpha } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { bubbleView, seekFraction } from "./bubble-model";
import { clipBarCount, clipBars } from "./level";
import { voiceDesk } from "./link";
import { playback, usePlayback } from "./live";
import type { VoiceInfo } from "./types";

const PLAY = 36;
const BAR_H = 26;

const positionWords = (clock: string, seconds: number) => plural(seconds, { one: `${clock} of # second`, other: `${clock} of # seconds` });

export function VoiceHeader({ id, voice }: { id: string; voice: VoiceInfo }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const view = usePlayback(id);
  const model = bubbleView(voice, view, voice.clip !== undefined && playback.isGone(voice.clip));
  const ink = colors.bubble.meText;
  const [width, setWidth] = useState(0);
  const bars = useMemo(() => clipBars(voice.clip ?? id, clipBarCount(voice.ms)), [voice.clip, voice.ms, id]);
  const toggle = () => {
    if (voice.clip !== undefined) void playback.toggle(id, voice.clip, voice.ms);
  };
  const onBars = (x: number) => {
    // a tap on the bars of the one that is loaded moves within it; on another it plays
    if (model.showRate) playback.seek(id, seekFraction(x, width));
    else toggle();
  };

  return (
    <View style={styles.head}>
      {model.status === "ready" && model.playable ? (
        <PressableScale
          onPress={toggle}
          pressScale="pressSmall"
          accessibilityLabel={model.playLabel}
          accessibilityHint={model.glyph === "play" ? t`Plays this voice message` : undefined}
          containerStyle={styles.playHit}
          style={[styles.play, { backgroundColor: ink }]}
        >
          {model.glyph === "loading" ? (
            <ActivityIndicator size="small" color={colors.bubble.meBg} />
          ) : (
            <SymbolView
              name={
                model.glyph === "pause"
                  ? { ios: "pause.fill", android: "pause", web: "pause" }
                  : model.glyph === "retry"
                    ? { ios: "arrow.clockwise", android: "refresh", web: "refresh" }
                    : { ios: "play.fill", android: "play_arrow", web: "play_arrow" }
              }
              size={16}
              tintColor={colors.bubble.meBg}
            />
          )}
        </PressableScale>
      ) : (
        <View style={[styles.play, { backgroundColor: withAlpha(ink, 0.22) }]}>
          <SymbolView name={{ ios: "waveform", android: "graphic_eq", web: "graphic_eq" }} size={16} tintColor={ink} />
        </View>
      )}
      <Pressable
        onPress={(e) => onBars(e.nativeEvent.locationX)}
        disabled={!model.playable}
        onLayout={(e: LayoutChangeEvent) => setWidth(e.nativeEvent.layout.width)}
        style={styles.bars}
        accessible={model.playable && model.showRate}
        accessibilityRole="adjustable"
        accessibilityLabel={t`Position in the voice message`}
        accessibilityValue={{ text: positionWords(model.clock, voice.ms >= 1000 ? Math.round(voice.ms / 1000) : 1) }}
        accessibilityActions={[{ name: "increment" }, { name: "decrement" }]}
        onAccessibilityAction={(e) => playback.seek(id, view.progress + (e.nativeEvent.actionName === "increment" ? 0.1 : -0.1))}
      >
        {bars.map((h, i) => (
          <View
            key={i}
            style={[
              styles.bar,
              { height: Math.max(3, h * BAR_H), backgroundColor: ink, opacity: i / bars.length < model.played ? 1 : model.status === "ready" ? 0.5 : 0.35 },
            ]}
          />
        ))}
      </Pressable>
      <View style={styles.meta}>
        <Text variant="footnote" style={[styles.clock, { color: ink }]}>
          {model.status === "sending" ? t`Sending` : model.clock}
        </Text>
        {model.showRate ? (
          <PressableScale
            onPress={() => playback.cycleRate()}
            pressScale="pressSmall"
            accessibilityLabel={t`Speed ${{ rate: view.rate }} times`}
            accessibilityHint={t`Changes how fast it plays`}
            containerStyle={styles.rate}
            style={[styles.rateChip, { backgroundColor: withAlpha(ink, 0.22) }]}
          >
            <Text variant="caption" style={{ color: ink }}>{`${view.rate}×`}</Text>
          </PressableScale>
        ) : null}
      </View>
    </View>
  );
}

/** Under a bubble whose take was turned away: why, and a way to send it again or let it go. */
export function VoiceFailure({ id, voice }: { id: string; voice: VoiceInfo }) {
  useLanguageUpdates();
  const model = bubbleView(voice, { phase: "idle", progress: 0, rate: 1 }, false);
  if (model.failure === undefined) return null;
  return (
    <View style={styles.failure} accessibilityRole="alert">
      <Text variant="footnote" color="danger">
        {model.failure.words}
      </Text>
      {model.failure.again ? (
        <PressableScale onPress={() => voiceDesk.retry(id)} pressScale="pressSmall" accessibilityLabel={t`Send again`} containerStyle={styles.action}>
          <Text variant="footnote" color="accent">
            <Trans>Send again</Trans>
          </Text>
        </PressableScale>
      ) : null}
      <PressableScale onPress={() => voiceDesk.dismiss(id)} pressScale="pressSmall" accessibilityLabel={t`Remove`} containerStyle={styles.action}>
        <Text variant="footnote" color="secondary">
          <Trans>Remove</Trans>
        </Text>
      </PressableScale>
    </View>
  );
}

/** Under a sent bubble whose recording was not kept (the caps were full, or a password was said in it): the words went through, only the playing is gone. */
export function VoiceNotKept({ voice }: { voice: VoiceInfo }) {
  const model = bubbleView(voice, { phase: "idle", progress: 0, rate: 1 }, false);
  if (model.notKept === undefined) return null;
  return (
    <Text variant="footnote" color="secondary" style={styles.notKept}>
      {model.notKept}
    </Text>
  );
}

/** The play and pause of a voice bubble as a screen reader's own action on the bubble (after the menu's). */
export function voiceActions(id: string, voice: VoiceInfo | undefined): { key: string; label: string; run: () => void }[] | undefined {
  if (voice?.clip === undefined || voice.local !== undefined) return undefined;
  const clip = voice.clip;
  return [{ key: "play-voice", label: t`Play or pause voice message`, run: () => void playback.toggle(id, clip, voice.ms) }];
}

const styles = StyleSheet.create({
  // marginEnd: the web's ⋯ on hover reaches 22 pt into a bubble's top end corner, and must not cover the clock
  head: { flexDirection: "row", alignItems: "center", gap: 10, minWidth: 224, marginEnd: 8 },
  playHit: { width: PLAY, height: PLAY },
  play: { width: PLAY, height: PLAY, borderRadius: PLAY / 2, alignItems: "center", justifyContent: "center" },
  bars: { flex: 1, height: PLAY, flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  bar: { width: 3, borderRadius: 1.5 },
  meta: { alignItems: "flex-end", gap: 2, minWidth: 38 },
  clock: { fontVariant: ["tabular-nums"] },
  rate: { minHeight: 20 },
  rateChip: { borderRadius: 10, paddingHorizontal: 6, paddingVertical: 1 },
  failure: { flexDirection: "row", alignItems: "center", gap: 12, marginTop: 4, flexWrap: "wrap" },
  notKept: { marginTop: 4 },
  action: { minHeight: 32, justifyContent: "center" },
});
