/**
 * Beam (native): a light that laps a rounded rect (ring | comet).
 *
 *   <Beam variant="comet" radius={radius.panel} moving={isTopLight}><ApprovalCard/></Beam>
 *   <Beam variant="ring" radius={radius.full}><Composer/></Beam>
 *
 * - comet: a 22%-of-perimeter light with a tail that fades smoothly to nothing, lapping every 3.6 s
 *   at constant speed along the perimeter (path trimming, not a sweep angle, so corners don't whip).
 *   Built as NESTED trims that all end at the head (each a little longer, each a little fainter),
 *   with butt caps: the alpha ramps in 32 fine steps with no overlapping joints, so there are no
 *   beads or knots along the tail (pieces laid end to end with round caps double up at every joint).
 *   Only the head has a round cap (a tiny round-capped stub on top).
 * - Colour comes from where the light IS on the card: a sweep of the closed ring stops centred on
 *   the shape (the loop the token was built for), so it changes hue as it travels instead of a
 *   screen-x gradient that paints one edge a flat colour. Light swaps in the deeper beam lilac
 *   (#C58FD6) and the glow pass stays at .35, so the head never reads as a red status stripe.
 * - ring: the closed-loop ring gradient around the whole edge, rotating.
 * Only the light arbiter's top owner passes `moving`; others render static at rest strength.
 * The clock holds phase while paused (living-motion gate: the person's Reduced, background, screen focus).
 * Leaving (`active` → false): the light fades over `quick` 150 before the canvas unmounts, never a
 * one-frame cut. (The design wants the lap in `sylo-loops` / Core Animation; not in this binary.)
 */
import { BlurMask, Canvas, Group, Path, Skia, SweepGradient, vec } from "@shopify/react-native-skia";
import { useEffect, useMemo, useState } from "react";
import { PixelRatio, Platform, StyleSheet, View } from "react-native";
import Animated, { useDerivedValue, useFrameCallback, useSharedValue } from "react-native-reanimated";

import { cssEase, duration } from "../design/motion";
import { useTheme } from "../design/theme";
import { useLivingMotion } from "../design/useReducedMotion";
import type { BeamProps } from "./Beam.types";

const LAYERS = 32;
// a canvas past the GPU's largest texture aborts the app (Metal: 8192 px on the simulator; a tall card
// at the largest text size). Past it the canvas renders at a lower density and is scaled up to size, so
// a tall card keeps its light: a 3,000 pt card draws at ~2.7× instead of 3×, which a 2 pt glowing
// stroke can't show. (16 px of margin: the drawable is rounded up to whole pixels.)
const MAX_TEXTURE = 8192 - 16;
const LENGTH = 0.22; // fraction of the perimeter the comet covers
/**
 * The lap's step on Android: 30 fps (a little under 33.3 ms, so a 60 Hz display's every other frame always passes). iOS keeps every
 * frame: a 120 Hz iPhone wasn't measured, and a 30 fps step there would be the only light on the screen that steps.
 */
const FRAME_MS = Platform.OS === "android" ? 30 : 0;
const GLOW = 0.35; // the glow pass's alpha (never so strong it reads as status)

/** A rounded rect traced twice as one contour, so a trim window can wrap past the start seamlessly. */
function doubleRRect(x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2);
  const path = Skia.Path.Make();
  path.moveTo(x + w / 2, y);
  for (let lap = 0; lap < 2; lap++) {
    path.lineTo(x + w - rr, y);
    path.arcToOval(Skia.XYWHRect(x + w - 2 * rr, y, 2 * rr, 2 * rr), -90, 90, false);
    path.lineTo(x + w, y + h - rr);
    path.arcToOval(Skia.XYWHRect(x + w - 2 * rr, y + h - 2 * rr, 2 * rr, 2 * rr), 0, 90, false);
    path.lineTo(x + rr, y + h);
    path.arcToOval(Skia.XYWHRect(x, y + h - 2 * rr, 2 * rr, 2 * rr), 90, 90, false);
    path.lineTo(x, y + rr);
    path.arcToOval(Skia.XYWHRect(x, y, 2 * rr, 2 * rr), 180, 90, false);
    path.lineTo(x + w / 2, y);
  }
  return path;
}

/**
 * Per-layer alphas so the stacked trims compose to the target ramp A(t) = (1 − t)^1.6 from the
 * head (t = 0) to the tail end (t = 1). Layer k covers segments 0..k (head outward); segment j is
 * covered by layers j..N−1, so 1 − A_j = Π_{k ≥ j} (1 − a_k)  →  a_j = 1 − (1 − A_j) / (1 − A_{j+1}).
 */
const ALPHAS = (() => {
  const target = (j: number) => Math.pow(1 - (j + 0.5) / LAYERS, 1.6);
  const a: number[] = [];
  for (let j = 0; j < LAYERS; j++) {
    const Aj = target(j);
    const Anext = j + 1 < LAYERS ? target(j + 1) : 0;
    a.push(Math.max(0, Math.min(1, 1 - (1 - Aj) / (1 - Anext))));
  }
  return a;
})();

export function Beam({ variant = "comet", active = true, moving = true, radius = 24, stroke = 2, period = 3600, children, style }: BeamProps) {
  const theme = useTheme();
  const [box, setBox] = useState({ w: 0, h: 0 });
  // keep the canvas one `quick` beat after `active` drops, so the light fades out instead of cutting;
  // it mounts in the very render that turns it on (state set during render, not a commit later)
  const [mounted, setMounted] = useState(active);
  if (active && !mounted) setMounted(true);
  useEffect(() => {
    if (active) return;
    const t = setTimeout(() => setMounted(false), duration.quick + 30);
    return () => clearTimeout(t);
  }, [active]);
  const run = useLivingMotion(moving) && active;
  const pad = 8; // room for the glow outside the edge

  const head = useSharedValue(0.08); // rest position: just past top-centre
  const last = useSharedValue(-1);
  const frame = useFrameCallback((info) => {
    "worklet";
    const now = info.timestamp;
    const prev = last.get();
    if (prev < 0) {
      last.set(now);
      return;
    }
    const dt = now - prev;
    // why 30 fps on Android: each step redraws the whole 32-layer canvas (and the window and the nav's live blur under it), and at
    // every frame one card's lap cost most of a core (UI thread and RenderThread together, measured on an Android phone); a light
    // lapping in 3.6 s reads the same at 30
    if (dt < FRAME_MS) return;
    last.set(now);
    const h = head.get() + Math.min(dt, 64) / period;
    head.set(h - Math.floor(h));
  }, false);
  // why: useFrameCallback's autostart flag is read once at mount; the gate must toggle it live
  const live = run && box.w > 0;
  useEffect(() => {
    if (!live) last.set(-1); // resume without a jump: the first frame after a pause adds no time
    frame.setActive(live);
  }, [frame, live, last]);

  const path = useMemo(
    () => (box.w > 0 ? doubleRRect(pad + stroke / 2, pad + stroke / 2, box.w - stroke, box.h - stroke, radius - stroke / 2) : null),
    [box.w, box.h, radius, stroke],
  );

  const ring = theme.light.ring;
  const beam = theme.light.beam;
  const cw = box.w + pad * 2;
  const ch = box.h + pad * 2;
  // 1 for every ordinary card; below 1 only past the texture limit (the canvas is scaled back up)
  const density = Math.min(1, MAX_TEXTURE / (Math.max(cw, ch) * PixelRatio.get()));
  const scaled = density < 1;

  return (
    <View style={style} onLayout={(e) => setBox({ w: e.nativeEvent.layout.width, h: e.nativeEvent.layout.height })}>
      {children}
      {mounted && path ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.canvas,
            { left: -pad, top: -pad, width: cw * density, height: ch * density },
            scaled ? { transformOrigin: "left top", transform: [{ scale: 1 / density }] } : null,
            { opacity: active ? 1 : 0, transitionProperty: "opacity", transitionDuration: duration.quick, transitionTimingFunction: cssEase.out },
          ]}
        >
          <Canvas style={StyleSheet.absoluteFill}>
            {/* drawn in the card's own points; a scaled canvas shrinks the drawing to fit (see MAX_TEXTURE) */}
            <Group transform={scaled ? [{ scale: density }] : undefined}>
              {variant === "ring" ? (
                <RingStroke path={path} cw={cw} ch={ch} stroke={stroke} colors={ring.colors} positions={ring.locations} head={head} />
              ) : (
                <Group>
                  {/* colour by position on the shape: the closed ring, starting (blue) at 12 o'clock */}
                  <SweepGradient
                    c={vec(cw / 2, ch / 2)}
                    colors={[...beam.colors]}
                    positions={[...beam.locations]}
                    transform={[{ rotate: -Math.PI / 2 }]}
                    origin={vec(cw / 2, ch / 2)}
                  />
                  {ALPHAS.map((a, k) => (
                    <CometLayer key={k} k={k} path={path} head={head} stroke={stroke} alpha={a} />
                  ))}
                  <CometHead path={path} head={head} stroke={stroke} />
                  <CometGlow path={path} head={head} stroke={stroke * 3} />
                </Group>
              )}
            </Group>
          </Canvas>
        </Animated.View>
      ) : null}
    </View>
  );
}

type SV = ReturnType<typeof useSharedValue<number>>;
type SkPath = ReturnType<typeof Skia.Path.Make>;

/** Layer k: from k+1 segments behind the head, up to the head (trim units: the path is two laps). */
function CometLayer({ k, path, head, stroke, alpha }: { k: number; path: SkPath; head: SV; stroke: number; alpha: number }) {
  const start = useDerivedValue(() => (head.get() + LENGTH * (1 - (k + 1) / LAYERS)) / 2);
  const end = useDerivedValue(() => (head.get() + LENGTH) / 2);
  return <Path path={path} start={start} end={end} style="stroke" strokeWidth={stroke} strokeCap="butt" opacity={alpha} />;
}

/** The round cap at the head only (a short stub), so the tail end stays a clean fade. */
function CometHead({ path, head, stroke }: { path: SkPath; head: SV; stroke: number }) {
  const start = useDerivedValue(() => (head.get() + LENGTH * 0.985) / 2);
  const end = useDerivedValue(() => (head.get() + LENGTH) / 2);
  return <Path path={path} start={start} end={end} style="stroke" strokeWidth={stroke} strokeCap="round" />;
}

/** A soft glow over the head's last sixth. */
function CometGlow({ path, head, stroke }: { path: SkPath; head: SV; stroke: number }) {
  const start = useDerivedValue(() => (head.get() + LENGTH * (5 / 6)) / 2);
  const end = useDerivedValue(() => (head.get() + LENGTH) / 2);
  return (
    <Path path={path} start={start} end={end} style="stroke" strokeWidth={stroke} strokeCap="round" opacity={GLOW}>
      <BlurMask blur={4} style="normal" />
    </Path>
  );
}

function RingStroke({
  path,
  cw,
  ch,
  stroke,
  colors,
  positions,
  head,
}: {
  path: SkPath;
  cw: number;
  ch: number;
  stroke: number;
  colors: readonly string[];
  positions: readonly number[];
  head: SV;
}) {
  const transform = useDerivedValue(() => [{ rotate: head.get() * Math.PI * 2 }]);
  return (
    <Path path={path} start={0} end={0.5} style="stroke" strokeWidth={stroke}>
      <SweepGradient c={vec(cw / 2, ch / 2)} colors={[...colors]} positions={[...positions]} transform={transform} origin={vec(cw / 2, ch / 2)} />
    </Path>
  );
}

const styles = StyleSheet.create({
  canvas: { position: "absolute" },
});
