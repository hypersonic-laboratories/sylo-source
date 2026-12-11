/**
 * DotField (phone): a field of dots in the accent that a soft band of light sweeps across, corner to corner: the sign that something is being made in the place it
 * will fill (a picture your Sylo is making: features/chat/cards/artifacts/PictureCard.tsx). It says nothing words beside it don't, so it's hidden from VoiceOver.
 *
 *   <DotField color={colors.accent.solid} progress={0.4} />   // fills its parent
 *
 * Drawn by ONE Skia shader over the whole field: the grid, each dot's strength and size are worked out per pixel on the GPU, and the only thing that changes per tick
 * is the clock (a picture of dots recorded per tick, as fx/PodPulse.native.tsx does for its 25, would be hundreds of circles here). The clock advances ~30 times a
 * second on the UI thread, only through the living-motion gate and `moving`; paused, it holds its phase, so Reduced shows a still field with the band where it stopped.
 *
 * Composition: View(fill, hidden from a11y) > Canvas > Fill > Shader
 */
import { Canvas, Fill, Shader, Skia } from "@shopify/react-native-skia";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useDerivedValue, useFrameCallback, useSharedValue } from "react-native-reanimated";

import { hexToRgb } from "../design/color";
import { useLivingMotion } from "../design/useReducedMotion";
import { CREST, DOT_PITCH, DOT_RADIUS, type DotFieldProps, REST_FROM, REST_TO, SWEEP_S, TICK_S } from "./DotField.types";

const SKSL = `
uniform float2 res;
uniform float t;
uniform float3 ink;
uniform float pitch;
uniform float radius;
uniform float rest;
uniform float crest;
uniform float sweep;

float hash(float2 p) {
  return fract(sin(dot(p, float2(41.3, 289.1))) * 43758.5453);
}

half4 main(float2 xy) {
  float2 cell = floor(xy / pitch);
  float2 centre = (cell + 0.5) * pitch;
  // the band: a soft crest that travels the diagonal once a sweep, starting before the first corner and ending past the last
  float s = (centre.x + centre.y) / (res.x + res.y);
  float phase = fract(t / sweep);
  float d = (s - (phase * 1.6 - 0.3)) / 0.16;
  float band = exp(-d * d);
  // each dot breathes a little on its own, so the field reads as dots and not as a gradient
  float own = 0.5 + 0.5 * sin(t * 1.7 + hash(cell) * 6.2832);
  float a = rest + (crest - rest) * band + 0.08 * own * (1.0 - band);
  float r = radius * (0.85 + 0.5 * band);
  float cover = clamp(r + 0.5 - length(xy - centre), 0.0, 1.0);
  float k = clamp(a, 0.0, 1.0) * cover;
  return half4(ink * k, k);
}
`;

const effect = Skia.RuntimeEffect.Make(SKSL);

export function DotField({ color, moving = true, progress = 0 }: DotFieldProps) {
  const [size, setSize] = useState({ w: 0, h: 0 });
  const live = useLivingMotion(moving);
  // a field at rest shows the band a third of the way across, never an empty sweep
  const clock = useSharedValue(SWEEP_S * 0.45);
  const acc = useSharedValue(0);
  const frame = useFrameCallback((info) => {
    "worklet";
    const dt = Math.min(0.1, (info.timeSincePreviousFrame ?? 16) / 1000);
    acc.set(acc.get() + dt);
    if (acc.get() < TICK_S) return;
    clock.set(clock.get() + acc.get());
    acc.set(0);
  }, false);
  // why an effect: useFrameCallback reads its autostart once; the gate must toggle it live
  useEffect(() => {
    frame.setActive(live);
  }, [frame, live]);

  const [r, g, b] = hexToRgb(color).map((v) => v / 255) as [number, number, number];
  const rest = REST_FROM + (REST_TO - REST_FROM) * Math.min(1, Math.max(0, progress));
  const uniforms = useDerivedValue(() => ({
    res: [Math.max(1, size.w), Math.max(1, size.h)],
    t: clock.get(),
    ink: [r, g, b],
    pitch: DOT_PITCH,
    radius: DOT_RADIUS,
    rest,
    crest: CREST,
    sweep: SWEEP_S,
  }));

  return (
    <View
      style={StyleSheet.absoluteFill}
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
      onLayout={(e) => setSize({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}
    >
      {size.w > 0 && effect ? (
        <Canvas style={StyleSheet.absoluteFill}>
          <Fill>
            <Shader source={effect} uniforms={uniforms} />
          </Fill>
        </Canvas>
      ) : null}
    </View>
  );
}
