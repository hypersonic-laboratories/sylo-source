/**
 * Confetti (web twin): the same burst as the native one (./confetti-physics, the same seed), baked into CSS keyframes, so the browser's
 * compositor plays it with no script per frame. Each bit is a small absolutely placed element whose path through the air is sampled at
 * thirteen moments (transform and opacity only); between samples the browser interpolates, which at 100 ms apart keeps the fall's curve.
 * Same props as the native twin; the layer never takes a pointer.
 */
import { useEffect, useMemo, useState } from "react";
import { View } from "react-native";

import { MOTION_SCALE } from "../design/motion";
import type { ConfettiProps } from "./Confetti.types";
import { confettiPieces, pieceFrames } from "./confetti-physics";

const f = (n: number) => Number(n.toFixed(1));

export function Confetti({ play, origin, colors, seed, count = 28, life = 1200, style }: ConfettiProps) {
  const pieces = useMemo(() => confettiPieces(seed, count, colors), [seed, count, colors]);
  // a new run each time it turns on: the keyframe names change, so the browser replays from the start
  const [run, setRun] = useState(0);
  useEffect(() => {
    if (play) setRun((n) => n + 1);
  }, [play]);
  const name = `sylo-confetti-${seed.toString(36)}-${run}`;
  const css = useMemo(
    () =>
      pieces
        .map((p, i) => {
          const frames = pieceFrames(p, life / 1000)
            .map(
              (s) =>
                `${f(s.offset * 100)}% { transform: translate(${f(s.x)}px, ${f(s.y)}px) rotate(${f(s.rot)}deg) scaleY(${f(0.15 + 0.85 * Math.abs(s.flip))}); opacity: ${f(s.alpha)}; }`,
            )
            .join(" ");
          return `@keyframes ${name}-${i} { ${frames} }`;
        })
        .join("\n"),
    [pieces, life, name],
  );
  return (
    <View style={style} pointerEvents="none" aria-hidden>
      {play ? (
        <>
          <style>{css}</style>
          <div style={{ position: "absolute", left: origin.x, top: origin.y, width: 0, height: 0 }}>
            {pieces.map((p, i) => (
              <div
                key={`${name}-${i}`}
                style={{
                  position: "absolute",
                  left: -p.w / 2,
                  top: -p.h / 2,
                  width: p.w,
                  height: p.h,
                  borderRadius: p.round ? p.w / 2 : 1,
                  background: p.color,
                  opacity: 0,
                  willChange: "transform, opacity",
                  animation: `${name}-${i} ${life * MOTION_SCALE}ms linear forwards`,
                }}
              />
            ))}
          </div>
        </>
      ) : null}
    </View>
  );
}
