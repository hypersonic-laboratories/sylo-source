/**
 * The voice on Phone calls, as one object: the voice your Sylo has now (its orb, its name, Hear it), your own voice as a row of its own (make it,
 * or choose and delete it), and under it the twelve in four tabs of three big tiles. Every choice is a call setting your Sylo keeps (client
 * protocol, rule 714; ./phone-settings.ts); your own voice's state is your Sylo's word (rule 717).
 *
 *        ( orb )          Aster, Warm and unhurried, [ Hear Aster ]
 *   ( Your voice · Made today  ✓ )  Delete        or: Make your voice ›
 *   ( Warm | Bright | Calm | Crisp )
 *   [ ( ) Aster ▷ ]  [ ( ) Hazel ▷ ]  [ ( ) Linden ▷ ]
 *
 * - One radio group: on the web the arrows, with focus on a voice, move the choice through every voice (roving focus; ./voice-keys.ts), your own voice last once
 *   it is ready. On the family tabs, Hear and Delete the arrows are left alone.
 * - A tile chooses its voice and plays its sample (./voice-preview.ts); again while it plays stops it, and it stays chosen. One plays at a time.
 *   A sample that can't be had leaves the choice as it is, and quiet. Your own voice has no sample to play: its row says when it was made.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { type Href, useFocusEffect } from "expo-router";
import { SymbolView, type SymbolViewProps } from "expo-symbols";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { buildSettings } from "@/core/config/build-settings";
import { voiceSamplesFor } from "@/core/config/endpoints";
import { face, haptic, radius, useTheme } from "@/design";
import { useCalls } from "@/features/calls/store";
import { makePlayer } from "@/features/voice/clip-player";
import { playback as voicePlayback } from "@/features/voice/live";
import { useLanguageUpdates } from "@/i18n/Provider";
import { useSession } from "@/session/session";
import { useAgentName } from "@/state/onboarding";
import { Button, PressableScale, Segmented, Text } from "@/ui";
import { madeWords } from "./made-words";
import { BLOCK_AIR } from "./page-air";
import { Row, TextAction } from "./parts";
import { VoiceOrb } from "./VoiceOrb";
import { familyIndex, familyWords, type SyloVoiceId, VOICE_FAMILIES, VOICES, type VoiceId, voiceName } from "./voice";
import { undoLeft, voiceLine, voicePhase } from "./voice-clone";
import { voiceArrow, voiceDomId } from "./voice-keys";
import { fetchSample, type PreviewView, VoicePreview } from "./voice-preview";

const sym = (ios: string, material: string) => ({ ios, android: material, web: material }) as SymbolViewProps["name"];
const MIC = sym("mic", "mic");
const PLAY = sym("play.circle", "play_circle");
const STOP = sym("stop.circle", "stop_circle");
const IS_WEB = Platform.OS === "web";
/** The hero's orb, a tile's, and the chosen tile's ring (2 pt of accent). */
const HERO_ORB = 96;
const TILE_ORB = 52;
const OWN_ORB = 40;
const RING = 2;

export function VoiceSection({ value, disabled, onChoose }: { value: VoiceId; disabled: boolean; onChoose: (v: VoiceId) => void }) {
  useLanguageUpdates();
  const voice = useCalls((s) => s.voice);
  const sending = useCalls((s) => s.voiceSending);
  const phase = voicePhase(voice, sending);
  const own = phase === "ready" ? (voice?.at === undefined ? t`Ready` : madeWords(voice.at)) : undefined;
  const { preview, view } = useVoicePreview();
  // the tab shows the family of the chosen voice, and follows it when the choice moves (your own voice belongs to none: the tab stays)
  const [tab, setTab] = useState(() => familyIndex(value) ?? 0);
  const chosenTab = familyIndex(value);
  useEffect(() => {
    if (chosenTab !== undefined) setTab(chosenTab);
  }, [chosenTab]);
  const focusNext = useRef<string | null>(null);
  const ids: VoiceId[] = [...VOICES.map((v) => v.id), ...(own === undefined ? [] : ["own" as const])];
  const onTile = (v: SyloVoiceId) => {
    if (preview.isOn(v)) {
      preview.stop();
      return;
    }
    onChoose(v);
    void preview.play(v);
  };
  const onKeyDown = (e: { key: string; target?: { id?: string }; preventDefault: () => void }) => {
    // only on a voice (./voice-keys.ts): the family tabs, Hear and Delete keep their keys
    const move = voiceArrow({ key: e.key, targetId: e.target?.id, ids, disabled });
    if (!move) return;
    e.preventDefault();
    onChoose(move.next);
    // arrowing through the voices chooses them quietly: a sample starts only on a press
    preview.stop();
    // the next voice may sit under another tab: the tab moves in this same change, so it is drawn in the render that takes the focus
    if (move.tab !== undefined) setTab(move.tab);
    focusNext.current = move.focusId;
  };
  // after the render that draws the voice: focus it (the tile exists by now), then forget it
  useEffect(() => {
    if (!IS_WEB || focusNext.current === null) return;
    const id = focusNext.current;
    focusNext.current = null; // drawn in this very render (its tab moved with the key), so there is no later one to wait for
    document.getElementById(id)?.focus();
  });
  const fam = VOICE_FAMILIES[tab] ?? VOICE_FAMILIES[0];
  const famLine = fam?.line ?? "";
  return (
    <View style={styles.section} {...({ onKeyDown } as object)}>
      <Hero value={value} own={own} view={view} preview={preview} disabled={disabled} />
      <YourVoice value={value} own={own} disabled={disabled} onChoose={() => (preview.stop(), onChoose("own"))} />
      <View style={styles.tabs}>
        <Segmented label={t`Voice family`} options={familyWords().map((word, i) => ({ id: i, label: word }))} value={tab} onChange={(i) => setTab(i)} />
      </View>
      {fam ? (
        <>
          <Text variant="footnote" color="secondary" style={styles.familyLine}>
            {fam.line}
          </Text>
          <View role="radiogroup" aria-label={t`${famLine} voices`} style={styles.tiles}>
            {fam.voices.map((v) => (
              <Tile key={v.id} voice={v} line={fam.line} selected={value === v.id} disabled={disabled} view={view} onPress={() => onTile(v.id)} />
            ))}
          </View>
        </>
      ) : null}
    </View>
  );
}

/** The voice your Sylo has now: its orb, its name and what it sounds like, and a button that plays it. */
function Hero({
  value,
  own,
  view,
  preview,
  disabled,
}: {
  value: VoiceId;
  own: string | undefined;
  view: PreviewView;
  preview: VoicePreview;
  disabled: boolean;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const name = useAgentName();
  const sylo = value === "own" ? undefined : VOICES.find((v) => v.id === value);
  const on = sylo !== undefined && view.voice === sylo.id && view.phase !== "idle";
  const playing = on && view.phase === "playing";
  const voiceLabel = sylo?.name ?? "";
  return (
    <View style={[styles.hero, { backgroundColor: colors.bg.surface }]}>
      <VoiceOrb colors={sylo?.orb} mine={sylo === undefined} size={HERO_ORB} speaking={playing} shaped={on && !playing} />
      <Text variant="title.1" style={styles.heroName} accessibilityRole="header">
        {voiceName(value)}
      </Text>
      <Text variant="subheadline" color="secondary" align="center">
        {sylo?.line ?? own ?? t`How ${name} sounds on your calls`}
      </Text>
      {sylo ? (
        <View style={styles.hear}>
          <Button
            label={on ? t`Stop` : t`Hear ${voiceLabel}`}
            variant="secondary"
            size="card"
            block={false}
            disabled={disabled && !on}
            onPress={() => preview.toggle(sylo.id)}
            accessibilityHint={on ? t`Stops the sample` : t`Plays a sample of ${voiceLabel}`}
          />
        </View>
      ) : null}
    </View>
  );
}

/**
 * Your voice, in a row of its own above the tabs. Not made: Make your voice opens the recording. Made: the row chooses it (it is a voice like the
 * twelve) and Delete sits beside it, with ten seconds to undo. While your Sylo checks and makes it, the row says so.
 */
function YourVoice({ value, own, disabled, onChoose }: { value: VoiceId; own: string | undefined; disabled: boolean; onChoose: () => void }) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const voice = useCalls((s) => s.voice);
  const sending = useCalls((s) => s.voiceSending);
  const busy = useCalls((s) => s.voiceOp.busy);
  const phase = voicePhase(voice, sending);
  const now = useTicking(phase === "deleting");
  const selected = value === "own";
  const ownLine = own ?? "";
  if (phase === "ready") {
    return (
      <View style={[styles.own, { backgroundColor: colors.bg.surface }]}>
        <PressableScale
          nativeID={voiceDomId("own")}
          onPress={onChoose}
          disabled={disabled}
          pressScale="pressLarge"
          accessibilityRole="radio"
          accessibilityState={{ checked: selected, disabled }}
          aria-checked={selected}
          accessibilityLabel={t`Your voice. ${ownLine}`}
          containerStyle={styles.ownChoose}
          style={[styles.ownFace, IS_WEB && styles.inset]}
        >
          <VoiceOrb mine size={OWN_ORB} />
          <View style={styles.words}>
            <Text variant="body" style={selected && styles.chosen}>
              <Trans>Your voice</Trans>
            </Text>
            <Text variant="footnote" color="secondary">
              {own}
            </Text>
          </View>
          {selected ? <SymbolView name={sym("checkmark", "check")} size={16} weight="semibold" tintColor={colors.accent.text} /> : null}
        </PressableScale>
        <TextAction
          label={t`Delete`}
          name={t`Delete your voice`}
          tone="danger"
          busy={busy}
          hint={t`Calls go back to Aster. You have 10 seconds to undo it.`}
          onPress={() => {
            haptic("warning");
            useCalls.getState().deleteVoice();
          }}
        />
      </View>
    );
  }
  if (phase === "deleting") {
    const left = undoLeft(voice?.until ?? now, now);
    return (
      <View style={[styles.own, styles.ownPlain, { backgroundColor: colors.bg.surface }]}>
        <Row
          icon={MIC}
          title={t`Deleting your voice`}
          line={left > 0 ? t`${left} s to undo` : t`Deleting…`}
          action={{ label: t`Undo`, onPress: () => useCalls.getState().restoreVoice(), busy, disabled: left === 0 }}
        />
      </View>
    );
  }
  const working = phase === "sending" || phase === "checking" || phase === "making";
  return (
    <View style={[styles.own, styles.ownPlain, { backgroundColor: colors.bg.surface }]}>
      <Row
        icon={MIC}
        title={phase === "failed" ? t`Record again` : working ? t`Your voice` : t`Make your voice`}
        line={voiceLine(phase, undefined)}
        busy={working}
        href={"/settings/voice-clone" as Href}
      />
    </View>
  );
}

/** What a tile's hint says it does: choose and preview, or stop the preview playing. */
function tileHint(selected: boolean, on: boolean): string {
  if (on) return t`Stops its preview`;
  return selected ? t`Plays a preview` : t`Chooses it and plays a preview`;
}

/** One voice: its orb over its name and a play mark, ringed when it is the one. The orb's wave moves while its sample plays. */
function Tile({
  voice,
  line,
  selected,
  disabled,
  view,
  onPress,
}: {
  voice: (typeof VOICES)[number];
  line: string;
  selected: boolean;
  disabled: boolean;
  view: PreviewView;
  onPress: () => void;
}) {
  useLanguageUpdates();
  const { colors } = useTheme();
  const playing = view.voice === voice.id && view.phase === "playing";
  const loading = view.voice === voice.id && view.phase === "loading";
  const hint = tileHint(selected, playing || loading);
  const tileName = voice.name;
  return (
    <PressableScale
      nativeID={voiceDomId(voice.id)}
      onPress={onPress}
      disabled={disabled}
      pressScale="pressLarge"
      accessibilityRole="radio"
      accessibilityState={{ checked: selected, disabled }}
      aria-checked={selected}
      // the web has no hint (react-native-web drops it), so there it ends the label
      accessibilityLabel={IS_WEB ? t`${tileName}. ${line}. ${hint}` : t`${tileName}. ${line}`}
      accessibilityHint={hint}
      aria-busy={loading}
      containerStyle={styles.tileArea}
      style={[styles.tile, { backgroundColor: colors.bg.surface, borderColor: selected ? colors.accent.solid : "transparent" }, IS_WEB && styles.inset]}
    >
      <VoiceOrb colors={voice.orb} size={TILE_ORB} speaking={playing} shaped={loading} />
      <Text variant="subheadline" numberOfLines={1} style={selected && styles.chosen}>
        {voice.name}
      </Text>
      <SymbolView
        name={playing || loading ? STOP : PLAY}
        size={22}
        weight="regular"
        tintColor={playing || loading ? colors.accent.text : colors.text.tertiary}
      />
    </PressableScale>
  );
}

/** The voices' samples: one controller while the screen is up, quiet once it's left or covered. */
function useVoicePreview(): { readonly preview: VoicePreview; readonly view: PreviewView } {
  const base = useSession((s) => s.endpoints?.voiceSamples) ?? voiceSamplesFor(buildSettings());
  const baseNow = useRef(base);
  baseNow.current = base;
  const preview = useMemo(
    () =>
      new VoicePreview({
        load: (voice) => (baseNow.current === undefined ? Promise.reject(new Error("no link host")) : fetchSample(baseNow.current, voice)),
        make: makePlayer,
        pauseOthers: () => voicePlayback.pauseAll(),
      }),
    [],
  );
  useEffect(() => () => preview.dispose(), [preview]);
  useFocusEffect(useCallback(() => () => preview.stop(), [preview]));
  return { preview, view: useSyncExternalStore(preview.subscribe, preview.getView) };
}

/** The time, ticking each second while `on`. */
function useTicking(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [on]);
  return now;
}

const styles = StyleSheet.create({
  section: { marginTop: BLOCK_AIR },
  hero: { alignItems: "center", gap: 4, paddingHorizontal: 20, paddingTop: 24, paddingBottom: 20, borderRadius: radius.card, borderCurve: "continuous" },
  heroName: { marginTop: 10 },
  hear: { marginTop: 12 },
  own: { flexDirection: "row", alignItems: "center", marginTop: 12, paddingEnd: 8, borderRadius: radius.card, borderCurve: "continuous", overflow: "hidden" },
  ownPlain: { paddingEnd: 0, display: "flex", flexDirection: "column", alignItems: "stretch" },
  ownChoose: { flex: 1, minWidth: 0 },
  ownFace: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 64, paddingHorizontal: 16, paddingVertical: 10 },
  words: { flex: 1, gap: 2 },
  tabs: { marginTop: 16 },
  familyLine: { marginHorizontal: 4, marginTop: 12 },
  tiles: { flexDirection: "row", gap: 10, marginTop: 8 },
  tileArea: { flex: 1, flexBasis: 0, minWidth: 0 },
  tile: {
    alignSelf: "stretch",
    alignItems: "center",
    gap: 8,
    paddingTop: 16,
    paddingBottom: 12,
    paddingHorizontal: 4,
    borderRadius: radius.card,
    borderCurve: "continuous",
    borderWidth: RING,
  },
  // the weight rides in the face's name on the phones (design/typography.ts `face`): a weight alone draws no bolder there
  chosen: { ...face("600") },
  inset: { outlineOffset: -3 } as object,
});
