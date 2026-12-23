/**
 * One kept call (client protocol, rules 711 to 713): how it went, its recording played on this device, and its transcript moving with it.
 * Opened from its row in Calls, or from Play and Transcript on its card in the chat.
 *
 *   (✓) Booked with BlueWave Pool Service
 *       Today, 3:12 PM · 3:42 · Placed under Transcendence
 *   ┌ (▶) ━━━━━━●──── ▯ ─────────  1:12 ┐    a break where the recording has a gap
 *   └───────────────────────────────────┘
 *   Booked every-other-week pool cleaning with BlueWave.     the summary, the facts, each ask and its answer
 *   TRANSCRIPT
 *   0:01  BlueWave Pool Service  BlueWave, this is Dana.     the line playing is lit; a tap plays from it
 *   0:31  You, to Sylo only      Ask about saltwater pools
 *         Recording gap · 0:04
 *   ( Save transcript )  ( Delete )
 *
 * - The recording is read with your own session and opened on this device; the WAV lives in memory and the player's temp file, let go
 *   with the screen. A part that couldn't be opened plays as silence, and one line says so.
 * - Delete hides the call at once, with Undo; the delete goes with the toast, and the page goes back once your Sylo says it's gone.
 *
 * Dev: /settings/calls/<id>?calls=<state>, ids sample-call (two parts and a gap), sample-dental, sample-gutters (a part that doesn't open),
 * sample-movers (no recording) · &play=1 plays it once open.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { CallRecord } from "@sylo/protocol/client/call-kept";
import { router, useLocalSearchParams } from "expo-router";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { type ReactNode, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { ActivityIndicator, StyleSheet, View } from "react-native";
import { haptic, radius, useTheme } from "@/design";
import { CALL_GLYPHS, callToneColor } from "@/features/call/glyphs";
import { callCard, clock } from "@/features/call/model";
import { TranscriptLines } from "@/features/call/TranscriptLines";
import { saveTranscript } from "@/features/call/transcript";
import { transcriptRows } from "@/features/call/transcript-rows";
import { BLOCK_AIR } from "@/features/settings/page-air";
import { ErrorLine, Group, SettingsPage } from "@/features/settings/parts";
import { makePlayer } from "@/features/voice/clip-player";
import { playback as voicePlayback } from "@/features/voice/live";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useAgentName } from "@/state/onboarding";
import { Button, PressableScale, Text } from "@/ui";
import { readLine } from "./CallsScreen";
import { useSampleCallsRoute } from "./dev";
import { heldFromRecord, outcomeWord, whenWords } from "./history";
import { CallPlayer } from "./player";
import { playerNote } from "./player-copy";
import { Scrubber } from "./Scrubber";
import { type RecordingView, useCalls } from "./store";
import { lineAt, playerClock, seekFor, skipTarget } from "./sync";
import { DeleteUndo } from "./UndoToast";
import { wavePeaks } from "./wave";

const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];
const DISC = 40;
/** The waveform's bars across the card (a bar is about 4 pt wide on a phone) and its height. */
const BARS = 72;
const WAVE_HEIGHT = 76;
const SKIP_MS = 10_000;

export function CallDetailScreen() {
  useLanguageUpdates();
  const name = useAgentName();
  const params = useLocalSearchParams<{ id?: string; calls?: string; play?: string }>();
  const callId = params.id ?? "";
  // a dev build's sample call, opened from its card in the chat, shows the sample's kept call
  useSampleCallsRoute(params.calls ?? (callId.startsWith("sample") ? "ready" : undefined));
  const driven = useCalls((s) => s.driver !== null);
  const view = useCalls((s) => s.records[callId]);
  const recording = useCalls((s) => s.recordings[callId]);
  const deleting = useCalls((s) => s.pendingDelete?.callId === callId);
  useEffect(() => {
    if (driven && callId) useCalls.getState().open(callId);
  }, [driven, callId]);
  // gone (deleted here or elsewhere, or by age): nothing of it is left to show
  const gone = view?.status === "gone";
  useEffect(() => {
    if (gone && router.canGoBack()) router.back();
  }, [gone]);

  const record = view?.record;
  const held = useMemo(() => (record === undefined ? undefined : heldFromRecord(record)), [record]);
  const card = held === undefined ? undefined : callCard(held, { now: Date.now(), sylo: name });
  const problem = !driven
    ? t`Not connected. The call shows once you are.`
    : view !== undefined && view.status !== "ready" && view.status !== "loading" && view.status !== "gone"
      ? readLine(view.status, name)
      : undefined;

  if (deleting || gone || record === undefined || held === undefined || card === undefined) {
    return (
      <View style={styles.fill}>
        <SettingsPage title={t`Call`}>
          <View style={styles.quiet} accessibilityLiveRegion="polite">
            {deleting ? null : gone ? (
              <Text variant="subheadline" color="secondary" align="center">
                <Trans>This call was deleted.</Trans>
              </Text>
            ) : problem ? (
              <Text variant="subheadline" color="secondary" align="center">
                {problem}
              </Text>
            ) : (
              <ActivityIndicator accessibilityLabel={t`Loading the call`} />
            )}
          </View>
        </SettingsPage>
        <DeleteUndo />
      </View>
    );
  }

  const when = [whenWords(record.answered ?? record.opened, Date.now()), card.status, card.placed].filter(Boolean).join(" · ");
  return (
    <View style={styles.fill}>
      <SettingsPage title={record.name}>
        <Head glyph={card.glyph} tone={card.tone} title={outcomeWord(record.outcome)} line={when} topic={record.topic} />
        <Body
          record={record}
          recording={recording}
          autoplay={params.play === "1"}
          name={name}
          actions={
            <View style={styles.actions}>
              {record.lines.length > 0 ? (
                <View style={styles.action}>
                  <Button
                    label={t`Save transcript`}
                    variant="secondary"
                    haptic="select"
                    onPress={() => void saveTranscript(held, { sylo: name })}
                    accessibilityHint={t`A text file of every line, and what came of the call`}
                  />
                </View>
              ) : null}
              <View style={styles.action}>
                <Button
                  label={t`Delete`}
                  variant="danger"
                  onPress={() => {
                    haptic("warning");
                    useCalls.getState().remove(callId);
                  }}
                  accessibilityHint={t`Deletes the call, its recording and its transcript. You can undo it for a moment.`}
                />
              </View>
            </View>
          }
        />
      </SettingsPage>
      <DeleteUndo />
    </View>
  );
}

function Head({
  glyph,
  tone,
  title,
  line,
  topic,
}: {
  glyph: keyof typeof CALL_GLYPHS;
  tone: Parameters<typeof callToneColor>[0];
  title: string;
  line: string;
  topic: string;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const tint = callToneColor(tone, colors);
  return (
    <View style={styles.head} accessible accessibilityLabel={t`${title}. ${topic}. ${line}.`}>
      <View style={[styles.disc, { backgroundColor: tint.face }]}>
        <SymbolView name={CALL_GLYPHS[glyph]} size={18} weight="semibold" tintColor={tint.ink} />
      </View>
      <View style={styles.headWords}>
        <Text variant="headline">{title}</Text>
        <Text variant="subheadline" color="secondary">
          {topic}
        </Text>
        <Text variant="footnote" color="tertiary">
          {line}
        </Text>
      </View>
    </View>
  );
}

/** The player, what came of the call, and the transcript, on one clock. */
function Body({
  record,
  recording,
  autoplay,
  name,
  actions,
}: {
  record: CallRecord;
  recording: RecordingView | undefined;
  autoplay: boolean;
  name: string;
  actions: ReactNode;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const player = useMemo(() => new CallPlayer({ make: makePlayer, pauseOthers: () => voicePlayback.pauseAll() }), []);
  useEffect(() => () => player.dispose(), [player]);
  const ready = recording?.status === "ready" ? recording : undefined;
  const autoplayed = useRef(false);
  useEffect(() => {
    if (ready === undefined) return;
    player.load(ready.playback.wav, ready.playback.durationMs);
    if (autoplay && !autoplayed.current) {
      autoplayed.current = true;
      player.toggle();
    }
  }, [ready, player, autoplay]);
  const state = useSyncExternalStore(player.subscribe, player.getView, player.getView);
  const lit = ready === undefined || (state.phase === "idle" && state.positionMs === 0) ? undefined : lineAt(ready.playback, record.lines, state.positionMs);
  const card = callCard(heldFromRecord(record), { now: Date.now(), sylo: name });
  const rows = useMemo(() => transcriptRows(record.lines, { sylo: name, business: record.name }), [record.lines, record.name, name]);

  return (
    <>
      <PlayerCard
        recording={recording}
        state={state}
        player={player}
        business={record.name}
        sylo={name}
        lengthMs={record.seconds * 1000}
        hasWords={record.lines.length > 0}
      />
      {card.summary ? (
        <Text variant="body" style={styles.summary}>
          {card.summary}
        </Text>
      ) : null}
      {card.facts.length > 0 ? (
        <View style={styles.chips} accessibilityRole="list" accessibilityLabel={t`What it learned`}>
          {card.facts.map((fact) => (
            <View key={fact} style={[styles.chip, { backgroundColor: colors.bg.surface }]} accessibilityRole="text">
              <Text variant="subheadline">{fact}</Text>
            </View>
          ))}
        </View>
      ) : null}
      {card.asks.length > 0 ? (
        <Group title={t`Asked you`} plain>
          {card.asks.map((ask) => (
            <View key={ask.question} style={styles.fact}>
              <Text variant="subheadline" color="secondary">
                {ask.question}
              </Text>
              <Text variant="body">{ask.answer}</Text>
            </View>
          ))}
        </Group>
      ) : null}
      {actions}
      {record.lines.length > 0 ? (
        <Group title={t`Transcript`} plain>
          <TranscriptLines
            rows={rows}
            litId={lit}
            onPressRow={
              ready === undefined
                ? undefined
                : (row) => {
                    player.seek(seekFor(ready.playback, row));
                    if (state.phase !== "playing") player.toggle();
                  }
            }
          />
        </Group>
      ) : null}
    </>
  );
}

/** The player: the recording's waveform (its breaks left silent), skip back, play and pause, skip ahead, and the time; or what stands in for it. */
function PlayerCard({
  recording,
  state,
  player,
  business,
  sylo,
  lengthMs,
  hasWords,
}: {
  recording: RecordingView | undefined;
  state: ReturnType<CallPlayer["getView"]>;
  player: CallPlayer;
  business: string;
  sylo: string;
  /** The call's one length, from its record. */
  lengthMs: number;
  /** Whether the call kept a transcript. */
  hasWords: boolean;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const status = recording?.status;
  const words = playerNote(
    status === "none"
      ? { status, hasWords }
      : status === "failed"
        ? { status, why: recording?.why }
        : status === "ready"
          ? { status, playing: state.phase === "error" ? "error" : undefined }
          : { status: status === "opening" ? status : undefined },
  );
  const ready = recording?.status === "ready" ? recording : undefined;
  const bars = useMemo(() => (ready === undefined ? undefined : wavePeaks(ready.playback.wav, BARS)), [ready]);
  if (ready === undefined) {
    return (
      <View style={[styles.player, { backgroundColor: colors.bg.surface }]} accessibilityLiveRegion="polite">
        {status === undefined || status === "opening" ? (
          <ActivityIndicator size="small" />
        ) : (
          <SymbolView name={sym("waveform.slash", "graphic_eq")} size={18} tintColor={colors.text.tertiary} />
        )}
        <Text variant="subheadline" color="secondary" style={styles.flex}>
          {words}
        </Text>
      </View>
    );
  }
  const playing = state.phase === "playing";
  const duration = ready.playback.durationMs;
  const { at, total } = playerClock(ready.playback, state.positionMs, lengthMs);
  const skip = (by: number) => player.seek(skipTarget(ready.playback, state.positionMs, by));
  return (
    <>
      <View style={[styles.wavePlayer, { backgroundColor: colors.bg.surface }]}>
        <Scrubber
          positionMs={state.positionMs}
          durationMs={duration}
          breaks={ready.playback.breaks}
          onSeek={(ms) => player.seek(ms)}
          timeText={`${clock(at)} of ${clock(total)}`}
          {...(bars === undefined || bars.length === 0 ? {} : { bars, height: WAVE_HEIGHT })}
        />
        <View style={styles.times} accessibilityElementsHidden importantForAccessibility="no">
          <Text variant="footnote" color="secondary" style={styles.tabular}>
            {clock(at)}
          </Text>
          <Text variant="footnote" color="secondary" style={styles.tabular}>
            {clock(total)}
          </Text>
        </View>
        <View style={styles.transport}>
          <PressableScale
            onPress={() => skip(-SKIP_MS)}
            pressScale="pressSmall"
            accessibilityRole="button"
            accessibilityLabel={t`Back 10 seconds`}
            style={styles.skip}
          >
            <SymbolView name={sym("gobackward.10", "replay_10")} size={26} tintColor={colors.text.primary} />
          </PressableScale>
          <PressableScale
            onPress={() => player.toggle()}
            pressScale="pressSmall"
            accessibilityRole="button"
            accessibilityLabel={playing ? t`Pause` : t`Play`}
            style={[styles.playBig, { backgroundColor: colors.accent.solid }]}
          >
            <SymbolView name={playing ? sym("pause.fill", "pause") : sym("play.fill", "play_arrow")} size={24} tintColor={colors.text.inverse} />
          </PressableScale>
          <PressableScale
            onPress={() => skip(SKIP_MS)}
            pressScale="pressSmall"
            accessibilityRole="button"
            accessibilityLabel={t`Forward 10 seconds`}
            style={styles.skip}
          >
            <SymbolView name={sym("goforward.10", "forward_10")} size={26} tintColor={colors.text.primary} />
          </PressableScale>
        </View>
        {bars === undefined || bars.length === 0 ? null : (
          <View style={styles.legend} accessibilityElementsHidden importantForAccessibility="no">
            <Key color={colors.text.secondary} label={business} />
            <Key color={colors.accent.solid} label={sylo} />
          </View>
        )}
      </View>
      {ready.missing > 0 || words ? <ErrorLine text={words ?? t`Part of the recording couldn’t be opened. It plays as silence.`} /> : null}
    </>
  );
}

/** One speaker's colour in the waveform, named. */
function Key({ color, label }: { color: string; label: string }) {
  return (
    <View style={styles.key}>
      <View style={[styles.dot, { backgroundColor: color }]} />
      <Text variant="footnote" color="secondary" numberOfLines={1} style={styles.keyWords}>
        {label}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  flex: { flex: 1 },
  quiet: { marginTop: 64, alignItems: "center", paddingHorizontal: 24 },
  head: { flexDirection: "row", gap: 12, alignItems: "flex-start", marginTop: BLOCK_AIR, marginHorizontal: 4 },
  disc: { width: DISC, height: DISC, borderRadius: DISC / 2, alignItems: "center", justifyContent: "center" },
  headWords: { flex: 1, gap: 2 },
  player: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    marginTop: 20,
    paddingHorizontal: 14,
    minHeight: 64,
    borderRadius: radius.card,
    borderCurve: "continuous",
  },
  wavePlayer: { marginTop: 20, padding: 16, gap: 10, borderRadius: radius.card, borderCurve: "continuous" },
  times: { flexDirection: "row", justifyContent: "space-between" },
  tabular: { fontVariant: ["tabular-nums"] },
  transport: { flexDirection: "row", alignItems: "center", justifyContent: "center", gap: 28 },
  skip: { width: 48, height: 48, alignItems: "center", justifyContent: "center" },
  playBig: { width: 60, height: 60, borderRadius: 30, alignItems: "center", justifyContent: "center" },
  legend: { flexDirection: "row", justifyContent: "center", gap: 18 },
  key: { flexDirection: "row", alignItems: "center", gap: 6, minWidth: 0, flexShrink: 1 },
  dot: { width: 8, height: 8, borderRadius: 4 },
  keyWords: { flexShrink: 1 },
  summary: { marginTop: 20, marginHorizontal: 4 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8, marginTop: 14 },
  chip: { borderRadius: radius.row, borderCurve: "continuous", paddingHorizontal: 14, paddingVertical: 10, maxWidth: "100%" },
  fact: { paddingHorizontal: 16, paddingVertical: 12, gap: 2 },
  actions: { flexDirection: "row", gap: 10, marginTop: 24 },
  action: { flex: 1 },
});
