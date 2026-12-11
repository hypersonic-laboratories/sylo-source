/**
 * /lab?section=filmed: the filmed creatures (presence/media) beside the drawn rig, and the switch between them, live.
 *   &species=<id> the stage's creature (default: the first with a filmed set) · &size=<pt> the grid's cells (default 88)
 *   &live=1 the grid moves too (stills otherwise: every cell is a decoder) · &rm=1 Reduce Motion, as everywhere in the lab
 *
 * The stage plays what the app plays: each state button goes there the way the app would (through idle, or a crossfade into needs you
 * and guard), so going idle → X → idle shows both of X's transitions. The one-shot buttons play as your Sylo's reactions do.
 */
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";

import { colors as palette, useTheme } from "@/design";
import {
  type CreatureArt,
  type CreatureMedia,
  setCreatureArtOverride,
  setCreatureMediaOverride,
  useCreatureArt,
  useCreatureArtOverride,
  useCreatureMedia,
  useCreatureMediaOverride,
} from "@/presence/media/art";
import { EMPTY_ART, EmptyArt, type EmptyArtName } from "@/presence/media/EmptyArt";
import { FilmedCreature } from "@/presence/media/FilmedCreature";
import { FILES } from "@/presence/media/manifest";
import { hasVideo } from "@/presence/media/media";
import { type MediaTheme, ONE_SHOTS, type OneShot, THEMES } from "@/presence/media/names";
import { playCreatureOneShot } from "@/presence/media/oneshot";
import { DrawnAvatar } from "@/presence/rig/Avatar";
import { type AvatarState, STATES } from "@/presence/rig/pose";
import { SPECIES } from "@/presence/rig/species";
import type { Species } from "@/presence/store";
import { PressableScale, Text } from "@/ui";

import { Caption, Card, Row, Section } from "./LabKit";

export function FilmedSection() {
  const params = useLocalSearchParams<{ species?: string; size?: string; live?: string }>();
  const filmed = SPECIES.filter((sp) => FILES[sp.id]).map((sp) => sp.id);
  const species = (SPECIES.find((sp) => sp.id === params.species)?.id ?? filmed[0] ?? "hedgehog") as Species;
  const size = Number(params.size) || 88;
  return (
    <>
      <Switch />
      <Section title="Sets" note="Which creatures have a filmed set (assets/creatures): the rest are drawn whatever the switch says. Tap one for the stage.">
        <Row>
          {SPECIES.map((sp) => (
            <Chip
              key={sp.id}
              label={`${sp.label} · ${FILES[sp.id] ? `${FILES[sp.id]?.length} files` : "drawn"}`}
              on={sp.id === species}
              onPress={() => router.setParams({ species: sp.id })}
            />
          ))}
        </Row>
      </Section>
      <Stage species={species} />
      <EmptyScenes />
      <Section
        title="Every state"
        note="Filmed light · filmed dark · drawn, per state. Guard and offline are stills; wave plays once. &live=1 moves the grid too."
      >
        {filmed.length === 0 ? <Caption>No filmed set yet: run tools/creature-media/manifest.mjs once media is in assets/creatures.</Caption> : null}
        {filmed.map((sp) => (
          <Grid key={sp} species={sp} size={size} live={params.live === "1"} />
        ))}
      </Section>
    </>
  );
}

/** The live switch: the build's choice, or filmed or drawn everywhere until the app restarts. */
function Switch() {
  const art = useCreatureArt();
  const override = useCreatureArtOverride();
  const choices: { value: CreatureArt | null; label: string }[] = [
    { value: null, label: "The build's" },
    { value: "filmed", label: "Filmed" },
    { value: "drawn", label: "Drawn" },
  ];
  return (
    <>
      <Section title="Switch" note={`Every creature in the app draws ${art} now. "The build's" follows release.ts and EXPO_PUBLIC_SYLO_CREATURE_ART.`}>
        <Row>
          {choices.map((c) => (
            <Chip key={c.label} label={c.label} on={override === c.value} onPress={() => setCreatureArtOverride(c.value)} />
          ))}
        </Row>
      </Section>
      <MediaSwitch />
    </>
  );
}

/** Clear or pill: what every filmed creature sits on, until the app restarts (the arrival's hedgehog reads it at start). */
function MediaSwitch() {
  const media = useCreatureMedia();
  const override = useCreatureMediaOverride();
  const choices: { value: CreatureMedia | null; label: string }[] = [
    { value: null, label: "The build's" },
    { value: "clear", label: "Clear" },
    { value: "pill", label: "Pill" },
  ];
  return (
    <Section
      title="Media"
      note={`Filmed creatures sit on ${media === "clear" ? "nothing (cut out)" : "their pill"} now. "The build's" follows release.ts and EXPO_PUBLIC_SYLO_CREATURE_MEDIA.`}
    >
      <Row>
        {choices.map((c) => (
          <Chip key={c.label} label={c.label} on={override === c.value} onPress={() => setCreatureMediaOverride(c.value)} />
        ))}
      </Row>
    </Section>
  );
}

/** Backdrops a clear creature is judged on: it must read on any of them. */
const BACKDROPS: { label: string; style: object | null }[] = [
  { label: "none", style: null },
  { label: "blue", style: { backgroundColor: "#2F6FE4" } },
  { label: "coral", style: { backgroundColor: "#F27855" } },
  { label: "black", style: { backgroundColor: "#000000" } },
  { label: "sky", style: { experimental_backgroundImage: "linear-gradient(180deg, #2F7EC0 0%, #E8B7E2 60%, #F27855 100%)" } },
];

/** One creature, large, with every state and one-shot to play. */
function Stage({ species }: { species: Species }) {
  const [state, setState] = useState<AvatarState>("idle");
  const [look, setLook] = useState<MediaTheme>("light");
  const [backdrop, setBackdrop] = useState(0);
  const play = (shot: OneShot) => {
    if (shot === "wave") {
      setState("wave");
      return;
    }
    if (state === "wave") setState("idle");
    playCreatureOneShot(shot);
  };
  return (
    <Section title="Stage" note="Each state goes there as the app would; idle → X → idle plays both of X's transitions.">
      <Card>
        <Row style={styles.stage}>
          <View style={[styles.cell, BACKDROPS[backdrop]?.style]}>
            <FilmedCreature species={species} state={state} size={200} scheme={look} />
            <Caption>{`filmed · ${look}`}</Caption>
          </View>
          <View style={styles.cell}>
            <DrawnAvatar species={species} state={state} size={200} />
            <Caption>drawn</Caption>
          </View>
        </Row>
        <Text variant="subheadline.strong">States</Text>
        <Row>
          {STATES.map((st) => (
            <Chip key={st} label={st} on={st === state} onPress={() => setState(st)} />
          ))}
        </Row>
        <Text variant="subheadline.strong">One-shots</Text>
        <Row>
          {ONE_SHOTS.map((shot) => (
            <Chip key={shot} label={shot} on={false} disabled={!hasVideo(species, shot)} onPress={() => play(shot)} />
          ))}
        </Row>
        <Text variant="subheadline.strong">Theme</Text>
        <Row>
          {[...THEMES, "clear" as const].map((t) => (
            <Chip key={t} label={t} on={t === look} onPress={() => setLook(t)} />
          ))}
        </Row>
        <Text variant="subheadline.strong">Backdrop</Text>
        <Row>
          {BACKDROPS.map((b, i) => (
            <Chip key={b.label} label={b.label} on={i === backdrop} onPress={() => setBackdrop(i)} />
          ))}
        </Row>
      </Card>
    </Section>
  );
}

/** The nine empty-screen scenes on each theme's canvas: transparent, so each must read on both. */
function EmptyScenes() {
  return (
    <Section title="Empty screens" note="assets/art/empty, on each theme's canvas. Shown above an empty state's words only when the creatures are filmed.">
      {THEMES.map((t) => (
        <View key={t} style={[styles.scenes, { backgroundColor: palette[t].bg.canvas }]}>
          {(Object.keys(EMPTY_ART) as EmptyArtName[]).map((name) => (
            <View key={name} style={styles.cell}>
              <EmptyArt name={name} size={120} />
              <Text variant="caption" style={{ color: palette[t].text.tertiary }}>
                {name}
              </Text>
            </View>
          ))}
        </View>
      ))}
    </Section>
  );
}

function Grid({ species, size, live }: { species: Species; size: number; live: boolean }) {
  const { colors } = useTheme();
  return (
    <View style={styles.block}>
      <Text variant="headline">{species}</Text>
      <View style={styles.grid}>
        {STATES.map((st) => (
          <View key={st} style={styles.cell}>
            <View style={styles.trio}>
              {[...THEMES, "clear" as const].map((t) => (
                <FilmedCreature key={t} species={species} state={st} size={size} live={live} scheme={t} />
              ))}
              <View style={{ width: size, height: size, borderRadius: size * 0.28, backgroundColor: colors.pod.interior, overflow: "hidden" }}>
                <DrawnAvatar species={species} state={st} size={size} live={live} />
              </View>
            </View>
            <Caption>{st}</Caption>
          </View>
        ))}
      </View>
    </View>
  );
}

function Chip({ label, on, onPress, disabled = false }: { label: string; on: boolean; onPress: () => void; disabled?: boolean }) {
  const { colors } = useTheme();
  return (
    <PressableScale
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ selected: on, disabled }}
      accessibilityLabel={label}
      style={[styles.chip, { backgroundColor: on ? colors.bg.inverse : colors.bg.sunken, opacity: disabled ? 0.4 : 1 }]}
    >
      <Text variant="footnote" style={{ color: on ? colors.text.inverse : colors.text.secondary }}>
        {label}
      </Text>
    </PressableScale>
  );
}

const styles = StyleSheet.create({
  stage: { justifyContent: "center", gap: 24 },
  block: { gap: 8 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 16 },
  cell: { alignItems: "center", gap: 6 },
  trio: { flexDirection: "row", gap: 6 },
  scenes: { flexDirection: "row", flexWrap: "wrap", gap: 16, padding: 16, borderRadius: 20 },
  chip: { paddingHorizontal: 12, paddingVertical: 7, borderRadius: 999, minHeight: 32, justifyContent: "center" },
});
