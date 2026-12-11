/**
 * StatusVeil: the canvas behind the status bar, on a page whose words can scroll under the clock
 * (the onboarding steps at large text sizes, where a step is taller than the window).
 *
 *   const [scrolled, onScroll] = useScrolled();
 *   <ScrollView onScroll={onScroll} scrollEventThrottle={16}>…</ScrollView>
 *   <StatusVeil shown={scrolled} />
 *
 * Solid through the status bar's words and clear 8 pt under it, on Chat's header ramp. It shows only
 * once the page has left its top: at rest nothing sits under the clock, and a wash reaching the top is
 * never covered. No status bar (the web), no veil.
 */
import { LinearGradient } from "expo-linear-gradient";
import { useState } from "react";
import { type NativeScrollEvent, type NativeSyntheticEvent, StyleSheet } from "react-native";
import Animated from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { withAlpha } from "../design/color";
import { cssEase, duration } from "../design/motion";
import { useTheme } from "../design/theme";

/** How far the veil reaches under the status bar: clear before a page's first line, which rests at the inset. */
const BELOW = 8;
/** The solid band stops this far above the inset's foot: the status bar's words sit above it. */
const SOLID_ABOVE = 8;
// 1 − smoothstep (Chat's header ramp): eases off the solid band and lands softly at clear
const RAMP = [0, 0.25, 0.5, 0.75, 1].map((t) => ({ t, a: 1 - t * t * (3 - 2 * t) }));

export function StatusVeil({ shown }: { shown: boolean }) {
  const { colors } = useTheme();
  const { top } = useSafeAreaInsets();
  if (top === 0) return null;
  const canvas = colors.bg.canvas;
  const height = top + BELOW;
  const solid = (top - SOLID_ABOVE) / height;
  const fadeColors = [canvas, ...RAMP.map((r) => withAlpha(canvas, r.a))] as unknown as [string, string, ...string[]];
  const fadeStops = [0, ...RAMP.map((r) => solid + (1 - solid) * r.t)] as unknown as [number, number, ...number[]];
  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.veil,
        { height, opacity: shown ? 1 : 0, transitionProperty: "opacity", transitionDuration: duration.quick, transitionTimingFunction: cssEase.out },
      ]}
    >
      <LinearGradient colors={fadeColors} locations={fadeStops} style={StyleSheet.absoluteFill} />
    </Animated.View>
  );
}

/** Whether a scroll view has left its top, as `[scrolled, onScroll]` (pair it with `scrollEventThrottle={16}`). */
export function useScrolled(): [boolean, (e: NativeSyntheticEvent<NativeScrollEvent>) => void] {
  const [scrolled, setScrolled] = useState(false);
  return [scrolled, (e) => setScrolled(e.nativeEvent.contentOffset.y > 1)];
}

const styles = StyleSheet.create({
  veil: { position: "absolute", top: 0, left: 0, right: 0 },
});
