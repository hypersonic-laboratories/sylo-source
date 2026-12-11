/**
 * Aurora: the light show Transcendence keeps going inside its pill while it is the stop chosen. Where ./Flourish is the one burst on
 * arrival, this is what stays: the pill never sits dead, and never gets busy.
 *
 *   <Aurora width={sw} height={48} running={ambient} />    // fills the pill's rounded clip, only while Transcendence is chosen
 *
 * `hues` false leaves the hue drift out (a slab much wider than the pill, where the mirrored gradient greys both ends: Settings' autonomy slider).
 *
 * `width` is one stop's: the stars sit from the pill's right end and the sheen's first pass comes after the thumb has landed, so the
 * show is placed right even while the pill is still wider than a stop; the hue layer simply fills the pill.
 *
 *   - a sheen: a soft, leaning band of light crosses the pill every 2.8 s (its first pass waits for the arrival burst to finish)
 *   - the hues drift: the same deep gradient, mirrored, breathes in and out over the base on a 7 s swell, so the blue and the ember
 *     slowly trade ends (white on it still holds >= 4.66:1: it is the same label gradient, reversed)
 *   - four tiny four-point stars twinkle and drift, each on its own rhythm and phase, so no two ever pulse together
 *
 * - Six animated nodes, transform and opacity only, absolutely placed inside the pill: nothing reflows, and nothing outside the pill
 *   moves. Reanimated CSS animations, infinite: on the UI thread on native, CSS @keyframes on the web.
 * - `running` is the caller's ambient gate (design/useAmbientMotion: Reduce Motion, the app in the background, the screen not focused):
 *   when false every loop pauses where it is (phase held). Under Reduce Motion the caller doesn't mount it at all: the gradient is still.
 * - Choosing another stop unmounts it (the pill's gradient fades out over it in 150 ms).
 * - Seeded, not random: the same show every time. Decorative: hidden from assistive tech.
 *
 * Composition: View(field, absolute) > Animated.View(hue > LinearGradient) · Animated.View(sheen > LinearGradient) · Animated.View(star > Svg)×4
 */
import { LinearGradient } from "expo-linear-gradient";
import { useMemo } from "react";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";
import Svg, { Path } from "react-native-svg";

import { angleToPoints, cssEase, syloLight } from "@/design";

/** The sheen's lean, the same as the arrival beam's. */
const LEAN = "18deg";
/** One sheen pass plus its rest. */
const SHEEN_PERIOD = 2800;
/** The first pass waits for the arrival burst (./Flourish ends by ~1 s). */
const SHEEN_FIRST = 1000;
/** The hue swell, one way (it alternates, so a full breath is twice this). */
const HUE_PERIOD = 3500;
const STARS = 4;
/** A four-point star with pinched sides, on a 10 × 10 box (./Flourish's). */
const STAR = "M5 0 Q5.7 4.3 10 5 Q5.7 5.7 5 10 Q4.3 5.7 0 5 Q4.3 4.3 5 0 Z";
const SHEEN = ["rgba(255,255,255,0)", "rgba(255,255,255,0.3)", "rgba(255,255,255,0)"] as const;
// the label gradient mirrored: its ends trade places, so fading it in drifts the hues without a colour white can't sit on
const MIRROR = angleToPoints(syloLight.deepCta.angle + 180);
const HUE = { from: { opacity: 0 }, to: { opacity: 0.38 } };

/** Deterministic 0..1 from an index and a salt (no Math.random). */
function seeded(i: number, salt: number) {
  const s = Math.sin(i * 53.3 + salt * 171.9) * 43758.5453;
  return s - Math.floor(s);
}

export function Aurora({ width, height, running, hues = true }: { width: number; height: number; running: boolean; hues?: boolean }) {
  const sheenWidth = Math.max(24, width * 0.36);
  const sweep = useMemo(
    () => ({
      // crosses in the first 40% of the period, then rests off the pill
      "0%": { opacity: 0, transform: [{ translateX: -sheenWidth }, { rotate: LEAN }] },
      "8%": { opacity: 1 },
      "34%": { opacity: 1 },
      "40%": { opacity: 0, transform: [{ translateX: width }, { rotate: LEAN }] },
      "100%": { opacity: 0, transform: [{ translateX: width }, { rotate: LEAN }] },
    }),
    [width, sheenWidth],
  );
  if (width <= 0) return null;
  const play = running ? "running" : "paused";
  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
      {hues ? (
        <Animated.View
          style={[
            StyleSheet.absoluteFill,
            {
              animationName: HUE,
              animationDuration: HUE_PERIOD,
              animationDirection: "alternate",
              animationIterationCount: "infinite",
              animationTimingFunction: cssEase.inOut,
              animationFillMode: "both",
              animationPlayState: play,
            },
          ]}
        >
          <LinearGradient
            colors={syloLight.deepCta.label.colors as unknown as [string, string, ...string[]]}
            locations={syloLight.deepCta.label.locations as unknown as [number, number, ...number[]]}
            start={MIRROR.start}
            end={MIRROR.end}
            style={StyleSheet.absoluteFill}
          />
        </Animated.View>
      ) : null}
      <Animated.View
        style={[
          styles.sheen,
          { width: sheenWidth, top: -height * 0.5, height: height * 2 },
          {
            animationName: sweep,
            animationDuration: SHEEN_PERIOD,
            animationDelay: SHEEN_FIRST,
            animationIterationCount: "infinite",
            animationTimingFunction: cssEase.inOut,
            animationFillMode: "both",
            animationPlayState: play,
          },
        ]}
      >
        <LinearGradient colors={SHEEN} start={{ x: 0, y: 0.5 }} end={{ x: 1, y: 0.5 }} style={StyleSheet.absoluteFill} />
      </Animated.View>
      {Array.from({ length: STARS }, (_, i) => {
        // spread along the pill, kept out of the round caps; above and below the word, alternately (the label band stays clear)
        const x = 14 + ((i + 0.2 + seeded(i, 1) * 0.6) / STARS) * (width - 28);
        const y = i % 2 === 0 ? height * (0.14 + seeded(i, 2) * 0.1) : height * (0.78 - seeded(i, 2) * 0.1);
        const size = 5 + seeded(i, 3) * 3;
        const dx = (seeded(i, 4) - 0.5) * 6;
        const dy = (i % 2 === 0 ? -1 : 1) * (1 + seeded(i, 5) * 2);
        const period = 2300 + seeded(i, 6) * 1500;
        return (
          <Animated.View
            key={i}
            style={{
              position: "absolute",
              // from the right: the field fills the whole pill, which is wider than one stop while it is still sliding in
              right: width - x - size / 2,
              top: y - size / 2,
              width: size,
              height: size,
              animationName: {
                "0%": { opacity: 0, transform: [{ translateX: 0 }, { translateY: 0 }, { scale: 0.3 }, { rotate: "0deg" }] },
                "45%": { opacity: 0.9, transform: [{ translateX: dx * 0.5 }, { translateY: dy * 0.5 }, { scale: 1 }, { rotate: "20deg" }] },
                "100%": { opacity: 0, transform: [{ translateX: dx }, { translateY: dy }, { scale: 0.3 }, { rotate: "45deg" }] },
              },
              animationDuration: period,
              // negative: each starts mid-phase, so they never pulse together
              animationDelay: -seeded(i, 7) * period,
              animationIterationCount: "infinite",
              animationTimingFunction: cssEase.inOut,
              animationFillMode: "both",
              animationPlayState: play,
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
  sheen: { position: "absolute", left: 0 },
});
