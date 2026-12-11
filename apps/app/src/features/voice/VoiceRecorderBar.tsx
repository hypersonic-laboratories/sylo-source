/**
 * What the capsule shows in place of the field while a take is on, as Sylo RS draws its voice message pill:
 *
 *   ✕   throw it away, nothing asked
 *   ▮▮▮ what the microphone is hearing now (the clock instead where it can't be metered)
 *   ■   stop: the take is written down, and its words land in the field to edit (a spinner stands here meanwhile). If it can't be
 *       written down, the take stays in hand, to listen to (then ▶ stands here), with a line over the capsule saying so
 *   ↑   send: the take goes to your Sylo as a voice message, at any point, still recording or stopped
 *
 * With `dictation` (a coding session's composer, where the words are all a take is for) there is no ■: ↑ stops the take and has it written down into the
 * field, and nothing here ever sends a voice message.
 *
 * The ↑ sits exactly where the idle mic and the send arrow sit (a 34 pt circle inset 5 pt in the capsule's 44 pt), so the slot never moves.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { SymbolView } from "expo-symbols";
import { useEffect, useMemo, useRef, useState } from "react";
import { ActivityIndicator, Platform, StyleSheet, View } from "react-native";
import { useTheme } from "@/design";
import { useLanguageUpdates } from "@/i18n/Provider";
import { PressableScale, Text } from "@/ui";
import { HIT, INSET, SLOT } from "./geometry";
import { elapsedLabel } from "./level";
import { discardLabel, pauseLabel, playLabel, sendLabel, stopLabel, writeLabel, writingLabel } from "./phrases";
import { useTakePlayer } from "./take-player";
import type { VoiceTake } from "./use-voice-take";
import { HeldWaveform, LiveWaveform } from "./VoiceWaveform";

const WEB = Platform.OS === "web";

export function VoiceRecorderBar({ take, dictation = false }: { take: VoiceTake; dictation?: boolean }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const { state, controller } = take;
  const { phase } = state;
  const opening = phase === "requesting";
  const recording = phase === "recording";
  const stopped = phase === "stopped";
  const writing = phase === "writing";
  const sending = phase === "sending";
  const clock = useClock(recording ? state.startedAt : undefined);
  const metered = useMetered(recording, () => controller.metered());
  const held = useMemo(() => (stopped ? controller.held() : undefined), [stopped, controller]);
  const player = useTakePlayer(held);

  useEffect(() => {
    if (!WEB) return;
    // Escape anywhere throws the take away
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") controller.cancel();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [controller]);

  return (
    <View style={styles.bar} accessibilityRole="toolbar" accessibilityLabel={t`Voice message`} testID="voice-pill">
      <PressableScale
        onPress={() => controller.cancel()}
        pressScale="pressSmall"
        accessibilityRole="button"
        accessibilityLabel={discardLabel()}
        containerStyle={styles.discard}
        style={styles.discardFace}
        testID="voice-discard"
      >
        <SymbolView name={{ ios: "xmark", android: "close", web: "close" }} size={19} weight="medium" tintColor={colors.text.primary} />
      </PressableScale>
      <View style={styles.stage}>
        {stopped || writing ? (
          <HeldWaveform controller={controller} played={player.played} />
        ) : recording && metered ? (
          <LiveWaveform controller={controller} />
        ) : (
          <Text variant="subheadline" color="secondary" numberOfLines={1} style={styles.note} accessibilityLiveRegion="polite">
            {opening ? t`Opening your microphone…` : recording ? elapsedLabel(clock) : t`Sending…`}
          </Text>
        )}
        {recording && metered ? (
          <Text variant="subheadline" style={styles.srOnly} accessibilityLiveRegion="polite">
            <Trans>Listening</Trans>
          </Text>
        ) : null}
      </View>
      {stopped || writing ? (
        <Text variant="footnote" color="secondary" style={styles.length} accessibilityLiveRegion="polite">
          {writing ? t`Writing…` : elapsedLabel(player.playing ? player.at : (state.ms ?? 0))}
        </Text>
      ) : null}
      {dictation && !stopped ? null : (
        <PressableScale
          onPress={() => (stopped ? player.toggle() : void controller.stop())}
          disabled={!recording && !stopped}
          pressScale="pressSmall"
          accessibilityRole="button"
          accessibilityLabel={writing ? writingLabel() : stopped ? (player.playing ? pauseLabel() : playLabel()) : stopLabel()}
          accessibilityState={{ disabled: !recording && !stopped, busy: writing }}
          containerStyle={styles.slot}
          style={[styles.key, { backgroundColor: colors.bg.muted, opacity: recording || stopped || writing ? 1 : 0.5 }]}
          testID={writing ? "voice-writing" : stopped ? "voice-play" : "voice-stop"}
        >
          {writing ? (
            <ActivityIndicator size="small" color={colors.text.primary} />
          ) : stopped ? (
            <SymbolView
              name={player.playing ? { ios: "pause.fill", android: "pause", web: "pause" } : { ios: "play.fill", android: "play_arrow", web: "play_arrow" }}
              size={15}
              tintColor={colors.text.primary}
            />
          ) : (
            <View style={[styles.square, { backgroundColor: colors.text.primary }]} />
          )}
        </PressableScale>
      )}
      <PressableScale
        onPress={() => void (dictation ? (stopped ? controller.writeAgain() : controller.stop()) : controller.send())}
        disabled={opening || writing || sending}
        pressScale="pressSmall"
        accessibilityRole="button"
        accessibilityLabel={dictation ? writeLabel() : sendLabel()}
        accessibilityState={{ disabled: opening || writing || sending }}
        containerStyle={styles.slot}
        style={[styles.key, { backgroundColor: colors.bubble.meBg, opacity: opening || writing ? 0.5 : 1 }]}
        testID="voice-send"
      >
        {sending ? (
          <ActivityIndicator size="small" color={colors.bubble.meText} />
        ) : (
          <SymbolView name={{ ios: "arrow.up", android: "arrow_upward", web: "arrow_upward" }} size={16} weight="bold" tintColor={colors.bubble.meText} />
        )}
      </PressableScale>
    </View>
  );
}

/** Elapsed ms since `startedAt`, redrawn four times a second, read off the start time so a throttled tab resumes at the true length. */
function useClock(startedAt: number | undefined): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (startedAt === undefined) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(timer);
  }, [startedAt]);
  return startedAt === undefined ? 0 : Math.max(0, now - startedAt);
}

/** Whether there is a real meter behind the strip, checked as the take runs (the first reading can lag the start). */
function useMetered(recording: boolean, read: () => boolean): boolean {
  const [metered, setMetered] = useState(false);
  const reading = useRef(read);
  reading.current = read;
  useEffect(() => {
    if (!recording) {
      setMetered(false);
      return;
    }
    const check = () => setMetered(reading.current());
    check();
    const timer = setInterval(check, 100);
    return () => clearInterval(timer);
  }, [recording]);
  return metered;
}

const styles = StyleSheet.create({
  bar: { flexDirection: "row", alignItems: "center", height: HIT },
  discard: { width: HIT, height: HIT },
  discardFace: { width: HIT, height: HIT, alignItems: "center", justifyContent: "center" },
  stage: { flex: 1, minWidth: 0, flexDirection: "row", alignItems: "center", justifyContent: "center", paddingHorizontal: 4 },
  note: { fontVariant: ["tabular-nums"] },
  length: { fontVariant: ["tabular-nums"], marginEnd: 6 },
  srOnly: { position: "absolute", width: 1, height: 1, opacity: 0, overflow: "hidden" },
  slot: { width: HIT, height: HIT, padding: INSET },
  key: { width: SLOT, height: SLOT, borderRadius: SLOT / 2, alignItems: "center", justifyContent: "center" },
  square: { width: 11, height: 11, borderRadius: 2.5, borderCurve: "continuous" },
});
