/**
 * Sylo's hand on the page sketch: an ink ring that glides to whatever the latest action names, and
 * the small ripple a click leaves. Also the ripple your own taps leave while you drive.
 *
 *   <Cursor x={point.x * k} y={point.y * k} size={20} />      // screen points inside the page
 *   <Ripple key={press} x={…} y={…} size={20} />                // one-shot: re-key it to play again
 *
 * - The ring is ink (`bg.inverse`: near-black on a light page, near-white on a dark one) with a faint
 *   fill and the thumb shadow, so it reads over the brand band, a field or a photo alike.
 * - It glides on `settle` (no overshoot: it's a hand, not a toy). Reduce Motion: it jumps, hidden
 *   by a 150 ms crossfade (out, move, in), so where it went is still told by where it is.
 * - The ripple grows from the ring and fades in 450 ms on `out`; under Reduce Motion it only fades.
 * - Decorative: hidden from assistive tech (the live line and the view's announcements say what
 *   happened).
 */
import { useEffect } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { useAnimatedStyle, useSharedValue, withDelay, withSequence, withSpring, withTiming } from "react-native-reanimated";

import { cssEase, ease, ms, springs, useReducedMotion, useTheme, withAlpha } from "@/design";

export function Cursor({ x, y, size = 20, visible = true }: { x: number; y: number; size?: number; visible?: boolean }) {
  const { colors, elevation } = useTheme();
  const reduced = useReducedMotion();
  const half = size / 2;
  const px = useSharedValue(x - half);
  const py = useSharedValue(y - half);
  const o = useSharedValue(visible ? 1 : 0);

  useEffect(() => {
    const tx = x - half;
    const ty = y - half;
    if (px.get() === tx && py.get() === ty) return;
    if (reduced) {
      // a jump, hidden at its least visible moment
      const out = { duration: ms(70), easing: ease.out };
      o.set(withSequence(withTiming(0, out), withTiming(visible ? 1 : 0, { duration: ms(110), easing: ease.out })));
      px.set(withDelay(ms(70), withTiming(tx, { duration: 0 })));
      py.set(withDelay(ms(70), withTiming(ty, { duration: 0 })));
      return;
    }
    px.set(withSpring(tx, springs.settle));
    py.set(withSpring(ty, springs.settle));
  }, [x, y, half, reduced, visible, px, py, o]);

  useEffect(() => {
    o.set(withTiming(visible ? 1 : 0, { duration: ms(150), easing: ease.out }));
  }, [visible, o]);

  const style = useAnimatedStyle(() => ({ opacity: o.get(), transform: [{ translateX: px.get() }, { translateY: py.get() }] }));
  return (
    <Animated.View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[
        styles.ring,
        {
          width: size,
          height: size,
          borderRadius: half,
          borderColor: colors.bg.inverse,
          backgroundColor: withAlpha(colors.bg.inverse, 0.12),
          boxShadow: elevation.thumb,
        },
        style,
      ]}
    />
  );
}

const GROW = { from: { opacity: 0.55, transform: [{ scale: 0.7 }] }, to: { opacity: 0, transform: [{ scale: 2.4 }] } };
const FADE = { from: { opacity: 0.5, transform: [{ scale: 1.6 }] }, to: { opacity: 0, transform: [{ scale: 1.6 }] } };

/** The ring a click leaves where it landed. One-shot: give it a new `key` to play it again. */
export function Ripple({ x, y, size = 20 }: { x: number; y: number; size?: number }) {
  const { colors } = useTheme();
  const reduced = useReducedMotion();
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={[styles.at, { left: x - size / 2, top: y - size / 2 }]}
    >
      <Animated.View
        style={[
          { width: size, height: size, borderRadius: size / 2, borderWidth: 1.5, borderColor: colors.bg.inverse },
          { animationName: reduced ? FADE : GROW, animationDuration: ms(450), animationFillMode: "both", animationTimingFunction: cssEase.out },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  ring: { position: "absolute", top: 0, left: 0, borderWidth: 2 },
  at: { position: "absolute" },
});
