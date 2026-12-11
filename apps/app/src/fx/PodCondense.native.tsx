/**
 * PodCondense (native): the pod window condensing out of Sylo Light (Arrival's beat at ~1000 ms).
 *
 * Skia can only blur what it draws, and the hedgehog is a video view, so the condense runs on a
 * still poster drawn here, together with a faithful copy of the pod window around it (violet glow,
 * Sylo Light ring, warm interior, vignette, recessed inner shadow; the same geometry and tokens as
 * SyloPresence). When the poster is sharp the caller hides this pod (`pod` -> 0) on the same frame
 * the real SyloPresence + live clip appear beneath it: the swap happens at rest, so it can't be seen.
 *
 * The light core (a soft Sylo Light bloom) is drawn here too, behind the pod, so the whole moment is
 * one canvas: one offscreen surface instead of three.
 *
 * Drawn as one Picture recorded per frame from the shared values (one reading of each number, no
 * per-node animated props), which keeps every layer in lockstep.
 *
 * Composition: Canvas > Picture: core (radial) · layer(blur, alpha, scale) > glow · ring · window
 */
import { BlendMode, Canvas, ClipOp, createPicture, PaintStyle, Picture, Skia, TileMode, useImage } from "@shopify/react-native-skia";
import { useEffect, useMemo, useState } from "react";
import { Easing, useDerivedValue } from "react-native-reanimated";

import { withAlpha } from "../design/color";
import { curves } from "../design/motion";
import { useTheme } from "../design/theme";
import { syloLight, syloLightKeys } from "../design/tokens";
import type { PodCondenseProps } from "./PodCondense.types";

// Sylo Light (presence colours): sky, lilac and the deep gradient's violet.
const [SKY, LILAC] = syloLight.washColors;
const VIOLET = syloLightKeys.deepCta.display[1];

// why: Arrival's "blur 24 -> 0, scale .96 -> 1"
const BLUR_FROM = 24;
const SCALE_FROM = 0.96;
const outFn = Easing.bezierFn(...curves.out);

export function PodCondense({ size, stroke, win, character, canvas, poster, condense, pod, core, coreRadius, interior: room }: PodCondenseProps) {
  const theme = useTheme();
  const image = useImage(poster);
  const c = canvas / 2;
  const interior = room ?? theme.colors.pod.interior;
  const dark = theme.isDark;

  // Static pieces, built once per theme on the JS thread (Skia objects are shareable with worklets).
  const kit = useMemo(() => {
    const color = (s: string) => Skia.Color(s);
    // SyloPresence's halo: `0 0 (size·.22)px (size·.015)px glow.picked`, outside the box only
    const glow = Skia.Paint();
    glow.setColor(color(theme.light.glow.picked));
    glow.setImageFilter(Skia.ImageFilter.MakeBlur((size * 0.22) / 2, (size * 0.22) / 2, TileMode.Decal, null));
    const outside = Skia.Path.Make();
    outside.addCircle(c, c, size / 2);
    // ring: the closed-loop Sylo Light sweep, starting at 12 o'clock (PodRing rotates -90°)
    const ring = Skia.Paint();
    ring.setAntiAlias(true);
    ring.setStyle(PaintStyle.Stroke);
    ring.setStrokeWidth(stroke);
    ring.setShader(Skia.Shader.MakeSweepGradient(c, c, theme.light.ring.colors.map(color), [...theme.light.ring.locations], TileMode.Clamp));
    const room = Skia.Paint();
    room.setAntiAlias(true);
    room.setColor(color(interior));
    const windowClip = Skia.Path.Make();
    windowClip.addCircle(c, c, win / 2);
    const charRect = Skia.XYWHRect(c - character / 2, c - character / 2, character, character);
    // why: fades the clip's square backdrop into the interior (SyloPresence's vignette)
    const vignette = Skia.Paint();
    vignette.setShader(
      Skia.Shader.MakeRadialGradient(
        { x: c, y: c },
        character / 2,
        [withAlpha(interior, 0), withAlpha(interior, 0), interior].map(color),
        [0, 0.72, 1],
        TileMode.Clamp,
      ),
    );
    // the recessed inner shadow: `inset 0 (win·.03)px (win·.1)px rgba(40,24,10,a)`
    const shade = Skia.Paint();
    shade.setStyle(PaintStyle.Stroke);
    shade.setStrokeWidth(40);
    shade.setColor(color(`rgba(40,24,10,${dark ? 0.28 : 0.16})`));
    shade.setImageFilter(Skia.ImageFilter.MakeBlur((win * 0.1) / 2, (win * 0.1) / 2, TileMode.Decal, null));
    // The core: white-hot centre, lilac, sky, violet edge (Sylo Light marks presence: this is it).
    // why: a long, mostly-cool falloff reads as light in a room; a saturated centre reads as a flare
    const coreColors = (
      dark
        ? ["rgba(255,255,255,0.85)", withAlpha(LILAC, 0.5), withAlpha(SKY, 0.26), withAlpha(VIOLET, 0.09), withAlpha(VIOLET, 0)]
        : ["rgba(255,255,255,1)", withAlpha(LILAC, 0.7), withAlpha(SKY, 0.42), withAlpha(VIOLET, 0.14), withAlpha(VIOLET, 0)]
    ).map(color);
    const veil = Skia.Paint();
    veil.setColor(color(theme.colors.pod.clipVeil));
    return { glow, outside, ring, room, windowClip, charRect, vignette, shade, coreColors, veil };
  }, [theme, size, stroke, win, character, c, interior, dark]);

  // Warm-up: for the first two frames, draw the blur paths at near-zero alpha so the GPU programs
  // are compiled while the mark is still at rest, not on the first frame of the condense.
  const [warm, setWarm] = useState(true);
  useEffect(() => {
    if (!image) return; // the poster’s upload is part of the warm-up
    let r2 = 0;
    const r1 = requestAnimationFrame(() => {
      r2 = requestAnimationFrame(() => setWarm(false));
    });
    return () => {
      cancelAnimationFrame(r1);
      cancelAnimationFrame(r2);
    };
  }, [image]);

  const picture = useDerivedValue(() =>
    createPicture((cv) => {
      // ── light core
      const k = core.get();
      if (k > 0.001) {
        const r = coreRadius.get();
        const p = Skia.Paint();
        p.setShader(Skia.Shader.MakeRadialGradient({ x: c, y: c }, r, kit.coreColors, [0, 0.12, 0.4, 0.7, 1], TileMode.Clamp));
        p.setAlphaf(k);
        if (dark) p.setBlendMode(BlendMode.Screen);
        cv.drawCircle(c, c, r, p);
      }
      // ── the pod
      // `condense` is linear time; each reading takes its own curve (one number, many readings)
      const q = condense.get();
      const e = outFn(q);
      const alpha = Math.min(1, e * 1.4) * pod.get();
      if (alpha <= 0.001) {
        if (warm) {
          // the same draws the condense makes (layer blur, glow, ring, poster upload, inner shade),
          // at an alpha that rounds to nothing on screen
          for (const sigma of [BLUR_FROM, BLUR_FROM / 3]) {
            const w = Skia.Paint();
            w.setAlphaf(0.003);
            w.setImageFilter(Skia.ImageFilter.MakeBlur(sigma, sigma, TileMode.Decal, null));
            cv.saveLayer(w);
            cv.drawCircle(c, c, size / 2 + size * 0.015, kit.glow);
            cv.drawCircle(c, c, size / 2 - stroke / 2, kit.ring);
            cv.drawCircle(c, c, win / 2, kit.room);
            if (image) cv.drawImageRect(image, Skia.XYWHRect(0, 0, image.width(), image.height()), kit.charRect, Skia.Paint());
            cv.drawRect(kit.charRect, kit.veil);
            cv.drawRect(kit.charRect, kit.vignette);
            cv.drawCircle(c, c + win * 0.03, win / 2 + 20, kit.shade);
            cv.restore();
          }
        }
        return;
      }
      const layer = Skia.Paint();
      layer.setAlphaf(alpha);
      // why: blur falls as (1−t)^1.6, so most of the focus lands in the last third, like a lens
      // finding it (σ is perceived roughly logarithmically: a linear-in-σ ramp looks sharp too late,
      // an eased one looks sharp almost at once)
      const blur = Math.pow(1 - q, 1.6) * BLUR_FROM;
      if (blur > 0.05) layer.setImageFilter(Skia.ImageFilter.MakeBlur(blur, blur, TileMode.Decal, null));
      cv.saveLayer(layer);
      const s = SCALE_FROM + (1 - SCALE_FROM) * e;
      cv.translate(c, c);
      cv.scale(s, s);
      cv.translate(-c, -c);
      // glow, outside the pod only
      cv.save();
      cv.clipPath(kit.outside, ClipOp.Difference, true);
      cv.drawCircle(c, c, size / 2 + size * 0.015, kit.glow);
      cv.restore();
      // ring
      cv.save();
      cv.rotate(-90, c, c); // as PodRing: the sweep starts at 12 o’clock
      cv.drawCircle(c, c, size / 2 - stroke / 2, kit.ring);
      cv.restore();
      // window
      cv.drawCircle(c, c, win / 2, kit.room);
      cv.save();
      cv.clipPath(kit.windowClip, ClipOp.Intersect, true);
      if (image) {
        cv.drawImageRect(image, Skia.XYWHRect(0, 0, image.width(), image.height()), kit.charRect, Skia.Paint());
        cv.drawRect(kit.charRect, kit.veil);
        cv.drawRect(kit.charRect, kit.vignette);
      }
      cv.drawCircle(c, c + win * 0.03, win / 2 + 20, kit.shade);
      cv.restore();
      cv.restore();
    }),
  );

  return (
    <Canvas style={{ width: canvas, height: canvas }} pointerEvents="none">
      <Picture picture={picture} />
    </Canvas>
  );
}
