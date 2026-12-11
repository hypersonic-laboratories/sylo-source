/**
 * PodRing (native): the 3 pt Sylo Light ring around the pod window, drawn in Skia as a stroked
 * circle with a SweepGradient over the closed-loop ring stops (oklab-precomputed, no seam).
 * Motion (rotation / pulse) is applied by the parent on a wrapping view, so this stays static.
 */
import { Canvas, Circle, SweepGradient, vec } from "@shopify/react-native-skia";

import type { PodRingProps } from "./PodRing.types";

export function PodRing({ size, stroke, colors, positions, solid }: PodRingProps) {
  const r = size / 2 - stroke / 2;
  return (
    <Canvas style={{ width: size, height: size, transform: [{ rotate: "-90deg" }] }} pointerEvents="none">
      <Circle cx={size / 2} cy={size / 2} r={r} style="stroke" strokeWidth={stroke} color={solid ?? "#000"}>
        {solid ? null : <SweepGradient c={vec(size / 2, size / 2)} colors={[...colors]} positions={[...positions]} />}
      </Circle>
    </Canvas>
  );
}
