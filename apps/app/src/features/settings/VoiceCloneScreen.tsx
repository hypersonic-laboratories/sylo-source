/**
 * Your voice (Settings › Phone calls › Your voice): the person reads a short passage aloud, live from this device's microphone, and their Sylo
 * makes a voice that sounds like them for the calls it makes for them (client protocol, rules 716 to 718). Nothing is uploaded from a file:
 * the take is recorded here, the person's yes is signed over it with their presence key (Face ID, a fingerprint, the passcode), and the two
 * go to their Sylo, which checks the take is the passage, makes the voice, and keeps the take sealed.
 *
 *   ▬▬▬ ─── ───   Agree · Record · Ready       where you are, always on top
 *
 *   consent   the hero, a line on what it is, three promises, a box you tick yourself
 *   record    the passage, the word you're on lit; the level and the time; the record button, its ring filling to 30 s with a tick at the
 *             10 s you need. Stopped: Listen back, then Make my voice (which asks for your yes on the device)
 *   making    your Sylo checking the take, then making the voice: one line each, as it says
 *   ready     the hero with a check, when it was made; Use it for calls; Delete your voice (10 s to undo)
 *   failed    it couldn't be made: Record again
 *
 * Dev: /settings/voice-clone?phase=consent|record · ?at=<s> (a stopped take that long) · ?calls=own|deleting|refused (the sample's voice) ·
 * ?voice=checking|making|failed (the voice's state held).
 */

import { t } from "@lingui/core/macro";
import { router, useLocalSearchParams } from "expo-router";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { Fragment, useEffect, useLayoutEffect, useMemo, useState, useSyncExternalStore } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { FadeIn, FadeInDown, ZoomIn } from "react-native-reanimated";
import Svg, { Circle, Line } from "react-native-svg";
import { haptic, radius, useReducedMotion, useTheme, withAlpha } from "@/design";
import { useSampleCallsRoute } from "@/features/calls/dev";
import { useCalls } from "@/features/calls/store";
import { playback as voicePlayback } from "@/features/voice/live";
import { openMicSettings, openRecording } from "@/features/voice/recorder";
import { useTakePlayer } from "@/features/voice/take-player";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useAgentName } from "@/state/onboarding";
import { Button, lastWordsTogether, PressableScale, Text } from "@/ui";
import { CloneRecorder } from "./clone-recorder";
import { madeWords } from "./made-words";
import { BLOCK_AIR } from "./page-air";
import { ErrorLine, SettingsPage } from "./parts";
import { shownSettings } from "./phone-settings";
import { VoiceOrb } from "./VoiceOrb";
import { VoiceWave } from "./VoiceWave";
import { PASSAGE, RECORD_MAX, RECORD_MIN } from "./voice";
import { consentWords, takeMs, takeProblem, undoLeft, voicePhase } from "./voice-clone";

type Step = "consent" | "record";

const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];
const WORDS = PASSAGE.split(" ");
/** How long the passage takes at an easy pace (s): the words light up at this rate. */
const READ_S = 24;
/** The hero orb's size (pt). */
const HERO = 104;
function micWords(failure: "denied" | "blocked" | "no_mic" | "failed"): string {
  switch (failure) {
    case "denied":
      return t`Allow the microphone to record your voice.`;
    case "blocked":
      return t`The microphone is off for Sylo. Turn it on in Settings.`;
    case "no_mic":
      return t`No microphone was found.`;
    case "failed":
      return t`The microphone couldn’t start. Try again.`;
  }
}

const clock = (s: number) => `0:${String(Math.floor(s)).padStart(2, "0")}`;

export function VoiceCloneScreen() {
  useLanguageUpdates();
  const name = useAgentName();
  const params = useLocalSearchParams<{ phase?: string; at?: string; calls?: string; voice?: string }>();
  useSampleCallsRoute(params.calls ?? (params.phase || params.voice || params.at ? "ready" : undefined));
  const voice = useCalls((s) => s.voice);
  const sending = useCalls((s) => s.voiceSending);
  const problem = useCalls((s) => s.voiceOp.problem);
  const phase = voicePhase(voice, sending);
  const [step, setStep] = useState<Step | null>(__DEV__ && (params.phase === "record" || params.at) ? "record" : null);
  // dev: the voice's state held for a headless look
  useLayoutEffect(() => {
    if (!__DEV__) return;
    const held = params.voice;
    if (held === "checking" || held === "making" || held === "failed") useCalls.getState().heardVoice({ type: "voice_clone", state: held });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // a take that went: what follows is your Sylo's word
  useEffect(() => {
    if (phase === "sending" || phase === "checking" || phase === "making") setStep(null);
  }, [phase]);

  const local = step ?? (phase === "none" || phase === "unknown" ? "consent" : null);
  const at: 0 | 1 | 2 = local === "consent" ? 0 : local === "record" ? 1 : 2;
  return (
    <SettingsPage title={t`Your voice`}>
      {phase !== "ready" && phase !== "deleting" ? <Progress step={at} /> : null}
      {local === "consent" ? <Consent name={name} onContinue={() => setStep("record")} /> : null}
      {local === "record" ? <Record at={__DEV__ && params.at ? Number(params.at) : 0} /> : null}
      {local === null && (phase === "sending" || phase === "checking" || phase === "making") ? <Making phase={phase} name={name} /> : null}
      {local === null && phase === "ready" ? <Ready name={name} madeAt={voice?.at} /> : null}
      {local === null && phase === "deleting" ? <Deleting until={voice?.until} /> : null}
      {local === null && phase === "failed" ? <Failed onAgain={() => setStep("record")} /> : null}
      {problem && local !== "consent" ? <ErrorLine text={problem} style={styles.problem} /> : null}
    </SettingsPage>
  );
}

/** Where you are: three segments, filled up to this step, named under. */
function Progress({ step }: { step: 0 | 1 | 2 }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const at = step;
  const steps = [
    { id: "agree", label: t`Agree` },
    { id: "record", label: t`Record` },
    { id: "ready", label: t`Ready` },
  ];
  const number = at + 1;
  const current = steps[at]?.label ?? "";
  return (
    <View style={styles.progress} accessible accessibilityLabel={t`Step ${number} of 3: ${current}`}>
      {steps.map(({ id, label }, i) => (
        <View key={id} style={styles.progressStep}>
          <View style={[styles.progressBar, { backgroundColor: i <= at ? colors.accent.solid : colors.border.default }]} />
          <Text variant="caption" style={{ color: i === at ? colors.text.primary : colors.text.tertiary, fontWeight: i === at ? "600" : "400" }}>
            {label}
          </Text>
        </View>
      ))}
    </View>
  );
}

/**
 * The hero: your voice's orb (Sylo Light), large, a voice moving in it (a still one when it isn't
 * speaking), on a soft halo; a check on it once your voice is made.
 */
function VoiceHero({ speaking = true, check = false }: { speaking?: boolean; check?: boolean }) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  return (
    <View style={styles.heroWrap} accessible={false} importantForAccessibility="no-hide-descendants">
      <View style={[styles.halo, { backgroundColor: withAlpha(colors.accent.solid, 0.07) }]} />
      <View style={[styles.hero, { boxShadow: `0 14px 36px ${withAlpha(colors.accent.solid, 0.3)}` }]}>
        <VoiceOrb mine size={HERO} speaking={speaking} shaped />
      </View>
      {check ? (
        <Animated.View
          entering={reduced ? FadeIn : ZoomIn.springify().damping(13)}
          style={[styles.heroBadge, { backgroundColor: colors.status.successSolid, borderColor: colors.bg.grouped }]}
        >
          <SymbolView name={sym("checkmark", "check")} size={15} weight="bold" tintColor="#FFFFFF" />
        </Animated.View>
      ) : null}
    </View>
  );
}

/** What it is, what it promises, and your yes (a box you tick, never one ticked for you). */
function Consent({ name, onContinue }: { name: string; onContinue: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const [agreed, setAgreed] = useState(false);
  const promises = [
    { icon: sym("person.fill.checkmark", "how_to_reg"), title: t`Only your own voice` },
    { icon: sym("person.wave.2", "record_voice_over"), title: t`Calls still say it’s an AI` },
    { icon: sym("trash", "delete"), title: t`Delete it anytime` },
  ];
  return (
    <View style={styles.phase}>
      <VoiceHero />
      <View style={styles.head}>
        <Text variant="title.1" align="center" accessibilityRole="header">
          {lastWordsTogether(t`A voice that sounds like you`)}
        </Text>
        <Text variant="body" color="secondary" align="center" lineBreakStrategyIOS="push-out">
          {lastWordsTogether(
            t`Read aloud for about 30 seconds, and ${name} can sound like you on your calls. You agree with Face ID, a fingerprint or your passcode.`,
          )}
        </Text>
      </View>
      <View style={[styles.card, styles.list, { backgroundColor: colors.bg.surface }]}>
        {promises.map((p, i) => (
          <Fragment key={p.title}>
            {i ? <View style={[styles.hairline, { backgroundColor: colors.separator }]} /> : null}
            <View style={styles.promise} accessible accessibilityLabel={p.title}>
              <View style={[styles.iconTile, { backgroundColor: colors.accent.subtle }]}>
                <SymbolView name={p.icon} size={16} tintColor={colors.accent.text} />
              </View>
              <Text variant="body" style={styles.flex}>
                {p.title}
              </Text>
            </View>
          </Fragment>
        ))}
      </View>
      <PressableScale
        onPress={() => {
          haptic("select");
          setAgreed((a) => !a);
        }}
        pressScale="pressLarge"
        accessibilityRole="checkbox"
        accessibilityState={{ checked: agreed }}
        aria-checked={agreed}
        style={[styles.card, styles.agree, { backgroundColor: colors.bg.surface, boxShadow: agreed ? `inset 0 0 0 2px ${colors.accent.solid}` : undefined }]}
      >
        <View style={[styles.box, agreed ? { backgroundColor: colors.accent.solid, borderColor: colors.accent.solid } : { borderColor: colors.text.tertiary }]}>
          {agreed ? (
            <Animated.View entering={FadeIn.duration(120)}>
              <SymbolView name={sym("checkmark", "check")} size={13} weight="bold" tintColor="#FFFFFF" />
            </Animated.View>
          ) : null}
        </View>
        <Text variant="subheadline" style={styles.flex} lineBreakStrategyIOS="push-out">
          {lastWordsTogether(t`It’s my voice, and ${name} may use a copy of it on my calls.`)}
        </Text>
      </PressableScale>
      <Button
        label={t`Continue`}
        dimmed={!agreed}
        onPress={() => (agreed ? onContinue() : haptic("warning"))}
        accessibilityHint={agreed ? undefined : t`Tick the box first`}
      />
    </View>
  );
}

/**
 * The recorder: the passage (the word you're on lit, at an easy reading pace), the level, the time and the round button, its ring filling to
 * 30 s. It stops by itself at 30 seconds. Make my voice asks for the person's yes on this device, then sends the take with it.
 */
function Record({ at }: { at: number }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const recorder = useMemo(() => new CloneRecorder({ open: openRecording, limitMs: RECORD_MAX * 1000, quiet: () => voicePlayback.pauseAll() }), []);
  const view = useSyncExternalStore(recorder.subscribe, recorder.getView, recorder.getView);
  const [problem, setProblem] = useState<string | null>(null);
  const [making, setMaking] = useState(false);
  useEffect(() => () => recorder.discard(), [recorder]);
  // dev `?at=<s>`: a stopped take that long, to look at (and send to the sample) without a microphone
  useEffect(() => {
    if (__DEV__ && at > 0) recorder.hold({ bytes: new Uint8Array(4096).fill(1), format: "m4a", ms: at * 1000, peak: 0.6, metered: false });
  }, [at, recorder]);
  // the time and the level, while recording
  useEffect(() => {
    if (view.phase !== "recording") return;
    const timer = setInterval(() => recorder.tick(), 100);
    return () => clearInterval(timer);
  }, [view.phase, recorder]);
  const take = view.take;
  const listen = useTakePlayer(take);

  const on = view.phase === "recording" || view.phase === "starting";
  const s = view.elapsedMs / 1000;
  const minSeconds = RECORD_MIN;
  const secondsSoFar = Math.floor(s);
  const maxClock = clock(RECORD_MAX);
  const taken = view.phase === "taken";
  const enough = s >= RECORD_MIN;
  const make = async () => {
    if (take === undefined || making) return;
    const why = takeProblem(take);
    if (why) {
      haptic("warning");
      setProblem(why);
      return;
    }
    setMaking(true);
    setProblem(null);
    const sent = await useCalls.getState().putVoice({ bytes: take.bytes, format: take.format, ms: takeMs(take.ms) });
    setMaking(false);
    if (sent.ok) {
      haptic("commit");
      return;
    }
    const words = consentWords(sent.reason);
    if (words) setProblem(words);
  };

  const read = Math.min(WORDS.length, Math.floor((s / READ_S) * WORDS.length));
  const status =
    view.phase === "failed"
      ? micWords(view.failure ?? "failed")
      : on
        ? enough
          ? t`Sounding good. Stop when you’re done.`
          : t`Keep reading…`
        : taken
          ? enough
            ? t`Good take.`
            : t`A bit longer: at least ${minSeconds} seconds.`
          : t`Somewhere quiet, at your normal pace.`;

  return (
    <View style={styles.phase}>
      <View style={styles.head}>
        <Text variant="title.2" align="center" accessibilityRole="header">
          {lastWordsTogether(t`Read this aloud`)}
        </Text>
        <Text variant="subheadline" color={view.phase === "failed" ? "danger" : "secondary"} align="center" accessibilityLiveRegion="polite">
          {status}
        </Text>
        {view.phase === "failed" && view.failure === "blocked" ? (
          <Button label={t`Open Settings`} variant="secondary" size="card" block={false} style={styles.center} onPress={openMicSettings} />
        ) : null}
      </View>
      <View style={[styles.card, styles.passage, { backgroundColor: colors.bg.surface }]} accessible accessibilityLabel={PASSAGE}>
        <Text variant="title.3" style={styles.passageText}>
          {WORDS.map((w, i) => (
            <Fragment key={i}>
              {/* the space stays outside the word, so the lit word's tint hugs it */}
              {i ? " " : null}
              <Text
                variant="title.3"
                style={[
                  // not recording: all of it, easy to read; recording: what's left a step back
                  { color: !on || i < read ? colors.text.primary : i === read ? colors.accent.text : colors.text.tertiary },
                  on && i === read && { backgroundColor: colors.accent.subtle },
                ]}
              >
                {w}
              </Text>
            </Fragment>
          ))}
        </Text>
      </View>
      <View style={styles.meter}>
        {/* the wave only while there's a voice to show (its room kept, so nothing jumps) */}
        <View style={[styles.waveRoom, !(on || listen.playing) && styles.hidden]}>
          <VoiceWave
            on={on || listen.playing}
            color={on ? colors.status.dangerSolid : colors.accent.solid}
            bars={28}
            height={36}
            barWidth={3}
            gap={3}
            level={on ? Math.max(0.25, view.level) : 0.9}
          />
        </View>
        <Text
          variant="headline"
          style={[styles.time, { color: on ? colors.text.primary : colors.text.secondary }]}
          accessibilityLabel={t`${secondsSoFar} of ${RECORD_MAX} seconds`}
        >
          {on || taken ? clock(s) : t`Up to ${maxClock}`}
        </Text>
      </View>
      <View style={styles.recordWrap}>
        <RecordButton
          on={on}
          taken={taken}
          seconds={s}
          onPress={() => {
            setProblem(null);
            if (on) void recorder.stop();
            else {
              haptic("commit");
              void recorder.start();
            }
          }}
        />
        <Text variant="footnote" color="secondary">
          {on ? t`Tap to stop` : taken ? t`Tap to record again` : t`Tap to record`}
        </Text>
      </View>
      {problem ? <ErrorLine text={problem} /> : null}
      {taken && enough ? (
        <Animated.View entering={FadeInDown.duration(240)} style={styles.after}>
          <PressableScale
            onPress={listen.toggle}
            pressScale="pressSmall"
            accessibilityRole="button"
            accessibilityLabel={listen.playing ? t`Stop` : t`Listen back`}
            style={[styles.listen, { backgroundColor: colors.bg.surface }]}
          >
            <SymbolView name={listen.playing ? sym("stop.fill", "stop") : sym("play.fill", "play_arrow")} size={13} tintColor={colors.text.primary} />
            <Text variant="subheadline.strong">{listen.playing ? t`Stop` : t`Listen back`}</Text>
          </PressableScale>
          <Button
            label={t`Make my voice`}
            loading={making}
            onPress={() => void make()}
            accessibilityHint={t`Asks for your yes on this device, then sends your recording`}
          />
        </Animated.View>
      ) : null}
    </View>
  );
}

const RING = 92;
const STROKE = 4;

/**
 * The record button: red, a circle to start and a rounded square to stop, inside a ring that fills
 * as you record (30 s around) with a tick at the 10 s a voice needs; the tick turns green once
 * you're past it.
 */
function RecordButton({ on, taken, seconds, onPress }: { on: boolean; taken: boolean; seconds: number; onPress: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const r = (RING - STROKE) / 2;
  const c = 2 * Math.PI * r;
  const fill = Math.min(1, seconds / RECORD_MAX);
  // the 10 s tick, a third of the way round from the top
  const a = (RECORD_MIN / RECORD_MAX) * 2 * Math.PI - Math.PI / 2;
  const tick = (k: number) => ({ x: RING / 2 + Math.cos(a) * (r + k), y: RING / 2 + Math.sin(a) * (r + k) });
  const past = seconds >= RECORD_MIN;
  return (
    <PressableScale
      onPress={onPress}
      pressScale="pressSmall"
      accessibilityRole="button"
      accessibilityLabel={on ? t`Stop recording` : taken ? t`Record again` : t`Start recording`}
      style={styles.ring}
    >
      <Svg width={RING} height={RING} style={StyleSheet.absoluteFill}>
        <Circle cx={RING / 2} cy={RING / 2} r={r} stroke={colors.border.default} strokeWidth={STROKE} fill="none" />
        {seconds > 0 ? (
          <Circle
            cx={RING / 2}
            cy={RING / 2}
            r={r}
            stroke={on ? colors.status.dangerSolid : colors.accent.solid}
            strokeWidth={STROKE}
            strokeLinecap="round"
            fill="none"
            strokeDasharray={`${c} ${c}`}
            strokeDashoffset={c * (1 - fill)}
            transform={`rotate(-90 ${RING / 2} ${RING / 2})`}
          />
        ) : null}
        <Line
          x1={tick(-6).x}
          y1={tick(-6).y}
          x2={tick(6).x}
          y2={tick(6).y}
          stroke={past ? colors.status.successSolid : colors.text.tertiary}
          strokeWidth={2.5}
          strokeLinecap="round"
        />
      </Svg>
      <View style={[on ? styles.stopFace : styles.recordFace, { backgroundColor: colors.status.dangerSolid }]}>
        {!on && taken ? <SymbolView name={sym("arrow.counterclockwise", "restart_alt")} size={22} weight="semibold" tintColor="#FFFFFF" /> : null}
      </View>
    </PressableScale>
  );
}

/** Your Sylo at work on the take: checking it is the passage, then making the voice. */
function Making({ phase, name }: { phase: "sending" | "checking" | "making"; name: string }) {
  useLanguageUpdates();
  const line =
    phase === "sending"
      ? t`Sending your recording…`
      : phase === "checking"
        ? t`${name} is checking your recording…`
        : t`Making your voice. This takes a minute.`;
  return (
    <View style={[styles.phase, styles.making]}>
      <VoiceHero />
      <View style={styles.head}>
        <Text variant="title.1" align="center" accessibilityRole="header">
          {lastWordsTogether(t`Making your voice`)}
        </Text>
        <Animated.View key={phase} entering={FadeIn.duration(220)}>
          <Text variant="body" color="secondary" align="center" accessibilityLiveRegion="polite">
            {line}
          </Text>
        </Animated.View>
      </View>
    </View>
  );
}

/** Your voice, made: when, use it for calls, or delete it. */
function Ready({ name, madeAt }: { name: string; madeAt: number | undefined }) {
  useLanguageUpdates();
  const chosen = useCalls((s) => shownSettings(s.settings).voice === "own");
  const busy = useCalls((s) => s.voiceOp.busy);
  const made = madeAt === undefined ? "" : madeWords(madeAt);
  return (
    <View style={styles.phase}>
      <VoiceHero speaking={false} check />
      <View style={styles.head}>
        <Text variant="title.1" align="center" accessibilityRole="header">
          {lastWordsTogether(t`Your voice is ready`)}
        </Text>
        <Text variant="body" color="secondary" align="center">
          {madeAt === undefined
            ? t`${name} can use it on your calls.`
            : chosen
              ? t`${made}. ${name} uses it on your calls.`
              : t`${made}. Not used on calls yet.`}
        </Text>
      </View>
      <View style={styles.buttons}>
        {chosen ? null : (
          <Button
            label={t`Use it for calls`}
            onPress={() => {
              useCalls.getState().change({ voice: "own" });
              router.back();
            }}
          />
        )}
        <Button
          label={t`Delete your voice`}
          variant="danger"
          loading={busy}
          onPress={() => {
            haptic("warning");
            useCalls.getState().deleteVoice();
          }}
          accessibilityHint={t`Deleted from your Sylo and from the voice service. You have 10 seconds to undo it.`}
        />
      </View>
    </View>
  );
}

/** Deleting, with its undo while it lasts (rule 718). */
function Deleting({ until }: { until: number | undefined }) {
  useLanguageUpdates();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  const left = undoLeft(until ?? now, now);
  const busy = useCalls((s) => s.voiceOp.busy);
  return (
    <View style={[styles.phase, styles.making]}>
      <VoiceHero speaking={false} />
      <View style={styles.head}>
        <Text variant="title.1" align="center" accessibilityRole="header">
          {lastWordsTogether(t`Deleting your voice`)}
        </Text>
        <Text variant="body" color="secondary" align="center" accessibilityLiveRegion="polite">
          {left > 0 ? t`${left} seconds to undo.` : t`Deleting…`}
        </Text>
      </View>
      {left > 0 ? <Button label={t`Undo`} variant="secondary" loading={busy} onPress={() => useCalls.getState().restoreVoice()} /> : null}
    </View>
  );
}

/** The voice couldn't be made from the take: record again. */
function Failed({ onAgain }: { onAgain: () => void }) {
  useLanguageUpdates();
  return (
    <View style={[styles.phase, styles.making]}>
      <VoiceHero speaking={false} />
      <View style={styles.head}>
        <Text variant="title.1" align="center" accessibilityRole="header">
          {lastWordsTogether(t`Your voice couldn’t be made`)}
        </Text>
        <Text variant="body" color="secondary" align="center">
          {lastWordsTogether(t`Somewhere quiet, read the passage as written.`)}
        </Text>
      </View>
      <Button label={t`Record again`} onPress={onAgain} />
    </View>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  problem: { marginTop: 16 },
  center: { alignSelf: "center" },
  phase: { gap: 20, marginTop: BLOCK_AIR },
  head: { gap: 8, paddingHorizontal: 8 },

  progress: { flexDirection: "row", gap: 6, marginTop: BLOCK_AIR, marginBottom: 4 },
  progressStep: { flex: 1, gap: 6 },
  progressBar: { height: 4, borderRadius: 2 },

  heroWrap: { alignSelf: "center", width: HERO + 40, height: HERO + 40, alignItems: "center", justifyContent: "center", marginTop: 4 },
  halo: { position: "absolute", width: HERO + 40, height: HERO + 40, borderRadius: (HERO + 40) / 2 },
  hero: { width: HERO, height: HERO, borderRadius: HERO / 2 },
  heroBadge: {
    position: "absolute",
    end: 16,
    bottom: 16,
    width: 32,
    height: 32,
    borderRadius: 16,
    borderWidth: 3,
    alignItems: "center",
    justifyContent: "center",
  },

  card: { borderRadius: radius.card, borderCurve: "continuous", padding: 16 },
  list: { paddingVertical: 4 },
  hairline: { height: StyleSheet.hairlineWidth, marginStart: 46 },
  promise: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52, paddingVertical: 8 },
  iconTile: { width: 34, height: 34, borderRadius: 10, borderCurve: "continuous", alignItems: "center", justifyContent: "center" },
  agree: { flexDirection: "row", alignItems: "center", gap: 14 },
  box: { width: 24, height: 24, borderRadius: 7, borderWidth: 2, alignItems: "center", justifyContent: "center" },

  passage: { paddingVertical: 20, paddingHorizontal: 18 },
  passageText: { lineHeight: 31 },
  meter: { alignItems: "center", gap: 6 },
  time: { fontVariant: ["tabular-nums"] },
  recordWrap: { alignItems: "center", gap: 8 },
  ring: { width: RING, height: RING, alignItems: "center", justifyContent: "center" },
  recordFace: { width: 66, height: 66, borderRadius: 33, alignItems: "center", justifyContent: "center" },
  stopFace: { width: 30, height: 30, borderRadius: 8 },
  after: { gap: 10 },
  listen: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    alignSelf: "center",
    minWidth: 148,
    minHeight: 44,
    paddingHorizontal: 20,
    borderRadius: radius.full,
  },
  waveRoom: { height: 36, justifyContent: "center" },
  hidden: { opacity: 0 },

  making: { minHeight: 420, justifyContent: "center" },

  hear: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    alignSelf: "center",
    minWidth: 132,
    minHeight: 44,
    paddingHorizontal: 20,
    borderRadius: radius.full,
  },
  buttons: { gap: 8 },
});
