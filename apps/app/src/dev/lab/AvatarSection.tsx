/**
 * /lab?section=avatars: every avatar template in every state, live (the rig: presence/rig).
 *   &species=<id> one character, every state, large · &state=<state> one state, every character
 *   &size=<pt> (default 112) · &bg=pod (inside the pod window's warm interior)
 *   &roster=1 (&state=) every character in one grid, named · &compare=1 (&species=<id>) each character's render (the site's plush, where there is one) beside the rig, idle
 */
import { Image } from "expo-image";
import { useLocalSearchParams } from "expo-router";
import { StyleSheet, View } from "react-native";

import { useTheme } from "@/design";
import { Avatar } from "@/presence/rig/Avatar";
import { type AvatarState, STATES } from "@/presence/rig/pose";
import { SPECIES } from "@/presence/rig/species";
import { Text } from "@/ui";

/** The site's renders (sylo.im): the hedgehog's own, and the friends it shows. */
const RENDERS: Partial<Record<string, number>> = {
  hedgehog: require("@/assets/mascot/sylo-idle.webp"),
  fox: require("@/assets/friends/fox.webp"),
  bunny: require("@/assets/friends/bunny.webp"),
  owl: require("@/assets/friends/owl.webp"),
};

export function AvatarSection() {
  const { colors } = useTheme();
  const params = useLocalSearchParams<{ species?: string; state?: string; size?: string; bg?: string; compare?: string; roster?: string }>();
  const size = Number(params.size) || 112;
  if (params.compare === "1") return <Compare size={Number(params.size) || 170} only={params.species} />;
  if (params.roster === "1")
    return (
      <Roster size={Number(params.size) || 116} state={(STATES as readonly string[]).includes(params.state ?? "") ? (params.state as AvatarState) : "idle"} />
    );
  const species = SPECIES.filter((s) => !params.species || s.id === params.species);
  const states = STATES.filter((s) => !params.state || s === params.state) as AvatarState[];
  const ground = params.bg === "pod" ? "#E3DDD4" : colors.bg.surface;
  return (
    <View style={styles.wrap}>
      {species.map((sp) => (
        <View key={sp.id} style={styles.block}>
          <Text variant="headline">{`${sp.label} · ${sp.name}`}</Text>
          <View style={styles.row}>
            {states.map((st) => (
              <View key={st} style={styles.cell}>
                <View style={{ width: size, height: size, borderRadius: size / 2, backgroundColor: ground, overflow: "hidden" }}>
                  <Avatar species={sp.id} state={st} size={size} />
                </View>
                <Text variant="caption" color="secondary">
                  {st}
                </Text>
              </View>
            ))}
          </View>
        </View>
      ))}
    </View>
  );
}

/** Every character in one grid, named: the roster at a glance. */
function Roster({ size, state }: { size: number; state: AvatarState }) {
  const { colors } = useTheme();
  return (
    <View style={[styles.roster, { backgroundColor: "#F1EEEA" }]}>
      {SPECIES.map((sp) => (
        <View key={sp.id} style={styles.cell}>
          <Avatar species={sp.id} state={state} size={size} />
          <Text variant="subheadline.strong" style={{ color: colors.text.primary }}>
            {sp.name}
          </Text>
          <Text variant="caption" style={{ color: colors.text.secondary }}>
            {sp.label}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** Render | rig, side by side, on the render's own warm grey. */
function Compare({ size, only }: { size: number; only?: string }) {
  return (
    <View style={styles.wrap}>
      {SPECIES.filter((sp) => !only || sp.id === only).map((sp) => (
        <View key={sp.id} style={styles.block}>
          <Text variant="headline">{sp.label}</Text>
          <View style={styles.row}>
            <View style={[styles.tile, { width: size, height: size }]}>
              {RENDERS[sp.id] ? (
                <Image source={RENDERS[sp.id]} style={{ width: size, height: size }} contentFit="cover" />
              ) : (
                <Text variant="caption">no render</Text>
              )}
            </View>
            <View style={[styles.tile, { width: size, height: size }]}>
              <Avatar species={sp.id} state="idle" size={size} live={false} />
            </View>
          </View>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  roster: { flexDirection: "row", flexWrap: "wrap", justifyContent: "center", rowGap: 18, columnGap: 4, borderRadius: 24, paddingVertical: 22 },
  tile: { backgroundColor: "#ECE9E6", borderRadius: 16, overflow: "hidden", alignItems: "center", justifyContent: "center" },
  wrap: { gap: 24 },
  block: { gap: 10 },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 12 },
  cell: { alignItems: "center", gap: 4 },
});
