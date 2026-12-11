/**
 * TypingWave: three Sylo Light beads shown only before the first event of a turn (it is
 * the screen's one loop until a step or a word arrives). KyKu TypingWave math, ported:
 *
 *   along = (t mod 1.4)/1.4 ; head = (along < .5 ? along·2 : 2 − along·2)·3 − 0.5   (forth and back)
 *   per dot i: amount = exp(−1.6 (i − head)²) → opacity .55 + .45·amount, scale .85 + .2·amount
 *   colour walks the closed Sylo Light ring every 2.8 s, each dot a step behind the one before.
 *
 * Never a jumping loop. Reduce Motion (or Motion set to Reduced): the beads breathe together in opacity only, nothing travels, scales or changes colour
 * (a reply is on its way: that is status, and Reduce Motion softens it, never freezes it). Backgrounded or out of sight: still beads. One UI-thread clock.
 * The maths of the three modes is ./typing-math.ts; how the app is moving is design/useReducedMotion.ts's word (useTypingMotion).
 */
import { useEffect } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { interpolateColor, type SharedValue, useAnimatedStyle, useFrameCallback, useSharedValue } from "react-native-reanimated";
import type { TypingMotion } from "../design/motion-choice";
import type { ViewStyleProp } from "../design/styles";
import { useTheme } from "../design/theme";
import { useTypingMotion } from "../design/useReducedMotion";
import { typingDot } from "./typing-math";

const DOT = 7;
const GAP = 5;

export function TypingWave({ moving = true, style }: { moving?: boolean; style?: ViewStyleProp }) {
  const mode = useTypingMotion(moving);
  const run = mode !== "still";
  const t = useSharedValue(0); // seconds
  const last = useSharedValue(-1);
  const frame = useFrameCallback((info) => {
    "worklet";
    const prev = last.get();
    last.set(info.timestamp);
    if (prev < 0) return;
    t.set(t.get() + Math.min(info.timestamp - prev, 64) / 1000);
  }, false);
  useEffect(() => {
    frame.setActive(run);
    if (!run) last.set(-1);
  }, [frame, run, last]);

  return (
    <View style={[styles.row, style]} accessible={false} importantForAccessibility="no-hide-descendants">
      {[0, 1, 2].map((i) => (
        <Dot key={i} i={i} t={t} mode={mode} />
      ))}
    </View>
  );
}

function Dot({ i, t, mode }: { i: number; t: SharedValue<number>; mode: TypingMotion }) {
  const theme = useTheme();
  const ring = theme.light.ring;
  const stops = ring.locations as number[];
  const colors = ring.colors as string[];
  const s = useAnimatedStyle(() => {
    const look = typingDot(mode, t.get(), i);
    return {
      opacity: look.opacity,
      transform: [{ scale: look.scale }],
      backgroundColor: interpolateColor(look.hue, stops, colors),
    };
  });
  return <Animated.View style={[styles.dot, s]} />;
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", alignItems: "center", gap: GAP, height: 25 },
  dot: { width: DOT, height: DOT, borderRadius: DOT / 2 },
});
