/**
 * Stars: ~24 slow-twinkling points for the Transcendence track (the ONLY place stars
 * are allowed). One implementation for native and web: Reanimated CSS animations on plain
 * views (UI thread on native, CSS on web), no Skia surface needed for 24 dots.
 *
 *   <Stars width={w} height={56} active={transcendent} />
 *
 * - Seeded, not random: positions, sizes, rhythms come from the index, so the sky is
 *   the same every time and never jumps on re-render.
 * - Twinkle: each star breathes .2 → 1 over 2.6–5.2 s (well away from the 0.2 Hz vestibular band
 *   because no two share a rhythm and the amplitude is tiny), `inOut`, alternating.
 * - Enter: the field fades in over 400 ms `out` while each star starts at its own phase;
 *   leave: 150 ms. Exits are faster than enters.
 * - Ambient gate: Reduce Motion or background pauses the twinkle where it is (phase held); the
 *   stars stay visible as a still sky, so the state is never carried by motion alone.
 *
 * Composition: Animated.View(field, opacity transition) > Animated.View(star)×n
 */
import { StyleSheet } from "react-native";
import Animated from "react-native-reanimated";

import { cssEase, duration } from "../design/motion";
import type { ViewStyleProp } from "../design/styles";
import { useAmbientMotion } from "../design/useReducedMotion";

export type StarsProps = {
  width: number;
  height: number;
  /** Show the sky (fades in 400 / out 150). */
  active: boolean;
  /** Twinkle (subject to the ambient gate). */
  moving?: boolean;
  count?: number;
  /** Keep stars out of a band at each end (pt), e.g. under rounded caps. */
  inset?: number;
  style?: ViewStyleProp;
};

/** The share of the height (centred) kept free of stars, where labels sit. */
const CLEAR = 0.4;
const TWINKLE = { from: { opacity: 0.2 }, to: { opacity: 1 } };

/** Deterministic 0..1 from an index and a salt (a tiny hash; no Math.random). */
function seeded(i: number, salt: number) {
  const s = Math.sin(i * 127.1 + salt * 311.7) * 43758.5453;
  return s - Math.floor(s);
}

export function Stars({ width, height, active, moving = true, count = 24, inset = 0, style }: StarsProps) {
  const run = useAmbientMotion(moving) && active;
  if (width <= 0) return null;
  const usable = Math.max(1, width - inset * 2);
  return (
    <Animated.View
      pointerEvents="none"
      style={[
        StyleSheet.absoluteFill,
        {
          opacity: active ? 1 : 0,
          transitionProperty: "opacity",
          // why: arriving is a slow reveal of a sky (rare, 400); leaving is quick (150)
          transitionDuration: active ? duration.slow : duration.quick,
          transitionTimingFunction: cssEase.out,
        },
        style,
      ]}
    >
      {Array.from({ length: count }, (_, i) => {
        // stratified x so the field is even, jittered so it isn't a grid
        const x = inset + ((i + 0.15 + seeded(i, 1) * 0.7) / count) * usable;
        // keep the label band clear (the middle 40%): stars sit above and below the words, never on them
        const band = seeded(i, 2);
        const lane = (height * (1 - CLEAR)) / 2 - 6;
        const y = i % 2 === 0 ? 4 + band * lane : height - 4 - band * lane;
        const r = 0.5 + seeded(i, 3) * 0.6; // 1–2.2 pt dots
        const bright = seeded(i, 4) > 0.86; // a few brighter stars with a soft halo
        return (
          <Animated.View
            key={i}
            style={{
              position: "absolute",
              left: x - r,
              top: y - r,
              width: r * 2,
              height: r * 2,
              borderRadius: r,
              backgroundColor: "#FFFFFF",
              boxShadow: bright ? "0 0 4px 1px rgba(255,255,255,0.55)" : undefined,
              animationName: TWINKLE,
              animationDuration: 2600 + seeded(i, 5) * 2600,
              animationDelay: -seeded(i, 6) * 5000, // negative: each star starts mid-phase
              animationDirection: "alternate",
              animationIterationCount: "infinite",
              animationTimingFunction: cssEase.inOut,
              animationPlayState: run ? "running" : "paused",
            }}
          />
        );
      })}
    </Animated.View>
  );
}
