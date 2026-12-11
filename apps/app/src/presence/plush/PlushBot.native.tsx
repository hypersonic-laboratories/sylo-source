/**
 * PlushBot (iOS, Android): a plush shape with a living face (Skia). The web twin is PlushBot.web.tsx.
 *
 *   <PlushBot shape="star" state="working" size={160} />
 *   <PlushBot shape="shield" state="sleeping" size={96} fur={0.6} />
 *
 * - The body is lit and furred on the GPU (shader.native.ts) from a form baked once per shape (field.native.ts); the
 *   rig (sim.ts) runs on the UI thread, and every frame is one recorded picture: the shadow, the body,
 *   then the face drawn on the surface where it sits, so a turn carries the eyes round with it.
 * - A tap makes it jump and turn right round (in any state).
 * - Gated like every ambient loop (in front, foreground, Reduce Motion off); otherwise the state's
 *   still pose. Hidden from screen readers unless given a label.
 */
import { BlurStyle, Canvas, FilterMode, MipmapMode, PaintStyle, Picture, Skia, type SkPicture, StrokeCap, TileMode } from "@shopify/react-native-skia";
import { useEffect, useId, useMemo } from "react";
import { PixelRatio, Pressable } from "react-native";
import { useDerivedValue, useFrameCallback, useSharedValue } from "react-native-reanimated";

import { useLivingMotion } from "../../design/useReducedMotion";
import { formFor } from "./field.native";
import type { PlushBotProps } from "./PlushBot.types";
import { plushEffect, uniforms } from "./shader.native";
import { SHAPES } from "./shapes";
import { makeSim, type Pose, poseOf, restPose, step } from "./sim";

/** What the canvas shows, in design units: room round the body for the hop, the fringe and the shadow. */
const VIEW = { x: -25, y: -40, w: 150 };
const INK = "#1F1A35";
/** Where squash and roll pivot: the body's base. */
const BASE = { x: 50, y: 90 };
/** The eyes: their spacing, half-width and half-height at face scale 1 (units). */
const EYE = { sep: 23, rx: 4.3, ry: 5.9 };

const hashSeed = (s: string) => {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return (h >>> 0) % 2147483646 || 1;
};

const hex = (c: string): [number, number, number] => {
  const n = parseInt(c.replace("#", "").slice(0, 6), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};

export function PlushBot({
  shape,
  state = "idle",
  size = 120,
  color,
  fur = 1,
  depth = 0.7,
  pokeable = true,
  shadow: hasShadow = true,
  paused = false,
  pose: held,
  seed,
  accessibilityLabel,
}: PlushBotProps) {
  const spec = SHAPES[shape];
  const running = useLivingMotion(!paused && !held);

  // the form, its two textures as shaders, and where on it the face sits (JS thread, once per shape)
  const look = useMemo(() => {
    const form = formFor(shape);
    const sampler = (img: typeof form.normals) => img.makeShaderOptions(TileMode.Clamp, TileMode.Clamp, FilterMode.Linear, MipmapMode.None);
    const { x, y, scale } = spec.face;
    const sep = EYE.sep * scale;
    return {
      box: form.box,
      sdPad: form.sdPad,
      normals: sampler(form.normals),
      distance: sampler(form.distance),
      zmax: form.zFull * depth,
      hEyeL: form.heightAt(x - sep / 2, y),
      hEyeR: form.heightAt(x + sep / 2, y),
      hMouth: form.heightAt(x, y + 9 * scale),
      face: spec.face,
    };
  }, [shape, spec.face, depth]);
  const base = useMemo(() => hex(color ?? spec.color), [color, spec.color]);
  const px = (size / VIEW.w) * PixelRatio.get();

  // its own timing unless told (a roster never blinks in unison): seeded from the instance's id
  const id = useId();
  const sim = useSharedValue(makeSim(seed ?? hashSeed(id)));
  const stateSV = useSharedValue(state);
  const pokes = useSharedValue(0);
  const pose = useSharedValue<Pose>(restPose(state));
  const heldKey = held ? JSON.stringify(held) : "";
  useEffect(() => {
    stateSV.set(state);
    if (!running) pose.set({ ...restPose(state), ...(heldKey ? (JSON.parse(heldKey) as Partial<Pose>) : null) });
  }, [state, running, stateSV, pose, heldKey]);

  const frame = useFrameCallback((info) => {
    "worklet";
    const dt = Math.min(0.05, (info.timeSincePreviousFrame ?? 16) / 1000);
    const s = sim.get();
    step(s, dt, stateSV.get(), pokes.get());
    sim.set(s);
    pose.set(poseOf(s, stateSV.get()));
  }, false);
  useEffect(() => {
    frame.setActive(running);
  }, [running, frame]);

  const picture = useDerivedValue<SkPicture>(() => {
    "worklet";
    const p = pose.get();
    const k = size / VIEW.w;
    const rec = Skia.PictureRecorder();
    const c = rec.beginRecording(Skia.XYWHRect(0, 0, size, size));
    c.scale(k, k);
    c.translate(-VIEW.x, -VIEW.y);

    // the shadow on the ground: smaller and fainter the higher it hops
    if (hasShadow) {
      const lift = Math.max(0, Math.min(1, -p.y / 26));
      const shadow = Skia.Paint();
      shadow.setColor(Skia.Color(`rgba(28,20,52,${(0.2 * (1 - lift * 0.55)).toFixed(3)})`));
      shadow.setMaskFilter(Skia.MaskFilter.MakeBlur(BlurStyle.Normal, 3.2, true));
      const sw = 64 * (1 - lift * 0.3) * p.sx;
      c.drawOval(Skia.XYWHRect(BASE.x - sw / 2, BASE.y - 1.5, sw, 7), shadow);
    }

    // the body, turned (and spun), squashed and rolled about its base
    const yaw = p.yaw + p.spin;
    const facing = Math.cos(yaw);
    c.save();
    c.translate(BASE.x, BASE.y + p.y);
    c.rotate((p.roll * 180) / Math.PI, 0, 0);
    c.scale(p.sx * (1 - 0.12 * Math.abs(Math.sin(p.spin))), p.sy);
    c.translate(-BASE.x, -BASE.y);
    if (plushEffect) {
      const body = Skia.Paint();
      body.setShader(
        plushEffect.makeShaderWithChildren(
          uniforms(yaw, p.pitch, {
            box: look.box,
            sdPad: look.sdPad,
            res: 128,
            zmax: look.zmax,
            base,
            fur: 2.8 * fur,
            pile: Math.min(1, fur),
            px,
            glow: 0.55,
            dim: p.sleep,
            fscale: 1,
          }),
          [look.normals, look.distance],
        ),
      );
      c.drawRect(Skia.XYWHRect(look.box.x, look.box.y, look.box.w, look.box.w), body);
    }

    // the face, where it sits on the turned surface; gone round the back during a flip
    const show = Math.max(0, Math.min(1, (facing - 0.05) / 0.35));
    if (show > 0.01) {
      const f = look.face;
      const vx = Math.sin(yaw) * look.zmax;
      const vy = Math.sin(p.pitch) * look.zmax;
      const fore = Math.max(0.25, facing);
      const ink = Skia.Paint();
      ink.setAntiAlias(true);
      ink.setColor(Skia.Color(INK));
      ink.setAlphaf(show);
      const sep = EYE.sep * f.scale * fore;
      const rx = EYE.rx * f.scale * fore * (1 + 0.1 * p.wide);
      const ryFull = EYE.ry * f.scale * (1 + 0.14 * p.wide);
      const lids = Math.max(p.happy, p.sleep);
      const gx = p.gx * 1.4 * f.scale;
      const gy = p.gy * 1.6 * f.scale;
      const eyes: [number, number][] = [
        [f.x - sep / 2 + vx * look.hEyeL + gx, f.y + vy * look.hEyeL + gy],
        [f.x + sep / 2 + vx * look.hEyeR + gx, f.y + vy * look.hEyeR + gy],
      ];

      // the eyes: plain dark ovals, closing to a line (a blink), or lids (^ ^ happy, ‿ ‿ asleep)
      const ry = ryFull * p.open * (1 - lids);
      for (const [ex, ey] of eyes) {
        if (ry > 0.35) {
          c.drawOval(Skia.XYWHRect(ex - rx, ey - ry, rx * 2, ry * 2), ink);
        } else {
          // a closed eye at the bottom of a blink: a short line
          const line = Skia.Paint();
          line.setAntiAlias(true);
          line.setStyle(PaintStyle.Stroke);
          line.setStrokeWidth(1.6 * f.scale);
          line.setStrokeCap(StrokeCap.Round);
          line.setColor(Skia.Color(INK));
          line.setAlphaf(show * (1 - lids));
          c.drawLine(ex - rx * 0.9, ey, ex + rx * 0.9, ey, line);
        }
      }
      if (lids > 0.02) {
        const lid = Skia.Paint();
        lid.setAntiAlias(true);
        lid.setStyle(PaintStyle.Stroke);
        lid.setStrokeWidth(2.1 * f.scale);
        lid.setStrokeCap(StrokeCap.Round);
        lid.setColor(Skia.Color(INK));
        lid.setAlphaf(show * lids);
        for (const [ex, ey] of eyes) {
          const path = Skia.Path.Make();
          const w = rx * 1.05;
          // happy curves up (^), asleep curves down (‿): mixed by which one is stronger
          const bend = (p.happy >= p.sleep ? -1 : 1) * 3.6 * f.scale;
          path.moveTo(ex - w, ey + (bend < 0 ? 1.2 : -0.4) * f.scale);
          path.quadTo(ex, ey + bend + (bend < 0 ? 1.2 : -0.4) * f.scale, ex + w, ey + (bend < 0 ? 1.2 : -0.4) * f.scale);
          c.drawPath(path, lid);
        }
      }

      // the mouth: a smile, or open as it talks
      const mx = f.x + vx * look.hMouth + gx * 0.4;
      const my = f.y + 9.5 * f.scale + vy * look.hMouth;
      if (p.talk > 0.05) {
        const mouth = Skia.Paint();
        mouth.setAntiAlias(true);
        mouth.setColor(Skia.Color("#5A2438"));
        mouth.setAlphaf(show);
        const mw = 3.8 * f.scale * fore;
        const mh = (1.2 + 4.4 * p.talk) * f.scale;
        c.drawOval(Skia.XYWHRect(mx - mw, my - mh / 2, mw * 2, mh), mouth);
      } else if (p.smile > 0.05) {
        const smile = Skia.Paint();
        smile.setAntiAlias(true);
        smile.setStyle(PaintStyle.Stroke);
        smile.setStrokeWidth(1.9 * f.scale);
        smile.setStrokeCap(StrokeCap.Round);
        smile.setColor(Skia.Color(INK));
        smile.setAlphaf(show * Math.min(1, p.smile));
        const path = Skia.Path.Make();
        const w = 3.8 * f.scale * fore * (0.8 + 0.25 * p.smile);
        path.moveTo(mx - w, my - 0.6 * f.scale);
        path.quadTo(mx, my + 3.4 * f.scale * p.smile, mx + w, my - 0.6 * f.scale);
        c.drawPath(path, smile);
      }
    }
    c.restore();
    return rec.finishRecordingAsPicture();
  });

  const canvas = (
    <Canvas
      style={{ width: size, height: size }}
      accessible={!!accessibilityLabel}
      accessibilityLabel={accessibilityLabel}
      accessibilityRole={accessibilityLabel ? "image" : undefined}
    >
      <Picture picture={picture} />
    </Canvas>
  );
  if (!pokeable) return canvas;
  return (
    <Pressable onPress={() => pokes.set(pokes.get() + 1)} accessible={false} hitSlop={4}>
      {canvas}
    </Pressable>
  );
}
