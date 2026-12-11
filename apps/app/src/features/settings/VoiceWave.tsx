/**
 * A voice, drawn: a few rounded bars that rise and fall while it speaks (a preview, your recording),
 * and lie low and still when it doesn't.
 *
 *   <VoiceWave on={playing} color={colors.accent.solid} />          // a preview button's face
 *   <VoiceWave on={recording} bars={24} height={44} level={0.8} />   // the recorder's meter
 *   <VoiceWave on={false} shaped … />                                 // at rest, still a voice (a hero)
 *
 * Decorative: whatever it shows is said in words beside it. Reduce Motion: the bars hold a still
 * wave shape instead of moving.
 */
import { useEffect } from "react";
import { StyleSheet, View } from "react-native";
import Animated, {
  cancelAnimation,
  Easing,
  type SharedValue,
  useAnimatedStyle,
  useSharedValue,
  withDelay,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";

import { useLivingMotion, useReducedMotion } from "@/design";

/** Each bar's own rhythm (ms) and reach, so the wave never marches in step. */
const RHYTHM = [430, 610, 380, 520, 690, 450, 560, 400];
const REACH = [0.55, 0.95, 0.7, 1, 0.6, 0.85, 0.5, 0.75];
/** The still shape (Reduce Motion, and a wave at rest): low at the ends, fuller in the middle. */
const still = (i: number, n: number) => 0.28 + 0.5 * Math.sin(((i + 0.5) / n) * Math.PI) * REACH[i % REACH.length];

export function VoiceWave({
  on,
  color,
  bars = 5,
  height = 16,
  barWidth = 3,
  gap = 2,
  level = 1,
  shaped = false,
}: {
  on: boolean;
  color: string;
  bars?: number;
  height?: number;
  barWidth?: number;
  gap?: number;
  level?: number /** At rest: the still wave shape, not a row of dots. */;
  shaped?: boolean;
}) {
  const reduced = useReducedMotion();
  // the bars move only while the screen is in front and the app is in the foreground: a preview left playing behind another tab draws nothing
  const live = useLivingMotion(on);
  const moving = on && !reduced && live;
  return (
    <View accessible={false} importantForAccessibility="no-hide-descendants" style={[styles.wave, { height, gap }]}>
      {Array.from({ length: bars }, (_, i) => (
        <Bar
          key={i}
          i={i}
          on={moving}
          rest={(on && !moving) || (!on && shaped) ? still(i, bars) : 0.18}
          color={color}
          height={height}
          width={barWidth}
          level={level}
        />
      ))}
    </View>
  );
}

function Bar({
  i,
  on,
  rest,
  color,
  height,
  width,
  level,
}: {
  i: number;
  on: boolean;
  rest: number;
  color: string;
  height: number;
  width: number;
  level: number;
}) {
  const h = useSharedValue(rest);
  useEffect(() => {
    if (!on) {
      cancelAnimation(h);
      h.set(withTiming(rest, { duration: 180 }));
      return;
    }
    const ms = RHYTHM[i % RHYTHM.length];
    const top = Math.min(1, 0.3 + 0.7 * REACH[(i * 3) % REACH.length] * level);
    h.set(
      withDelay(
        (i * 70) % 260,
        withRepeat(
          withSequence(
            withTiming(top, { duration: ms, easing: Easing.inOut(Easing.quad) }),
            withTiming(0.22, { duration: ms * 0.9, easing: Easing.inOut(Easing.quad) }),
          ),
          -1,
          true,
        ),
      ),
    );
    return () => cancelAnimation(h);
  }, [on, rest, i, h, level]);
  return <BarFace h={h} color={color} height={height} width={width} />;
}

function BarFace({ h, color, height, width }: { h: SharedValue<number>; color: string; height: number; width: number }) {
  const style = useAnimatedStyle(() => ({ height: Math.max(width, h.get() * height) }));
  return <Animated.View style={[{ width, borderRadius: width / 2, backgroundColor: color }, style]} />;
}

const styles = StyleSheet.create({
  wave: { flexDirection: "row", alignItems: "center", justifyContent: "center" },
});
