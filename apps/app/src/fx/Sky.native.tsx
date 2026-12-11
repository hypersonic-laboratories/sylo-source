/**
 * Sky (native): the aurora wash. Three soft blobs (sky, lilac, coral) drifting slowly, with grain
 * built into the shader (no global grain overlay).
 *
 *   <Sky intensity="hero" />                      // full-bleed, behind content
 *   <Sky intensity="section" fade={0.4} />        // Today hero: top 40%
 *   <Sky reveal={bloom} origin={{x:.5,y:.3}} />  // Arrival: blooms from the logo
 *
 * Budget: one full-screen shader at ½ resolution and ~30 fps. RN Skia's Canvas has no
 * resolution/fps setting, so it's built by hand: a half-size Canvas scaled ×2, and a shader clock
 * advanced on the UI thread only every ~33 ms. The clock holds its phase when paused (ambient gate).
 */
import { Canvas, Fill, Shader, Skia } from "@shopify/react-native-skia";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useDerivedValue, useFrameCallback, useSharedValue } from "react-native-reanimated";

import { hexToRgb } from "../design/color";
import { useTheme } from "../design/theme";
import { syloLight } from "../design/tokens";
import { useAmbientMotion } from "../design/useReducedMotion";
import type { SkyProps } from "./Sky.types";

const SKSL = `
uniform float2 res;
uniform float t;
uniform float3 c0;
uniform float3 c1;
uniform float3 c2;
uniform float3 alpha;
uniform float fade;
uniform float reveal;
uniform float2 origin;
uniform float grain;
uniform float gain;

float blob(float2 q, float2 p, float r) {
  float d = length(q - p) / r;
  return exp(-d * d * 1.7);
}

half4 main(float2 xy) {
  float2 uv = xy / res;
  float aspect = res.x / res.y;
  float2 q = float2(uv.x * aspect, uv.y);

  // Irregular drift: two incommensurate periods per axis (23-41 s), never a steady 0.2 Hz bob.
  float2 p0 = float2((0.20 + 0.06 * sin(t * 0.27) + 0.02 * sin(t * 0.61)) * aspect, 0.16 + 0.05 * cos(t * 0.21));
  float2 p1 = float2((0.80 + 0.05 * cos(t * 0.19) + 0.02 * sin(t * 0.53)) * aspect, 0.30 + 0.06 * sin(t * 0.23));
  float2 p2 = float2((0.46 + 0.07 * sin(t * 0.17 + 1.3)) * aspect, 0.66 + 0.05 * cos(t * 0.29 + 0.7));

  float s = max(aspect, 0.62);
  float w0 = blob(q, p0, 0.62 * s) * alpha.x;
  float w1 = blob(q, p1, 0.58 * s) * alpha.y;
  float w2 = blob(q, p2, 0.56 * s) * alpha.z;

  // premultiplied "over", back to front: coral, lilac, sky
  float3 col = c2 * w2;
  float a = w2;
  col = c1 * w1 + col * (1.0 - w1);
  a = w1 + a * (1.0 - w1);
  col = c0 * w0 + col * (1.0 - w0);
  a = w0 + a * (1.0 - w0);

  // vertical reach
  float m = 1.0 - smoothstep(fade * 0.55, fade, uv.y);
  // radial bloom from origin
  float2 o = float2(origin.x * aspect, origin.y);
  float maxD = length(float2(max(origin.x, 1.0 - origin.x) * aspect, max(origin.y, 1.0 - origin.y)));
  float rr = reveal * maxD * 1.15;
  m *= 1.0 - smoothstep(rr - 0.28, rr, length(q - o));

  // static grain (fixed seed) breaks banding on dark gradients
  float n = fract(sin(dot(floor(xy), float2(12.9898, 78.233))) * 43758.5453);
  float g = 1.0 + (n - 0.5) * grain;

  float k = m * gain * g;
  return half4(col * k, a * k);
}
`;

const effect = Skia.RuntimeEffect.Make(SKSL);
const rgb = (hex: string) => hexToRgb(hex).map((v) => v / 255) as [number, number, number];
const [C0, C1, C2] = syloLight.washColors.map(rgb);

export function Sky({ intensity = "hero", moving = true, active = true, fade = 1, gain = 1, reveal = 1, origin = { x: 0.5, y: 0.32 }, speed = 1 }: SkyProps) {
  const theme = useTheme();
  const [size, setSize] = useState({ w: 0, h: 0 });
  const run = useAmbientMotion(moving) && active;

  // One throttled clock: advances ~30 fps by timestamp, holds phase while paused.
  const clock = useSharedValue(0);
  const last = useSharedValue(-1);
  const acc = useSharedValue(0);
  const frame = useFrameCallback((info) => {
    "worklet";
    const now = info.timestamp;
    if (last.get() < 0) last.set(now);
    const dt = Math.min(now - last.get(), 100);
    if (dt < 33) return; // why: 30 fps is plenty for a wash drifting a few pt per second
    last.set(now);
    acc.set(acc.get() + (dt / 1000) * speed);
    clock.set(acc.get());
  }, false);
  // why: useFrameCallback's autostart flag is read once at mount; the gate must toggle it live
  const live = run;
  useEffect(() => {
    frame.setActive(live);
  }, [frame, live]);

  const alphas = theme.light.washes[intensity];
  // why: grain at 4% light / 5% dark; dark gradients band more, so they get a touch more
  const grain = theme.isDark ? 0.1 : 0.08;

  const revealSV = typeof reveal === "object" ? reveal : null;
  const revealN = typeof reveal === "number" ? reveal : 1;
  const gainSV = typeof gain === "object" ? gain : null;
  const gainN = typeof gain === "number" ? gain : 1;

  const uniforms = useDerivedValue(() => ({
    res: [size.w / 2, size.h / 2],
    t: clock.get(),
    c0: C0,
    c1: C1,
    c2: C2,
    alpha: [alphas[0], alphas[1], alphas[2]],
    fade,
    reveal: revealSV ? revealSV.get() : revealN,
    origin: [origin.x, origin.y],
    grain,
    gain: gainSV ? gainSV.get() : gainN,
  }));

  if (!active || !effect) return null;
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none" onLayout={(e) => setSize({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}>
      {size.w > 0 ? (
        <Canvas
          style={{
            position: "absolute",
            left: 0,
            top: 0,
            width: size.w / 2,
            height: size.h / 2,
            transformOrigin: "left top",
            transform: [{ scale: 2 }],
          }}
        >
          <Fill>
            <Shader source={effect} uniforms={uniforms} />
          </Fill>
        </Canvas>
      ) : null}
    </View>
  );
}
