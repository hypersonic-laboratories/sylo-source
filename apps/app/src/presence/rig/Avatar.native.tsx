/**
 * Avatar (iOS, Android): the animals as plush toys (Skia). The same rig as the drawn one (pose.ts: every
 * state, the blends between them, the blinks), drawn as plush instead: every furry piece of the animal
 * is its own plush part (parts.ts), lit and furred on the GPU by the bots' shader (presence/plush), so
 * where two colours meet (a cream belly on brown fur, a pink ear in a cream rim) they meet as fur, and a
 * hedgehog's spines are rows of lit tufts paling to their tips. Eyes, nose, mouth, paw pads and props
 * stay vector, drawn over the parts. The web draws AvatarSvg.tsx.
 *
 *   <Avatar species="fox" state="thinking" size={56} />          // the same props as the drawn one
 *
 * - Each part's form is baked once (field.native.ts, shared across species where the outline is the
 *   same), on first draw of a species.
 * - Every frame is one recorded picture through the rig's layers (root turn in perspective, lean and
 *   breath, head tilt, ears, the face's turn, arms), on the UI thread; the bubbles, z's, alert and
 *   sparkles stay the drawn rig's (AvatarSvg's Fx and Sparkles) over it.
 * - Gated like every ambient loop; still: the state's pose.
 */
import {
  BlurStyle,
  Canvas,
  ClipOp,
  FilterMode,
  MipmapMode,
  PaintStyle,
  PathOp,
  Picture,
  type SkCanvas,
  Skia,
  type SkPaint,
  type SkPath,
  type SkPicture,
  StrokeCap,
  TileMode,
} from "@shopify/react-native-skia";
import { useEffect, useId, useMemo } from "react";
import { PixelRatio, StyleSheet, View } from "react-native";
import { useDerivedValue, useFrameCallback, useSharedValue, withTiming } from "react-native-reanimated";

import { useLivingMotion, useReducedMotion } from "../../design/useReducedMotion";
import { useCreatureArt } from "../media/art";
import { FilmedCreature } from "../media/FilmedCreature";
import { hasFilmed } from "../media/media";
import { bakeForm } from "../plush/field.native";
import { type PartLook, plushEffect, uniforms } from "../plush/shader.native";
import { type AvatarProps, BLEND, BUST, Fx, Sparkles } from "./AvatarSvg";
import { type PartGroup, partsFor } from "./parts";
import {
  ARM_L,
  ARM_R,
  BREATH,
  EARS,
  EYES,
  GLOW,
  HEAD_TILT,
  HEAD_TURN,
  HEADSET,
  HOP,
  JOY,
  LAPTOP,
  LEAN,
  LOOK_X,
  LOOK_Y,
  mixPose,
  poseOf,
  SIDE,
  STATE,
  TAIL,
  TALK,
  THINK,
  TURN_3D,
} from "./pose";
import { isLight, shade, speciesArt } from "./species";

export type { AvatarProps } from "./AvatarSvg";

const INK = "#2E2420";
/** The side view's turn (radians): a three-quarter view, the face and the near side toward you. */
const SIDE_TURN = 0.78;
/** The perspective the rig turns in (units): the drawn rig's `perspective: size * 2.2`. */
const PERSPECTIVE = 440;

type Part = PartLook & {
  key: string;
  group: PartGroup;
  anchor: [number, number];
  patch?: number;
  flip?: boolean;
  clip?: boolean;
  normals: ReturnType<typeof sampler>;
  distance: ReturnType<typeof sampler>;
};

const sampler = (img: ReturnType<typeof bakeForm>["normals"]) => img.makeShaderOptions(TileMode.Clamp, TileMode.Clamp, FilterMode.Linear, MipmapMode.None);
const rgb = (hex: string): [number, number, number] => {
  const n = parseInt(hex.replace("#", "").slice(0, 6), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
};
// the picture's paints and paths: worklets of their own (the React Compiler lifts small inline
// helpers out of a worklet, which would leave them on the JS thread)
function fill(color: string, alpha = 1): SkPaint {
  "worklet";
  const paint = Skia.Paint();
  paint.setAntiAlias(true);
  paint.setColor(Skia.Color(color));
  paint.setAlphaf(alpha);
  return paint;
}
function stroke(color: string, w: number, alpha = 1): SkPaint {
  "worklet";
  const paint = fill(color, alpha);
  paint.setStyle(PaintStyle.Stroke);
  paint.setStrokeWidth(w);
  paint.setStrokeCap(StrokeCap.Round);
  return paint;
}
function soft(color: string, alpha: number, sigma: number): SkPaint {
  "worklet";
  const paint = fill(color, alpha);
  paint.setMaskFilter(Skia.MaskFilter.MakeBlur(BlurStyle.Normal, sigma, true));
  return paint;
}
function svg(d: string): SkPath {
  "worklet";
  return Skia.Path.MakeFromSVGString(d) ?? Skia.Path.Make();
}

function polygon(pts: number[]): SkPath {
  "worklet";
  const path = Skia.Path.Make();
  path.moveTo(pts[0], pts[1]);
  for (let i = 2; i < pts.length; i += 2) path.lineTo(pts[i], pts[i + 1]);
  path.close();
  return path;
}

/**
 * The laptop seen from the side, in the lap (two calls, so the far paw can rest on its keys between
 * them): the deck, its keys under the paws (each tap lights the key it lands on), the trackpad, its
 * shadow on the lap; then the lid standing at the far edge, its back toward you (the screen faces the
 * animal), the Sylo shield on it, and the screen's light catching its inner edge.
 */
function laptopDeck(c: SkCanvas, alpha: number, lift: number, glow: number, tapNear: number, tapFar: number) {
  "worklet";
  c.save();
  c.translate(0, lift);
  // its shadow on the lap
  c.drawPath(polygon([90, 168, 124, 184, 160, 175, 126, 160]), soft("#000000", 0.16 * alpha, 3));
  // the edge toward you, then the deck
  c.drawPath(polygon([92, 163, 124, 177, 124, 181.5, 92, 167.5]), fill("#8A81B5", alpha));
  c.drawPath(polygon([124, 177, 156, 171, 156, 175.5, 124, 181.5]), fill("#A098C8", alpha));
  const deck = polygon([92, 163, 124, 177, 156, 171, 124, 157]);
  const deckPaint = fill("#CFC7EE", alpha);
  deckPaint.setShader(
    Skia.Shader.MakeLinearGradient(Skia.Point(100, 160), Skia.Point(150, 176), [Skia.Color("#DCD5F5"), Skia.Color("#C4BBEA")], null, TileMode.Clamp),
  );
  c.drawPath(deck, deckPaint);
  c.drawPath(deck, stroke("#B3A9DE", 0.9, alpha));
  // the keys: rows along the deck, in the deck's own slant
  const key = fill("#B9AFE0", alpha);
  for (let r = 0; r < 4; r++) {
    for (let k = 0; k < 7; k++) {
      const u = 0.14 + k * 0.105;
      const v = 0.12 + r * 0.13;
      // the deck's corners: (92,163) near-left, (124,177) near-right, (124,157) far-left
      const x = 92 + u * 32 + v * 32;
      const y = 163 + u * 14 - v * 6;
      c.save();
      c.translate(x, y);
      c.skew(0, 0.44);
      c.drawRRect(Skia.RRectXY(Skia.XYWHRect(-1.6, -1.2, 3.2, 2.4), 0.8, 0.8), key);
      c.restore();
    }
  }
  // a tap lights the key under the paw
  const lit = soft("#FFFFFF", 0.55 * alpha, 1.2);
  if (tapNear > 0.2) c.drawCircle(108, 166, 2.4 * tapNear, lit);
  if (tapFar > 0.2) c.drawCircle(124, 161, 2.4 * tapFar, lit);
  // the trackpad, near the front edge
  c.drawPath(polygon([106, 172, 116, 176.5, 124, 173, 114, 168.5]), fill("#C2B9E6", alpha));
  // the screen's light on the keys
  c.drawOval(Skia.XYWHRect(100, 156, 40, 14), soft("#9FD2FF", 0.2 * glow * alpha, 6));
  c.restore();
}

function laptopLid(c: SkCanvas, alpha: number, lift: number, glow: number) {
  "worklet";
  c.save();
  c.translate(0, lift);
  // the lid's thickness (its edge toward the animal), lit by its own screen
  c.drawPath(polygon([124, 157, 127.5, 155.8, 133.5, 113.8, 130, 115]), fill("#9C93C4", alpha));
  c.drawPath(polygon([124.6, 156.4, 126, 155.9, 131.6, 114.3, 130.4, 114.8]), fill("#BFE2FF", 0.55 * glow * alpha));
  // its back toward you
  const lid = polygon([127.5, 155.8, 158, 169.5, 164, 128, 133.5, 113.8]);
  const back = fill("#C7BEEA", alpha);
  back.setShader(
    Skia.Shader.MakeLinearGradient(Skia.Point(134, 114), Skia.Point(158, 170), [Skia.Color("#DDD6F6"), Skia.Color("#AFA5D9")], null, TileMode.Clamp),
  );
  c.drawPath(lid, back);
  c.drawPath(lid, stroke("#A79DD2", 1.1, alpha));
  // a soft sheen along its top edge
  c.drawPath(svg("M135 116.5 L162 129"), stroke("#FFFFFF", 1.4, 0.45 * alpha));
  // the Sylo shield on its back, in the lid's slant
  c.save();
  c.translate(146, 141);
  c.skew(0, 0.45);
  c.scale(0.16, 0.16);
  c.translate(-50, -50);
  c.drawPath(svg("M24 14 Q50 9 76 14 Q86 16 86 26 L86 48 Q86 76 54 92 Q50 94 46 92 Q14 76 14 48 L14 26 Q14 16 24 14 Z"), fill("#FFFFFF", 0.6 * alpha));
  c.restore();
  c.restore();
}

/**
 * The headset, round the turn `a` (0 facing you): a padded band over the crown with its sliders, the
 * ear cups (graphite shells, soft cushions, a Sylo-blue ring and light on the near one; the far cup only
 * while it shows past the head), and a boom from the near cup along the cheek to a foam-covered mic at
 * the mouth (`mouthX`).
 */
function headset(c: SkCanvas, alpha: number, a: number, mouthX: number) {
  "worklet";
  const ca = Math.cos(a);
  const sa = Math.sin(a);
  const near = 100 - 47 * ca;
  const far = 100 + 47 * ca;
  const SHELL = "#2B2E3A";
  const shell = (cx: number, w: number, h: number, show: number) => {
    "worklet";
    const r = Skia.RRectXY(Skia.XYWHRect(cx - w, 83 - h, w * 2, h * 2), w, Math.min(w, h) * 0.9);
    const p = fill(SHELL, show);
    p.setShader(
      Skia.Shader.MakeRadialGradient(
        Skia.Point(cx - w * 0.4, 83 - h * 0.5),
        Math.max(w, h) * 1.6,
        [Skia.Color("#4B5063"), Skia.Color(SHELL), Skia.Color("#1C1E26")],
        [0, 0.55, 1],
        TileMode.Clamp,
      ),
    );
    c.drawRRect(r, p);
    return r;
  };
  // the band: over the crown, from cup to cup. It lies on the head, so turned to the side its far half
  // runs down the far side, out of view: that half shows only where it rises past the head's outline
  const p0x = near;
  const p1x = near - 3;
  const p2x = far + 3;
  const p3x = far;
  const mx = (p0x + 3 * p1x + 3 * p2x + p3x) / 8;
  const halves = [
    [p0x, 74, (p0x + p1x) / 2, 52.5, (p0x + 2 * p1x + p2x) / 4, 41.75, mx, 41.75],
    [mx, 41.75, (p1x + 2 * p2x + p3x) / 4, 41.75, (p2x + p3x) / 2, 52.5, p3x, 74],
  ];
  const head = Skia.Path.Make();
  head.addOval(Skia.XYWHRect(100 - 50, 87 - 44, 100, 88));
  for (let i = 0; i < halves.length; i++) {
    const h = halves[i];
    const half = Skia.Path.Make();
    half.moveTo(h[0], h[1]);
    half.cubicTo(h[2], h[3], h[4], h[5], h[6], h[7]);
    const behind = i === 1 && a > 0.05;
    c.save();
    if (behind) c.clipPath(head, ClipOp.Difference, true);
    c.drawPath(half, stroke(SHELL, 5, alpha));
    c.drawPath(half, stroke("#565B6E", 1.4, alpha * 0.7));
    c.restore();
  }
  const pad = Skia.Path.Make();
  pad.moveTo(100 - 22 * ca, 42);
  pad.quadTo(100, 33.5, 100 + 22 * ca, 42);
  c.drawPath(pad, stroke("#3A3E4D", 7.5, alpha));
  c.drawPath(pad, stroke("#4E5366", 2, alpha * 0.6));
  for (const x of [near, far]) {
    if (x === far && a > 0.4) continue;
    c.drawRRect(Skia.RRectXY(Skia.XYWHRect(x - 2.2, 60, 4.4, 9), 1.5, 1.5), fill("#7C8196", alpha));
  }
  // the far cup, while it shows past the head
  if (a < 0.4) {
    const show = alpha * (1 - a / 0.4);
    shell(far, 6.5, 12, show);
    c.drawRRect(Skia.RRectXY(Skia.XYWHRect(far - 4.6, 73, 9.2, 20), 4.5, 4.5), fill("#3D4252", show));
  }
  // the boom: from under the near cup, along the cheek, to the mic at the mouth
  const micX = mouthX - 9 + 4 * sa;
  const boom = Skia.Path.Make();
  boom.moveTo(near + 1, 93);
  boom.quadTo(near + 4 + 10 * sa, 117, micX, 109);
  c.drawPath(boom, stroke(SHELL, 2.6, alpha));
  c.drawPath(boom, stroke("#5A5F72", 0.8, alpha * 0.6));
  // the mic: a foam windscreen, soft-edged
  c.drawOval(Skia.XYWHRect(micX - 5.2, 104.6, 10.4, 8.8), fill("#1E2029", alpha));
  c.drawOval(Skia.XYWHRect(micX - 5.2, 104.6, 10.4, 8.8), soft("#3A3E4D", alpha * 0.8, 1.2));
  c.drawOval(Skia.XYWHRect(micX - 3.4, 105.6, 4, 2.2), fill("#FFFFFF", alpha * 0.2));
  // the near cup: shell, cushion toward the head, the blue ring and its light
  const w = 6.5 + 4.5 * sa;
  shell(near, w, 13, alpha);
  c.drawRRect(Skia.RRectXY(Skia.XYWHRect(near - w + 2.2 + 2.5 * (1 - sa), 72.5, (w - 2.2) * 2 - 2.5 * (1 - sa), 21), w - 2, 7), fill("#3D4252", alpha));
  if (sa > 0.3) {
    c.drawOval(Skia.XYWHRect(near - w * 0.62, 83 - 8, w * 1.24, 16), stroke("#4A8FE0", 1.1, alpha * 0.8 * sa));
  }
  c.drawCircle(near + w * 0.35, 89, 1.3, fill("#4A8FE0", alpha));
  c.drawCircle(near + w * 0.35, 89, 2.6, soft("#4A8FE0", alpha * 0.5, 1.4));
  c.drawRRect(Skia.RRectXY(Skia.XYWHRect(near - w + 2.5, 72, Math.max(1.5, w * 0.45), 5), 2, 2), fill("#FFFFFF", alpha * 0.16));
}

function union(paths: string[]): SkPath {
  let acc: SkPath | null = null;
  for (const d of paths) {
    const p = Skia.Path.MakeFromSVGString(d);
    if (!p) continue;
    acc = acc ? (Skia.Path.MakeFromOp(acc, p, PathOp.Union) ?? acc) : p;
  }
  return acc ?? Skia.Path.Make();
}

/** The filmed creature when the switch says filmed and the set has this species in this state; otherwise the plush rig. */
export function Avatar(props: AvatarProps) {
  const art = useCreatureArt();
  if (art === "filmed" && hasFilmed(props.species, props.state)) return <FilmedCreature {...props} />;
  return <DrawnAvatar {...props} />;
}

/** The plush rig alone, whatever the switch says (the lab's side-by-side). */
export function DrawnAvatar({ species, state, size, live = true, framing = "full", part = "all", shadow = true }: AvatarProps) {
  const art = speciesArt(species);
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "");
  const reduced = useReducedMotion();
  const running = useLivingMotion(live);

  // ── the rig (as the drawn one: pose.ts, blended between states, blinking)
  const target = STATE[state];
  const from = useSharedValue(target);
  const to = useSharedValue(target);
  const k = useSharedValue(1);
  const clock = useSharedValue(0);
  const still = useSharedValue(!running);
  const blink = useSharedValue(0);
  const nextBlink = useSharedValue(2);
  const P = useSharedValue<number[]>(poseOf(target, 0, true));
  useEffect(() => {
    if (to.get() === target) return;
    from.set(to.get());
    to.set(target);
    k.set(0);
    k.set(withTiming(1, { duration: reduced ? 0 : BLEND }));
  }, [target, reduced, from, to, k]);
  const frame = useFrameCallback((info) => {
    "worklet";
    const t = info.timestamp / 1000;
    clock.set(t);
    P.set(mixPose(poseOf(from.get(), t, false), poseOf(to.get(), t, false), k.get()));
    const nb = nextBlink.get();
    if (t > nb + 0.15) nextBlink.set(t + 2.4 + hash01(t) * 3 - (hash01(t + 7.3) < 0.18 ? 2.2 : 0));
    const d = t - nb;
    blink.set(d >= 0 && d <= 0.15 ? Math.sin((d / 0.15) * Math.PI) : 0);
  }, false);
  useEffect(() => {
    frame.setActive(running);
    still.set(!running);
    if (!running) {
      P.set(poseOf(target, 0, true));
      blink.set(0);
    }
  }, [running, frame, still, P, blink, target]);

  // ── the plush parts, baked once per outline (not for an fx-only layer)
  const bust = framing === "bust";
  const fine = size >= 64;
  const px = (size / 200) * (bust ? 1.36 : 1) * PixelRatio.get();
  const parts = useMemo<Part[]>(() => {
    if (part === "fx") return [];
    const fluff = art.fluff ?? 1;
    return partsFor(art).map((pt) => {
      const form = bakeForm(`rig:${pt.key}`, () => union(pt.paths), { res: pt.res, pad: 6 });
      return {
        key: pt.key,
        group: pt.group,
        anchor: pt.anchor,
        clip: pt.clip,
        patch: pt.patch,
        flip: pt.flip,
        normals: sampler(form.normals),
        distance: sampler(form.distance),
        box: form.box,
        sdPad: form.sdPad,
        res: pt.res,
        zmax: form.zFull * (pt.depth ?? 0.6),
        base: rgb(pt.color),
        fur: pt.fur * fluff * (fine ? 1 : 0.55),
        pile: (pt.pile ?? 1) * (fine ? 1 : 0.5),
        px,
        glow: 0.5,
        dim: 0,
        fscale: 0.62,
        spiky: pt.spines ? 1 : 0,
        tip: pt.spines ? rgb(pt.spines.tip) : undefined,
        ring: pt.spines?.ring,
        para: 0,
      };
    });
  }, [art, part, fine, px]);

  // the vector details' colours (JS thread: shade isn't a worklet)
  const pal = useMemo(
    () => ({
      noseHi: shade(art.nose, 0.2),
      noseLo: shade(art.nose, -0.24),
      pad: art.pad ?? shade(art.paw, art.beak ? -0.12 : 0.24),
      crease: shade(art.paw, -0.35),
      seam: shade(art.light, -0.16),
      darkPaw: !isLight(art.paw) && !art.flippers,
      ring: art.bigEyes ? (art.eyeRing ?? "#E9A23E") : null,
      eyeR: art.bigEyes ? 7.6 : 5.9,
      noseScale: art.noseScale ?? 1,
      beak: art.beak,
      blush: art.blush,
      nose: art.nose,
      feet: !art.beak,
    }),
    [art],
  );

  const picture = useDerivedValue<SkPicture>(() => {
    "worklet";
    const p = P.get();
    const t = clock.get();
    const rec = Skia.PictureRecorder();
    const c = rec.beginRecording(Skia.XYWHRect(0, 0, size, size));
    c.scale(size / 200, size / 200);
    if (bust) {
      c.translate(100, 104);
      c.scale(1.36, 1.36);
      c.translate(0, 4);
      c.translate(-100, -104);
    }
    // the turns: the small one the drawn rig has (in perspective), and the side view (a three-quarter
    // turn of the whole body, laid out part by part round its volumes)
    const side = p[SIDE];
    const yaw = ((p[TURN_3D] * Math.PI) / 180) * (1 - side);
    const a = SIDE_TURN * side;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    /** Where a point on a volume (across, depth) lands turned, how far toward you it ends, and how square it faces you. */
    const turned = (ax: number, az: number) => {
      "worklet";
      const phi = Math.atan2(ax, az) * 0.5;
      return { dx: ax * ca + az * sa - ax, z: -ax * sa + az * ca, facing: Math.max(0.12, Math.min(1, Math.cos(a + phi) / Math.cos(phi))) };
    };
    const oval = (cx: number, cy: number, rx: number, ry: number, paint: SkPaint) => {
      "worklet";
      c.drawOval(Skia.XYWHRect(cx - rx, cy - ry, rx * 2, ry * 2), paint);
    };
    // the head's outline, for the face's patches as it turns (wide while it faces you: cheeks puff past it)
    const headClip = Skia.Path.Make();
    headClip.addOval(Skia.XYWHRect(100 - 47 - 14 * (1 - side), 88 - 44 - 14 * (1 - side), (47 + 14 * (1 - side)) * 2, (44 + 14 * (1 - side)) * 2));
    const draw = (pt: Part, turn: number) => {
      "worklet";
      if (!plushEffect) return;
      const m = turned(pt.anchor[0], pt.anchor[1]);
      const sx = (1 - (pt.patch ?? 0) * (1 - m.facing)) * (pt.flip ? 1 - 2 * side : 1);
      const cx = pt.box.x + pt.box.w / 2;
      c.save();
      if (pt.clip && side > 0.02) c.clipPath(headClip, ClipOp.Intersect, true);
      c.translate(m.dx + cx, 0);
      c.scale(sx, 1);
      c.translate(-cx, 0);
      const paint = Skia.Paint();
      paint.setShader(plushEffect.makeShaderWithChildren(uniforms(turn, 0, pt), [pt.normals, pt.distance]));
      c.drawRect(Skia.XYWHRect(pt.box.x, pt.box.y, pt.box.w, pt.box.w), paint);
      c.restore();
    };
    /** A layer's parts in order; turned to the side, the ones gone round the back first. */
    const group = (g: PartGroup, turn: number) => {
      "worklet";
      const behind = (pt: Part) => {
        "worklet";
        return side > 0.5 && turned(pt.anchor[0], pt.anchor[1]).z < -2;
      };
      for (const pt of parts) if (pt.group === g && behind(pt)) draw(pt, turn);
      for (const pt of parts) if (pt.group === g && !behind(pt)) draw(pt, turn);
    };

    // the ground shadow, wider as it lands, fainter in the air (unless the screen draws it on its own ground)
    if (shadow) {
      c.save();
      c.translate(100, 186);
      c.scale(1 + p[HOP] * 0.012, 1);
      c.translate(-100, -186);
      oval(100 + 6 * side, 187, 52, 5.5, soft("#000000", Math.max(0, 0.2 * (1 + p[HOP] * 0.03)), 3.2));
      c.restore();
    }

    // root: the hop, and the small turn in perspective about the feet
    c.save();
    c.translate(100, 186 + p[HOP]);
    c.concat(Skia.Matrix([Math.cos(yaw), 0, 0, 0, 1, 0, Math.sin(yaw) / PERSPECTIVE, 0, 1]));
    c.translate(-100, -186);
    // body: the lean and the breath
    c.save();
    c.translate(100, 184);
    c.rotate(p[LEAN], 0, 0);
    c.scale(1 - p[BREATH] * 0.4, 1 + p[BREATH]);
    c.translate(-100, -184);
    const bodyTurn = yaw + a;

    c.save();
    c.translate(128, 168);
    c.rotate(p[TAIL], 0, 0);
    c.translate(-128, -168);
    group("tail", bodyTurn);
    c.restore();

    // the arms: as the rig has them facing you; turned to the side, both reach for the keys (typing in
    // turn), the far one behind the body
    // typing: the paws tap in turn (a pause now and then to read), each tap a quick dip
    const pause = Math.sin((t / 3.1) * Math.PI * 2) > 0.75 ? 0.15 : 1;
    const beat = (t / 0.3) % 1;
    const tapNear = Math.pow(Math.max(0, Math.sin(beat * Math.PI * 2)), 3) * pause;
    const tapFar = Math.pow(Math.max(0, -Math.sin(beat * Math.PI * 2)), 3) * pause;
    const armAt = (g: "armL" | "armR", x: number, front: number, toKeys: number, only?: string) => {
      "worklet";
      const m = turned(x - 100, 10);
      c.save();
      c.translate(m.dx, 0);
      c.translate(x, 126);
      c.rotate(front + (toKeys - front) * side, 0, 0);
      c.translate(-x, -126);
      if (!only) oval(x, 164, 10, 4, soft("#000000", 0.08, 2));
      if (only) {
        for (const pt of parts) if (pt.group === g && pt.key.startsWith(only)) draw(pt, bodyTurn);
      } else group(g, bodyTurn);
      if (pal.darkPaw && fine) c.drawPath(svg(`M${x - 3.4} 160 q-0.2 3 0.4 5.6 M${x + 3.2} 160 q0.2 3 -0.4 5.6`), stroke(pal.crease, 1.2, 0.85));
      c.restore();
    };
    const nearKeys = -40 + 8 * tapNear;
    const farKeys = 4 + 8 * tapFar;
    if (side > 0.5) armAt("armR", 133, p[ARM_R], farKeys);

    if (pal.feet) {
      for (const x of [74, 126]) {
        const m = turned(x - 100, 36);
        if (side > 0.5 && m.z < -2) continue;
        oval(x + m.dx, 190, 15 * (0.65 + 0.35 * m.facing), 3.4, soft("#000000", 0.12, 1.5));
      }
    }
    group("body", bodyTurn);
    // the belly's seam, the head's shadow on the chest, the feet's pads and beans
    if (fine) {
      c.save();
      c.translate(32 * sa + 100, 0);
      c.scale(ca, 1);
      c.translate(-100, 0);
      c.drawPath(svg("M100 134 Q101.5 156 100 180"), stroke(pal.seam, 1, 0.6));
      c.restore();
    }
    oval(100 + 20 * sa, 125, 30 * (0.7 + 0.3 * ca), 6, soft("#000000", 0.13, 4));
    if (pal.feet) {
      const pad = fill(pal.pad);
      for (const [x, turn] of [
        [74, -18],
        [126, 18],
      ] as const) {
        const m = turned(x - 100, 36);
        if (side > 0.5 && m.z < -2) continue;
        const sx = 1 - 0.35 * (1 - m.facing);
        c.save();
        c.translate(m.dx + x, 0);
        c.scale(sx, 1);
        c.translate(-x, 0);
        c.rotate(turn, x, 181);
        oval(x, 183.4, 8.4, 6.4, pad);
        for (const [dx, dy, r] of [
          [-9, 175.6, 2.4],
          [-3.2, 172.8, 2.6],
          [3.2, 172.8, 2.6],
          [9, 175.6, 2.4],
        ] as const)
          c.drawCircle(x + dx, dy, r, pad);
        c.restore();
      }
    }

    // the laptop facing you (the drawn rig's) fades into the one seen from the side as the body turns
    if (p[LAPTOP] > 0.01) {
      const lift = (1 - p[LAPTOP]) * 24;
      if (side < 0.99) {
        const al = p[LAPTOP] * (1 - side);
        c.save();
        c.translate(0, lift);
        c.drawRRect(Skia.RRectXY(Skia.XYWHRect(54, 168, 92, 8), 4, 4), fill("#9C93C4", al));
        c.drawPath(svg("M132 137 L137 136 L141 168 L137 171 Z"), fill("#9C93C4", al));
        const lid = svg("M66 134 Q99 131 132 137 L137 171 Q100 173 61 170 Z");
        const lidPaint = fill("#C7BEEA", al);
        lidPaint.setShader(
          Skia.Shader.MakeRadialGradient(
            Skia.Point(85, 140),
            70,
            [Skia.Color("#D9D2F2"), Skia.Color("#C7BEEA"), Skia.Color("#A79DD2")],
            [0, 0.6, 1],
            TileMode.Clamp,
          ),
        );
        c.drawPath(lid, lidPaint);
        c.drawPath(lid, stroke("#B3A9DE", 1.5, al));
        c.restore();
      }
      if (side > 0.01) {
        laptopDeck(c, p[LAPTOP] * side, lift, p[GLOW], tapNear, tapFar);
        // the far paw on the keys (its arm is behind the body)
        if (side > 0.5) armAt("armR", 133, p[ARM_R], farKeys, "paw");
        laptopLid(c, p[LAPTOP] * side, lift, p[GLOW]);
      }
    }

    // head: the tilt, and the small turn's narrowing
    c.save();
    c.translate(100, 124);
    c.rotate(p[HEAD_TILT], 0, 0);
    c.scale(1 - Math.abs(p[HEAD_TURN]) * 0.006, 1);
    c.translate(-100, -124);
    const headYaw = bodyTurn + p[HEAD_TURN] * 0.035;
    c.save();
    c.translate(100, 74);
    c.rotate(p[EARS], 0, 0);
    c.translate(-100, -74);
    group("ears", headYaw);
    c.restore();
    group("head", headYaw);

    // the face: its plush (cheeks, snout, muzzle), blush and nose, shifted as the head turns
    c.save();
    c.translate(p[HEAD_TURN], 0);
    group("face", headYaw);
    for (const ax of [-30, 30]) {
      const m = turned(ax, 28);
      if (m.facing > 0.2) oval(100 + ax + m.dx, 102, 9 * m.facing, 5.4, soft(pal.blush, 0.45, 2.6));
    }
    const nose = turned(0, 44);
    const nf = 0.55 + 0.45 * nose.facing;
    c.save();
    c.translate(nose.dx + 100, 0);
    c.scale(nf, 1);
    c.translate(-100, 0);
    if (pal.beak) {
      const beak = fill(pal.nose);
      beak.setShader(
        Skia.Shader.MakeRadialGradient(
          Skia.Point(97.5, 96.5),
          9,
          [Skia.Color(pal.noseHi), Skia.Color(pal.nose), Skia.Color(pal.noseLo)],
          [0, 0.6, 1],
          TileMode.Clamp,
        ),
      );
      c.drawPath(svg("M93 97 Q100 93 107 97 Q104 105 100 107 Q96 105 93 97 Z"), beak);
    } else {
      const ns = pal.noseScale;
      const nosePaint = fill(pal.nose);
      nosePaint.setShader(
        Skia.Shader.MakeRadialGradient(
          Skia.Point(98 - ns, 94 - ns),
          8 * ns,
          [Skia.Color(pal.noseHi), Skia.Color(pal.nose), Skia.Color(pal.noseLo)],
          [0, 0.6, 1],
          TileMode.Clamp,
        ),
      );
      oval(100, 96 - ns, 7 * ns, 5.2 * ns, nosePaint);
      oval(100 - 2.2 * ns, 94.2 - ns, 2.4 * ns, 1.2 * ns, fill("#FFFFFF", 0.55));
    }
    c.restore();
    c.restore();

    // the mouths, round the turn with the nose: a ω smile, a grin (happy), a moving mouth (talking), a flat line (thinking)
    const mouth = turned(0, 43);
    const mouthAt = (draw: () => void) => {
      "worklet";
      c.save();
      c.translate(p[HEAD_TURN] + mouth.dx + 100, 0);
      c.scale(0.55 + 0.45 * mouth.facing, 1);
      c.translate(-100, 0);
      draw();
      c.restore();
    };
    const smileA = (1 - p[JOY]) * (1 - p[THINK]) * (1 - p[TALK]);
    if (smileA > 0.01) {
      mouthAt(() => {
        "worklet";
        c.drawPath(
          svg(pal.beak ? "M95 110 Q100 113 105 110" : "M100 100.2 L100 103.4 M93.6 102.6 Q96.8 106.6 100 103.4 Q103.2 106.6 106.4 102.6"),
          stroke(INK, 1.9, smileA),
        );
      });
    }
    if (p[JOY] > 0.01) {
      mouthAt(() => {
        "worklet";
        const grin = svg(pal.beak ? "M94 109 Q100 117 106 109 Z" : "M92 100 Q100 112 108 100 Z");
        c.drawPath(grin, fill("#7A3B3B", p[JOY]));
        c.drawPath(grin, stroke(INK, 1.6, p[JOY]));
      });
    }
    const talkA = p[TALK] * (1 - p[JOY]);
    if (talkA > 0.01) {
      const syllable = Math.abs(Math.sin(t * Math.PI * 5.2));
      const phrase = Math.sin((t / 2.4) * Math.PI * 2) > -0.55 ? 1 : 0.08;
      const open = still.get() ? 0.5 : 0.18 + 0.82 * syllable * phrase;
      mouthAt(() => {
        "worklet";
        c.translate(100, 104);
        c.scale(1, open);
        c.translate(-100, -104);
        const my = pal.beak ? 110 : 103;
        oval(100, my, 5, 4.2, fill("#7A3B3B", talkA));
        oval(100, my, 5, 4.2, stroke(INK, 1.6, talkA));
      });
    }
    const hmmA = p[THINK] * (1 - p[JOY]);
    if (hmmA > 0.01) {
      mouthAt(() => {
        "worklet";
        c.drawPath(svg(pal.beak ? "M96 111 L104 110" : "M95 103 Q101 101 106 103"), stroke(INK, 2.2, hmmA));
      });
    }

    // the eyes, round the turn (the far one foreshortens, then goes): glossy, blinking, glancing;
    // ^ ^ when happy, ‿ ‿ when shut
    const eyesA = p[EYES] > 0.15 ? 1 - p[JOY] : 0;
    const eyeAt = (ax: number) => {
      "worklet";
      const m = turned(ax, 37);
      return { x: 100 + ax + m.dx + p[HEAD_TURN], k: m.facing };
    };
    const eyes = [eyeAt(-17), eyeAt(17)];
    if (eyesA > 0.01) {
      const open = Math.max(0.06, p[EYES] * (1 - blink.get()) * (1 - p[JOY]));
      const r = pal.eyeR;
      for (const e of eyes) {
        if (e.k < 0.2) continue;
        const cx = e.x + p[LOOK_X];
        const cy = 87 + p[LOOK_Y];
        c.save();
        c.translate(cx, 86);
        c.scale(e.k, open);
        c.translate(-cx, -86);
        if (pal.ring) c.drawCircle(cx, cy, r + 3.4, fill(pal.ring, eyesA));
        const iris = fill("#2A1B15", eyesA);
        iris.setShader(
          Skia.Shader.MakeRadialGradient(
            Skia.Point(cx - r * 0.2, cy - r * 0.4),
            r * 1.3,
            [Skia.Color("#6B4A38"), Skia.Color("#2A1B15"), Skia.Color("#0E0907")],
            [0, 0.55, 1],
            TileMode.Clamp,
          ),
        );
        c.drawCircle(cx, cy, r, iris);
        c.drawPath(svg(`M${cx - r * 0.72} ${cy + r * 0.42} Q${cx} ${cy + r * 1.02} ${cx + r * 0.72} ${cy + r * 0.42}`), stroke("#FFFFFF", 0.9, 0.28 * eyesA));
        c.drawCircle(cx - r * 0.3, cy - r * 0.34, r * 0.28, fill("#FFFFFF", eyesA));
        c.drawCircle(cx + r * 0.32, cy + r * 0.32, r * 0.11, fill("#FFFFFF", 0.7 * eyesA));
        c.restore();
      }
    }
    const lids = (d: (x: number) => string, w: number, alpha: number) => {
      "worklet";
      for (const e of eyes) {
        if (e.k < 0.2) continue;
        c.save();
        c.translate(e.x, 0);
        c.scale(e.k, 1);
        c.translate(-e.x, 0);
        c.drawPath(svg(d(e.x)), stroke(INK, w, alpha));
        c.restore();
      }
    };
    if (p[JOY] > 0.01) {
      lids(
        (x) => {
          "worklet";
          return `M${x - 6} 89 Q${x} 81 ${x + 6} 89`;
        },
        2.6,
        p[JOY],
      );
    }
    const shutA = (1 - p[EYES]) * (1 - p[JOY]);
    if (shutA > 0.01) {
      lids(
        (x) => {
          "worklet";
          return `M${x - 6} 87 Q${x} 92 ${x + 6} 87`;
        },
        2.4,
        shutA,
      );
    }

    // the laptop's light on the face
    if (p[GLOW] > 0.01) oval(100 + 34 * sa, 108, 40 * (0.7 + 0.3 * ca), 24, soft("#9FD2FF", 0.28 * p[GLOW], 8));
    // the headset: a band over the head, the ear cups, a boom mic to the mouth
    if (p[HEADSET] > 0.01) headset(c, p[HEADSET], a, 100 + mouth.dx + p[HEAD_TURN]);
    c.restore(); // head

    // the arms: the near one over the body (and the far one too, facing you)
    if (side <= 0.5) armAt("armR", 133, p[ARM_R], farKeys);
    armAt("armL", 67, p[ARM_L], nearKeys);
    c.restore(); // body
    c.restore(); // root
    return rec.finishRecordingAsPicture();
  });

  return (
    <View style={{ width: size, height: size }} pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants" aria-hidden>
      {part !== "fx" ? (
        <>
          <Canvas style={StyleSheet.absoluteFill}>
            <Picture picture={picture} />
          </Canvas>
          <View style={[StyleSheet.absoluteFill, bust ? BUST : null]}>
            <Sparkles P={P} clock={clock} still={still} size={size} />
          </View>
        </>
      ) : null}
      {part !== "character" ? <Fx P={P} clock={clock} still={still} size={size} uid={uid} /> : null}
    </View>
  );
}

/** A number in [0, 1) from a time, scattered enough that blinks never fall into a rhythm (the UI thread has no random source to call). */
function hash01(t: number): number {
  "worklet";
  const x = Math.sin(t * 12.9898) * 43758.5453;
  return x - Math.floor(x);
}
