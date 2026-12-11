/**
 * Sky (web twin): three CSS radial blobs drifting with keyframes, SVG-noise grain, the same props.
 * `reveal` / `gain` as shared values are read on the UI runtime via an Animated wrapper (opacity),
 * so the bloom degrades to a fade on web.
 */
import { useEffect } from "react";
import { StyleSheet } from "react-native";
import Animated, { useAnimatedStyle } from "react-native-reanimated";

import { withAlpha } from "../design/color";
import { cssCurve } from "../design/motion";
import { useTheme } from "../design/theme";
import { syloLight } from "../design/tokens";
import { useAmbientMotion } from "../design/useReducedMotion";
import { injectCSS } from "./injectCSS.web";
import type { SkyProps } from "./Sky.types";

const CSS = `
@keyframes sylo-sky-a { 0% { transform: translate(-3%, -2%) } 50% { transform: translate(4%, 3%) } 100% { transform: translate(-2%, 4%) } }
@keyframes sylo-sky-b { 0% { transform: translate(3%, 1%) } 50% { transform: translate(-4%, 4%) } 100% { transform: translate(2%, -3%) } }
@keyframes sylo-sky-c { 0% { transform: translate(-2%, 3%) } 50% { transform: translate(5%, -2%) } 100% { transform: translate(-4%, -3%) } }
.sylo-sky-blob { position: absolute; border-radius: 50%; will-change: transform; animation-timing-function: ${cssCurve.inOut}; animation-iteration-count: infinite; animation-direction: alternate; }
.sylo-sky-paused .sylo-sky-blob { animation-play-state: paused; will-change: auto; }
:root[data-reduce-motion] .sylo-sky-blob { animation: none !important; will-change: auto; }
`;

const NOISE = `url("data:image/svg+xml;utf8,${encodeURIComponent(
  "<svg xmlns='http://www.w3.org/2000/svg' width='160' height='160'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' stitchTiles='stitch' seed='7'/></filter><rect width='100%' height='100%' filter='url(%23n)'/></svg>",
)}")`;

export function Sky({ intensity = "hero", moving = true, active = true, fade = 1, gain = 1, reveal = 1, origin = { x: 0.5, y: 0.32 }, speed = 1 }: SkyProps) {
  const theme = useTheme();
  const run = useAmbientMotion(moving);
  useEffect(() => injectCSS("sky", CSS), []);
  const a = theme.light.washes[intensity];
  const [sky, lilac, coral] = syloLight.washColors;
  const revealSV = typeof reveal === "object" ? reveal : null;
  const gainSV = typeof gain === "object" ? gain : null;
  const staticOpacity = (typeof reveal === "number" ? reveal : 1) * (typeof gain === "number" ? gain : 1);
  const animated = useAnimatedStyle(() => ({
    opacity: (revealSV ? revealSV.get() : 1) * (gainSV ? gainSV.get() : 1) * staticOpacity,
  }));
  if (!active) return null;

  const blob = (color: string, alpha: number, left: string, top: string, w: string, anim: string, secs: number) => (
    <div
      className="sylo-sky-blob"
      style={{
        left,
        top,
        width: w,
        aspectRatio: "1",
        background: `radial-gradient(closest-side, ${withAlpha(color, alpha)}, ${withAlpha(color, alpha * 0.45)} 45%, ${withAlpha(color, 0)})`,
        animationName: anim,
        animationDuration: `${secs / speed}s`,
      }}
    />
  );

  const mask = fade < 1 ? `linear-gradient(to bottom, #000 ${fade * 55}%, transparent ${fade * 100}%)` : undefined;
  return (
    <Animated.View style={[StyleSheet.absoluteFill, animated]} pointerEvents="none">
      <div
        className={run ? undefined : "sylo-sky-paused"}
        style={{
          position: "absolute",
          inset: 0,
          overflow: "hidden",
          WebkitMaskImage: mask,
          maskImage: mask,
          transformOrigin: `${origin.x * 100}% ${origin.y * 100}%`,
        }}
      >
        {blob(coral, a[2], "14%", "38%", "84%", "sylo-sky-c", 37)}
        {blob(lilac, a[1], "40%", "-12%", "90%", "sylo-sky-b", 31)}
        {blob(sky, a[0], "-28%", "-30%", "96%", "sylo-sky-a", 23)}
        <div style={{ position: "absolute", inset: 0, backgroundImage: NOISE, opacity: theme.isDark ? 0.05 : 0.04, mixBlendMode: "overlay" }} />
      </div>
    </Animated.View>
  );
}
