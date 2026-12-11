/**
 * Flourish: the one moment of drama on the autonomy track, played once when the thumb arrives at Transcendence. A soft beam of light
 * sweeps across the lit pill, and a few tiny four-point stars flare and drift off as it passes. About a second, then nothing: the pill's
 * own quiet stars (fx/Stars) carry the state from there.
 *
 *   <Flourish key={plays} width={sw} height={48} />     // a new key plays it again; mounted inside the pill's rounded clip
 *
 * - One implementation for native and web: Reanimated CSS animations on plain views (UI thread on native, CSS on web). Transform and
 *   opacity only, absolutely placed inside the pill, so nothing reflows and nothing outside the pill moves.
 * - Seeded, not random: the stars' places and rhythms come from their index, so it plays the same every time.
 * - Timing: the beam waits for the thumb's leading edge to land (140 ms), crosses in 620 ms `inOut`; the stars flare behind it, each
 *   over 520–640 ms, all done by ~1 s. Fill mode `both`: nothing shows before its delay or after its end.
 * - Reduce Motion: not mounted (the caller's gradient crossfade is the whole change).
 * - Decorative: hidden from assistive tech; the radios carry the meaning.
 *
 * Composition: View(field, absolute) > Animated.View(beam > LinearGradient) · Animated.View(star > Svg)×n
 */
import { LinearGradient } from "expo-linear-gradient";
import { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";

import { cssEase } from "@/design";

/** The beam's lean, so it reads as light, not a wipe. */
const LEAN = "18deg";
/** The beam waits for the thumb's leading edge to land. */
const BEAM_DELAY = 140;
const BEAM_DURATION = 620;
const STARS = 5;
/** A four-point star with pinched sides, on a 10 × 10 box. */
const STAR = "M5 0 Q5.7 4.3 10 5 Q5.7 5.7 5 10 Q4.3 5.7 0 5 Q4.3 4.3 5 0 Z";
const BEAM = ["rgba(255,255,255,0)", "rgba(255,255,255,0.5)", "rgba(255,255,255,0)"] as const;

/** Deterministic 0..1 from an index and a salt (no Math.random). */
function seeded(i: number, salt: number) {
  const s = Math.sin(i * 91.7 + salt * 237.3) * 43758.5453;
  return s - Math.floor(s);
}

export function Flourish({ width, height }: { width: number; height: number }) {
  const beamWidth = Math.max(24, width * 0.42);
  const sweep = useMemo(
    () => ({
      "0%": { opacity: 0, transform: [{ translateX: -beamWidth }, { rotate: LEAN }] },
      "20%": { opacity: 1 },
      "80%": { opacity: 1 },
      "100%": { opacity: 0, transform: [{ translateX: width + beamWidth * 0.2 }, { rotate: LEAN }] },
    }),
    [width, beamWidth],
  );
  if (width <= 0) return null;
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      <Animated.View
        style={[
          styles.beam,
          { width: beamWidth, top: -height * 0.5, height: height * 2 },
          {
            animationName: sweep,
            animationDuration: BEAM_DURATION,
            animationDelay: BEAM_DELAY,
            animationTimingFunction: cssEase.inOut,
            animationFillMode: "both",
          },
        ]}
      >
        <LinearGradient colors={BEAM} start={{ x: 0, y: 0.5 }} end={{ x: 1, y: 0.5 }} style={StyleSheet.absoluteFill} />
      </Animated.View>
      {Array.from({ length: STARS }, (_, i) => {
        // spread along the beam's path, kept out of the round caps; each flares as the beam passes its place
        const along = (i + 0.3 + seeded(i, 1) * 0.4) / STARS;
        const x = 10 + along * (width - 20);
        // above or below the word, alternately (the label band stays clear)
        const y = i % 2 === 0 ? height * (0.12 + seeded(i, 2) * 0.12) : height * (0.76 - seeded(i, 2) * 0.12);
        const size = 6 + seeded(i, 3) * 4;
        const dx = 4 + seeded(i, 4) * 8;
        const dy = (i % 2 === 0 ? -1 : 1) * (2 + seeded(i, 5) * 4);
        const spin = `${(seeded(i, 6) > 0.5 ? 1 : -1) * 45}deg`;
        return (
          <Animated.View
            key={i}
            style={{
              position: "absolute",
              left: x - size / 2,
              top: y - size / 2,
              width: size,
              height: size,
              animationName: {
                "0%": { opacity: 0, transform: [{ translateX: 0 }, { translateY: 0 }, { scale: 0.2 }, { rotate: "0deg" }] },
                "35%": { opacity: 1, transform: [{ translateX: dx * 0.35 }, { translateY: dy * 0.35 }, { scale: 1 }, { rotate: "0deg" }] },
                "100%": { opacity: 0, transform: [{ translateX: dx }, { translateY: dy }, { scale: 0.5 }, { rotate: spin }] },
              },
              animationDuration: 520 + seeded(i, 7) * 120,
              animationDelay: BEAM_DELAY + along * BEAM_DURATION * 0.75,
              animationTimingFunction: cssEase.out,
              animationFillMode: "both",
            }}
          >
            <Svg width={size} height={size} viewBox="0 0 10 10">
              <Path d={STAR} fill="#FFFFFF" />
            </Svg>
          </Animated.View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  beam: { position: "absolute", left: 0 },
});
