/**
 * PodRing (web twin): CSS conic-gradient masked to a ring. Same props as the Skia version.
 */
import type { PodRingProps } from "./PodRing.types";

export function PodRing({ size, stroke, colors, positions, solid }: PodRingProps) {
  const stops = colors.map((c, i) => `${c} ${(positions[i] * 360).toFixed(1)}deg`).join(", ");
  const inner = size / 2 - stroke;
  const mask = `radial-gradient(farthest-side, transparent ${inner - 0.5}px, #000 ${inner}px)`;
  return (
    <div
      aria-hidden
      style={{
        width: size,
        height: size,
        borderRadius: "50%",
        background: solid ?? `conic-gradient(from 0deg, ${stops})`,
        WebkitMask: mask,
        mask,
        pointerEvents: "none",
      }}
    />
  );
}
