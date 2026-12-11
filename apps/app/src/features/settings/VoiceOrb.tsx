/**
 * A voice's face: a soft orb in its own two colours (Sylo Light for your voice), with the voice
 * moving in it while it speaks.
 *
 *   <VoiceOrb colors={['#F7BFA0', '#DE6F93']} size={36} speaking={playing} />
 *   <VoiceOrb mine size={96} speaking shaped />        // your voice: the big one in Make your voice
 *
 * A soft light from the top left (a second, clear-to-white wash over the colours) keeps it an orb
 * rather than a flat disc. Decorative: the row beside it names the voice.
 */
import { LinearGradient } from "expo-linear-gradient";
import { StyleSheet, View } from "react-native";

import { angleToPoints, useTheme } from "@/design";

import { VoiceWave } from "./VoiceWave";

const DIAGONAL = angleToPoints(135);
const LIGHT = angleToPoints(160);

export function VoiceOrb({
  colors,
  mine = false,
  size = 36,
  speaking = false,
  shaped = false,
}: {
  colors?: readonly [string, string];
  mine?: boolean;
  size?: number;
  speaking?: boolean;
  shaped?: boolean;
}) {
  const { light } = useTheme();
  const fill = (mine ? light.deepCta.colors : (colors ?? ["#C9CDD6", "#8A90A0"])) as unknown as [string, string, ...string[]];
  const stops = mine ? (light.deepCta.locations as unknown as [number, number, ...number[]]) : undefined;
  const big = size >= 64;
  return (
    <View accessible={false} importantForAccessibility="no-hide-descendants" style={[styles.orb, { width: size, height: size, borderRadius: size / 2 }]}>
      <LinearGradient colors={fill} locations={stops} start={DIAGONAL.start} end={DIAGONAL.end} style={StyleSheet.absoluteFill} />
      <LinearGradient
        colors={["rgba(255,255,255,0.42)", "rgba(255,255,255,0)"]}
        locations={[0, 0.55]}
        start={LIGHT.start}
        end={LIGHT.end}
        style={StyleSheet.absoluteFill}
      />
      {speaking || shaped ? (
        <VoiceWave
          on={speaking}
          shaped={shaped}
          color="#FFFFFF"
          bars={big ? 7 : 4}
          height={big ? size * 0.42 : size * 0.4}
          barWidth={big ? 5 : 2.5}
          gap={big ? 5 : 2}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  orb: { overflow: "hidden", alignItems: "center", justifyContent: "center" },
});
