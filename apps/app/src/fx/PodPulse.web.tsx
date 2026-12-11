/**
 * PodPulse (web): the pod's state as a 5×5 dot glyph, the one always-on spell. It sits
 * beside words that say the same state (never motion alone), so it's hidden from
 * VoiceOver.
 *
 *   <PodPulse />                         // reads the presence store (PodState + offline)
 *   <PodPulse size={44} state="sealed" /> // explicit (the Pod page, the lab)
 *
 * States map one to one to PodState:
 *   awake        a gentle breathe out from the centre: 0.62 + 0.12·sin(t·1.05 − d·2.4)
 *   working      three orbiters (r 0.62 / 0.40 / 0.80 of the grid, 2.2 / −1.7 / 1.15 rad/s) heat the dots
 *   sealing      the iris closes: dots dim from the rim inward (450 ms), then sealed
 *   sealed       dim and still; one heartbeat in the centre every 4 s
 *   unsealing    the iris opens from the centre (300 ms), then the breathe
 *   offline      dim and still (offline is never sealed)
 *   unreachable  one steady red dot in the centre, the rest dim (true red, never coral)
 * Changes crossfade: every dot eases toward its target at 0.16 a frame at 60 Hz (frame-rate free).
 *
 * Motion: one UI-thread frame clock at ~30 fps (no `sylo-loops` in this binary: README). It runs
 * only through the ambient gate (Reduce Motion, background, focus) and `moving`; paused, it holds
 * its phase. Still frames (Reduce Motion, `moving={false}`) crossfade in 200 ms (the calm twin).
 *
 * Composition: View(size, hidden from a11y) > 25 × Animated.View(dot, opacity from one shared array)
 */
import { useEffect } from "react";
import { type ColorValue, StyleSheet, View } from "react-native";
import Animated, { type SharedValue, useAnimatedStyle, useFrameCallback, useSharedValue, withTiming } from "react-native-reanimated";

import { useLivingMotion, useTheme } from "@/design";

import { CENTRE, CODE, D, DIM, N, type PodPulseProps, STILL_FADE, targets, usePodPulseState } from "./pod-pulse";

export type { PodPulseProps, PodPulseState } from "./pod-pulse";
export { usePodPulseState } from "./pod-pulse";

export function PodPulse({ size = 15, state: stateProp, moving = true, color }: PodPulseProps) {
  const { colors } = useTheme();
  const fromStore = usePodPulseState();
  const state = stateProp ?? fromStore;
  const code = CODE[state];
  // the still states never need a clock; the others only while the gate lets them move
  const animates = code !== 5 && code !== 6;
  const ambient = useLivingMotion(moving && animates);

  // what each dot shows: from → to by p (p = 1 while the clock runs; 0 → 1 for a still crossfade)
  const from = useSharedValue<number[]>(Array.from({ length: N * N }, () => 0.62));
  const to = useSharedValue<number[]>(Array.from({ length: N * N }, () => 0.62));
  const p = useSharedValue(1);
  const codeSV = useSharedValue(code);
  const t = useSharedValue(0);
  const since = useSharedValue(0);
  const acc = useSharedValue(0);

  useEffect(() => {
    codeSV.set(code);
    since.set(0);
    if (ambient) return;
    // a still frame (Reduce Motion, `moving={false}`, offline, unreachable): crossfaded in 200 ms
    const still: number[] = new Array(N * N);
    // sealing and unsealing hold their end frame; the breathe rests at t = 0, the orbiters parked
    targets(code === 2 ? 3 : code === 4 ? 0 : code, code === 1 ? 0.6 : 0, 1, still);
    if (code === 3) still[CENTRE] = DIM;
    const f = from.get();
    const tt = to.get();
    const k = p.get();
    from.set(f.map((v, i) => v + (tt[i] - v) * k));
    to.set(still);
    p.set(0);
    p.set(withTiming(1, { duration: STILL_FADE }));
  }, [code, ambient, codeSV, since, from, to, p]);

  const frame = useFrameCallback((info) => {
    "worklet";
    const dt = Math.min(0.1, (info.timeSincePreviousFrame ?? 16) / 1000);
    // ~30 fps: every other frame at 60 Hz, every fourth at 120 Hz (the frame budget)
    acc.set(acc.get() + dt);
    if (acc.get() < 1 / 32) return;
    const step = acc.get();
    acc.set(0);
    // the phase only advances while running, so a paused glyph resumes where it stopped
    t.set(t.get() + step);
    since.set(since.get() + step);
    let c = codeSV.get();
    // sealing settles into sealed, unsealing into the breathe, once their iris has run
    if (c === 2 && since.get() > 0.6) c = 3;
    if (c === 4 && since.get() > 0.45) c = 0;
    const out: number[] = new Array(N * N);
    targets(c, t.get(), since.get(), out);
    // start from what's on screen (a still crossfade may be mid-way)
    const f = from.get();
    const tt = to.get();
    const k0 = p.get();
    // 0.16 a frame at 60 Hz, whatever the real frame rate
    const k = 1 - Math.pow(1 - 0.16, step * 60);
    for (let i = 0; i < N * N; i++) {
      const shown = f[i] + (tt[i] - f[i]) * k0;
      out[i] = shown + (out[i] - shown) * k;
    }
    from.set(out);
    to.set(out);
    p.set(1);
  }, false);

  useEffect(() => {
    frame.setActive(ambient);
  }, [ambient, frame]);

  const dot = size / (N + (N - 1) * 0.55);
  const gap = dot * 0.55;
  const ink = color ?? colors.text.primary;

  return (
    <View style={{ width: size, height: size }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden pointerEvents="none">
      {D.map((_, i) => (
        <Dot
          key={i}
          i={i}
          from={from}
          to={to}
          p={p}
          size={dot}
          x={(i % N) * (dot + gap)}
          y={Math.floor(i / N) * (dot + gap)}
          color={code === 6 && i === CENTRE ? colors.status.dangerSolid : ink}
        />
      ))}
    </View>
  );
}

type DotProps = {
  i: number;
  from: SharedValue<number[]>;
  to: SharedValue<number[]>;
  p: SharedValue<number>;
  size: number;
  x: number;
  y: number;
  color: ColorValue;
};

function Dot({ i, from, to, p, size, x, y, color }: DotProps) {
  const style = useAnimatedStyle(() => {
    const f = from.get()[i];
    return { opacity: f + (to.get()[i] - f) * p.get() };
  });
  return <Animated.View style={[styles.dot, { width: size, height: size, borderRadius: size / 2, left: x, top: y, backgroundColor: color }, style]} />;
}

const styles = StyleSheet.create({
  dot: { position: "absolute" },
});
