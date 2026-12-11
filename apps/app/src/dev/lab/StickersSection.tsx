/**
 * /lab?section=stickers: every sticker (features/stickers/art), in both themes and every state, one pack to a row as the book shows them.
 *   &species=<id> | all (default hedgehog: the creature each earned sticker is drawn with) · &state=earned | locked | secret (default all)
 *   &size=<pt> (default 88, the book's) · &words=0 (no names and lines under them)
 *   &perf=1 a book of 35 stickers (earned, or &state=), mounted fresh: how long it takes to mount and to its first frame (Remount: again, warm)
 *   &compare=1 every pose the stickers use, three ways: the rig held still (AvatarSvg, live={false}), the still SVG (StillAvatarSvg),
 *             and what the stickers draw (StillCreature: on the web, an image of it). All three should be the same creature.
 *   &art=1 every earned sticker filmed (its image, assets/stickers) beside drawn, in both themes
 * Foil and holo play their sweep as they mount; Replay mounts them again. ?rm=1 (Reduce Motion): no sweep.
 */
import { STICKERS, type StickerPack, stickerPacks, stickersIn } from "@sylo/protocol/client/stickers";
import { router, useLocalSearchParams } from "expo-router";
import { type ReactNode, useEffect, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { wordsFor } from "@/core/stickers/words";
import { colors, radius, type Scheme, useTheme } from "@/design";
import { ART, type StickerState, stickerTilt } from "@/features/stickers/art/model";
import { StickerArt } from "@/features/stickers/art/StickerArt";
import { AvatarSvg, StillAvatarSvg } from "@/presence/rig/AvatarSvg";
import { StillCreature } from "@/presence/rig/StillCreature";
import { SPECIES } from "@/presence/rig/species";
import type { Species } from "@/presence/store";
import { PressableScale, Text } from "@/ui";

const SCHEMES: readonly Scheme[] = ["light", "dark"];
const STATES: readonly StickerState[] = ["earned", "locked", "secret"];

export function StickersSection() {
  const params = useLocalSearchParams<{ species?: string; state?: string; size?: string; words?: string; perf?: string; compare?: string; art?: string }>();
  const [round, setRound] = useState(0);
  const size = Number(params.size) || 88;
  const all = params.species === "all";
  const species: Species[] = all ? SPECIES.map((each) => each.id) : [(SPECIES.find((each) => each.id === params.species)?.id ?? "hedgehog") as Species];
  const states = STATES.filter((each) => !params.state || params.state === each);
  const words = params.words !== "0";

  if (params.art === "1") return <FilmedAndDrawn species={species[0] ?? "hedgehog"} size={size} />;
  if (params.compare === "1") return <Compare species={species} size={Number(params.size) || 120} />;
  if (params.perf === "1") return <Perf species={species[0]} size={size} state={states.length === 1 ? states[0] : "earned"} />;
  return (
    <View style={styles.wrap}>
      <Chips
        options={["all", ...SPECIES.map((each) => each.id)]}
        on={all ? "all" : species[0]}
        onPick={(value) => router.setParams({ species: value })}
        trailing={{ label: "Replay", onPress: () => setRound((r) => r + 1) }}
      />
      <Text variant="footnote" color="tertiary">
        {`${STICKERS.length} stickers · ${species.length === 1 ? species[0] : "every species"} · ${states.join(", ")}`}
      </Text>
      {SCHEMES.map((scheme) => (
        <View key={`${scheme}${round}`} style={[styles.panel, { backgroundColor: colors[scheme].bg.canvas, borderColor: colors[scheme].border.subtle }]}>
          <Text variant="headline" style={{ color: colors[scheme].text.primary }}>
            {scheme === "light" ? "Light" : "Dark"}
          </Text>
          {species.map((sp) => (
            <View key={sp} style={styles.block}>
              {all ? (
                <Text variant="subheadline.strong" style={{ color: colors[scheme].text.secondary }}>
                  {sp}
                </Text>
              ) : null}
              {stickerPacks.map((pack) => (
                <Pack key={pack} pack={pack} species={sp} states={states} scheme={scheme} size={size} words={words} />
              ))}
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

/** One pack: a row per state, scrolling sideways as the book's rows do. */
function Pack({
  pack,
  species,
  states,
  scheme,
  size,
  words,
}: {
  pack: StickerPack;
  species: Species;
  states: readonly StickerState[];
  scheme: Scheme;
  size: number;
  words: boolean;
}) {
  const c = colors[scheme];
  const stickers = stickersIn(pack);
  // a secret slot is only ever a secret pack's
  const shown = states.filter((state) => state !== "secret" || pack === "secret");
  if (shown.length === 0) return null;
  return (
    <View style={styles.pack}>
      <Text variant="eyebrow" style={{ color: c.text.tertiary }}>
        {pack}
      </Text>
      {shown.map((state) => (
        <ScrollView key={state} horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.row}>
          {stickers.map((sticker) => {
            const said = wordsFor(sticker.id, state);
            return (
              <View key={sticker.id} style={[styles.cell, { width: size + 28 }]}>
                <View style={{ transform: [{ rotate: `${state === "earned" ? stickerTilt(sticker.id) : 0}deg` }] }}>
                  <StickerArt id={sticker.id} size={size} species={species} state={state} scheme={scheme} />
                </View>
                {words ? (
                  <>
                    <Text variant="caption" align="center" style={{ color: c.text.primary }} numberOfLines={1}>
                      {said.name}
                    </Text>
                    <Text variant="caption" align="center" style={{ color: c.text.tertiary }} numberOfLines={3}>
                      {said.line}
                    </Text>
                  </>
                ) : null}
              </View>
            );
          })}
        </ScrollView>
      ))}
    </View>
  );
}

/**
 * A book of 35 earned stickers, mounted fresh, timed: from this component's first render to the commit (every sticker's views made), and
 * to the first frame after it (drawn). Rough, and on whatever runs it: the number that matters is a low-end Android's.
 */
function Perf({ species, size, state }: { species: Species; size: number; state: StickerState }) {
  const [round, setRound] = useState(0);
  const [result, setResult] = useState<string>("measuring…");
  return (
    <View style={styles.wrap}>
      <Chips
        options={SPECIES.map((each) => each.id)}
        on={species}
        onPick={(value) => router.setParams({ species: value })}
        trailing={{
          label: "Remount",
          onPress: () => {
            setResult("measuring…");
            setRound((r) => r + 1);
          },
        }}
      />
      <Text variant="headline" accessibilityLiveRegion="polite">
        {result}
      </Text>
      <Timed key={round} onDone={setResult} round={round} state={state}>
        <View style={styles.grid}>
          {STICKERS.map((sticker) => (
            <View key={sticker.id} style={{ transform: [{ rotate: `${stickerTilt(sticker.id)}deg` }] }}>
              <StickerArt id={sticker.id} size={size} species={species} state={state} />
            </View>
          ))}
        </View>
      </Timed>
    </View>
  );
}

function Timed({ children, onDone, round, state }: { children: ReactNode; onDone: (said: string) => void; round: number; state: StickerState }) {
  const [start] = useState(() => performance.now());
  useEffect(() => {
    const mounted = performance.now() - start;
    const said = `${STICKERS.length} ${state} stickers (${round === 0 ? "cold" : "warm"}): mounted in ${Math.round(mounted)} ms`;
    // said at once: a hidden window holds animation frames back, so "drawn by" may never come
    console.log(`[stickers.perf] ${said}`);
    onDone(said);
    const frame = requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        const drawn = `${said}, drawn by ${Math.round(performance.now() - start)} ms`;
        console.log(`[stickers.perf] ${drawn}`);
        onDone(drawn);
      }),
    );
    return () => cancelAnimationFrame(frame);
  }, [start, onDone, round, state]);
  return <>{children}</>;
}

/** The poses the stickers use, each drawn three ways: the rig held still, the still SVG, and the stickers' StillCreature. */
function Compare({ species, size }: { species: Species[]; size: number }) {
  const poses = [...new Set(Object.values(ART).map((each) => each.pose))];
  return (
    <View style={styles.wrap}>
      {species.map((sp) => (
        <View key={sp} style={styles.grid}>
          {poses.map((pose) => (
            <View key={pose} style={styles.cell}>
              <View style={styles.pair}>
                <AvatarSvg species={sp} state={pose} size={size} live={false} />
                <StillAvatarSvg species={sp} state={pose} size={size} />
                <StillCreature species={sp} state={pose} size={size} />
              </View>
              <Text variant="caption">{`${sp} · ${pose}`}</Text>
            </View>
          ))}
        </View>
      ))}
    </View>
  );
}

/** Every earned sticker filmed beside drawn, on both themes' canvases: the image and its finish against the code-drawn art. */
function FilmedAndDrawn({ species, size }: { species: Species; size: number }) {
  const [round, setRound] = useState(0);
  return (
    <View style={styles.wrap}>
      <Chips
        options={SPECIES.map((each) => each.id)}
        on={species}
        onPick={(value) => router.setParams({ species: value })}
        trailing={{ label: "Replay", onPress: () => setRound((r) => r + 1) }}
      />
      {SCHEMES.map((scheme) => (
        <View key={`${scheme}${round}`} style={[styles.panel, { backgroundColor: colors[scheme].bg.canvas, borderColor: colors[scheme].border.subtle }]}>
          <Text variant="headline" style={{ color: colors[scheme].text.primary }}>
            {`${scheme === "light" ? "Light" : "Dark"} · filmed, drawn`}
          </Text>
          <View style={styles.grid}>
            {STICKERS.map((sticker) => (
              <View key={sticker.id} style={styles.cell}>
                <View style={styles.pair}>
                  {(["filmed", "drawn"] as const).map((art) => (
                    <View key={art} style={{ transform: [{ rotate: `${stickerTilt(sticker.id)}deg` }] }}>
                      <StickerArt id={sticker.id} size={size} species={species} state="earned" scheme={scheme} art={art} />
                    </View>
                  ))}
                </View>
                <Text variant="caption" style={{ color: colors[scheme].text.tertiary }}>{`${sticker.id} · ${sticker.finish}`}</Text>
              </View>
            ))}
          </View>
        </View>
      ))}
    </View>
  );
}

/** A row of choices, one lit, and an action at its end. */
function Chips({
  options,
  on,
  onPick,
  trailing,
}: {
  options: readonly string[];
  on: string;
  onPick: (value: string) => void;
  trailing: { label: string; onPress: () => void };
}) {
  const { colors: c } = useTheme();
  return (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chips}>
      {options.map((option) => (
        <PressableScale
          key={option}
          onPress={() => onPick(option)}
          accessibilityRole="button"
          accessibilityState={{ selected: option === on }}
          accessibilityLabel={option}
          style={[styles.chip, { backgroundColor: option === on ? c.bg.inverse : c.bg.sunken }]}
        >
          <Text variant="subheadline.strong" style={{ color: option === on ? c.text.inverse : c.text.secondary }}>
            {option}
          </Text>
        </PressableScale>
      ))}
      <PressableScale
        onPress={trailing.onPress}
        accessibilityRole="button"
        accessibilityLabel={trailing.label}
        style={[styles.chip, { backgroundColor: c.bg.surface }]}
      >
        <Text variant="subheadline.strong">{trailing.label}</Text>
      </PressableScale>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  wrap: { gap: 14, paddingTop: 12 },
  panel: { borderRadius: radius.card, borderCurve: "continuous", borderWidth: StyleSheet.hairlineWidth, padding: 16, gap: 18 },
  block: { gap: 14 },
  pack: { gap: 8 },
  row: { gap: 4, paddingVertical: 6 },
  cell: { alignItems: "center", gap: 2 },
  grid: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  pair: { flexDirection: "row" },
  chips: { gap: 8, paddingVertical: 8 },
  chip: { borderRadius: radius.full, paddingHorizontal: 14, minHeight: 36, justifyContent: "center", borderCurve: "continuous" },
});
