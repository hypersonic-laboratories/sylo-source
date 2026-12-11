/**
 * Confetti (iOS and Android): paper bits that burst from a point and fall with gravity, drawn by Skia on the UI thread.
 *
 *   <Confetti play={peak} origin={{ x, y }} colors={palette} seed={confettiSeed(id)} style={StyleSheet.absoluteFill} />
 *
 * - One clock (a shared value, 0 → life in seconds, linear) and one Skia picture recorded from it each frame: no React render per frame,
 *   one draw call per bit. The physics is ./confetti-physics, shared with the web twin, so both burst alike.
 * - Rects turn and flip (a scale on their height reads as paper turning over); every fifth bit is a round dot.
 * - The caller decides Reduce Motion (the celebration draws none); the layer never takes a touch.
 */
import { Canvas, createPicture, Picture, Skia } from "@shopify/react-native-skia";
import { useEffect, useMemo, useState } from "react";
import { View } from "react-native";
import { cancelAnimation, ReduceMotion, useDerivedValue, useSharedValue, withTiming } from "react-native-reanimated";

import { ease, ms } from "../design/motion";
import type { ConfettiProps } from "./Confetti.types";
import { confettiPieces, pieceAt } from "./confetti-physics";

export function Confetti({ play, origin, colors, seed, count = 28, life = 1200, style }: ConfettiProps) {
  const [box, setBox] = useState({ w: 0, h: 0 });
  const pieces = useMemo(() => confettiPieces(seed, count, colors), [seed, count, colors]);
  const lifeS = life / 1000;
  const t = useSharedValue(0);
  useEffect(() => {
    if (!play) {
      cancelAnimation(t);
      t.set(0);
      return;
    }
    t.set(0);
    t.set(withTiming(lifeS, { duration: ms(life), easing: ease.linear, reduceMotion: ReduceMotion.Never }));
  }, [play, life, lifeS, t]);

  const ox = origin.x;
  const oy = origin.y;
  const picture = useDerivedValue(() => {
    const now = t.get();
    return createPicture(
      (canvas) => {
        if (now <= 0 || now >= lifeS) return;
        const paint = Skia.Paint();
        paint.setAntiAlias(true);
        for (const p of pieces) {
          const s = pieceAt(p, now, lifeS);
          if (s.alpha <= 0) continue;
          paint.setColor(Skia.Color(p.color));
          paint.setAlphaf(s.alpha);
          canvas.save();
          canvas.translate(ox + s.x, oy + s.y);
          canvas.rotate(s.rot, 0, 0);
          // paper turning over: its height through a cosine (never quite flat, so it never vanishes)
          canvas.scale(1, 0.15 + 0.85 * Math.abs(s.flip));
          if (p.round) canvas.drawCircle(0, 0, p.w / 2, paint);
          else canvas.drawRect(Skia.XYWHRect(-p.w / 2, -p.h / 2, p.w, p.h), paint);
          canvas.restore();
        }
      },
      { x: 0, y: 0, width: box.w, height: box.h },
    );
  });

  return (
    <View
      style={style}
      pointerEvents="none"
      onLayout={(e) => setBox({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      {play && box.w > 0 ? (
        <Canvas style={{ width: box.w, height: box.h }} pointerEvents="none">
          <Picture picture={picture} />
        </Canvas>
      ) : null}
    </View>
  );
}
