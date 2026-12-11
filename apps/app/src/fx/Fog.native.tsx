/**
 * Fog (native): the frost over the Emergency Kit words ("FogReveal").
 *
 *   <Fog width={w} height={h} base={c.bg.surface} mist="#3A3A44" onVisibleChange={setLooking} />
 *
 * - Under the frost lie the words' SHAPES: two columns of twelve soft bars (seeded widths, never the
 *   real word lengths), softly blurred, on the surface. Over them a translucent frost (the surface at
 *   80% light / 72% dark) with a slow fbm drift and 4% fixed-seed grain. So it reads as
 *   "24 words, under frost", never as a broken grey image; the real words are only under the clear
 *   patches (the whole layer is opaque, so nothing legible bleeds through).
 * - On first view one 1.2 s breath of light sweeps the frost: the invitation to wipe (skipped under
 *   Reduce Motion).
 * - "Show words" lifts it in `crossfade` 200; "Hide words" covers again faster, `quick` 150 (the
 *   protective direction is the quick one).
 * - Your finger wipes it: every touch sample becomes a soft clear circle (dstOut + blur mask) laid
 *   along the stroke at 1:1, on the UI thread (no React render per frame).
 * - Each patch stays clear for 3 s, then refogs from its edges inward over 900 ms (the radius shrinks),
 *   so the words are only ever visible while you're actually reading them.
 * - One Canvas (one offscreen surface). The drift clock is throttled to 30 fps; touches redraw at
 *   full rate. Reduce Motion: no drift; wiping and refog still work (they are the meaning).
 * - The frame clock is created ASLEEP and runs only while something moves: the drift (the fog is in front, not lifted, and the ambient gate is open) or a patch
 *   still clear (a wipe, until it has refogged). The UI thread wakes it on a touch and puts it to sleep when it has nothing left to draw (./fog-gate.ts); the JS
 *   thread wakes it for the drift. A fog that is lifted, out of focus, in the background or under Reduce Motion with no patches runs no callback at all.
 *
 * Composition: GestureDetector > View(clip, radius) > Canvas > Group(layer) > [mist Fill · clear Path(dstOut)]
 */
import { BlurMask, Canvas, Fill, Group, Path, Rect, Shader, Skia, LinearGradient as SkLinearGradient, vec } from "@shopify/react-native-skia";
import { useCallback, useEffect, useMemo, useRef } from "react";
import { View } from "react-native";
import { GestureDetector, usePanGesture } from "react-native-gesture-handler";
import Animated, {
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useFrameCallback,
  useSharedValue,
  withDelay,
  withTiming,
} from "react-native-reanimated";
import { scheduleOnRN } from "react-native-worklets";

import { hexToRgb } from "../design/color";
import { duration, ease, ms } from "../design/motion";
import { useTheme } from "../design/theme";
import { useAmbientMotion, useReducedMotion } from "../design/useReducedMotion";
import { FOG, type FogProps } from "./Fog.types";
import { fogHasWork, fogRestStep, fogWakeStep } from "./fog-gate";

const SKSL = `
uniform float2 res;
uniform float t;
uniform float3 base;
uniform float3 mist;
uniform float grain;
uniform float alpha;

float hash(float2 p) { return fract(sin(dot(p, float2(127.1, 311.7))) * 43758.5453); }
float noise(float2 p) {
  float2 i = floor(p); float2 f = fract(p); float2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + float2(1.0, 0.0)), u.x), mix(hash(i + float2(0.0, 1.0)), hash(i + float2(1.0, 1.0)), u.x), u.y);
}
float fbm(float2 p) {
  float v = 0.0; float a = 0.5;
  for (int i = 0; i < 5; i++) { v += a * noise(p); p = p * 2.03 + float2(1.7, 9.2); a *= 0.5; }
  return v;
}
half4 main(float2 xy) {
  float2 uv = xy / 86.0;
  // domain-warped fbm: soft billows that slide past each other, never a steady bob
  float2 q = float2(fbm(uv + float2(0.0, t * 0.035)), fbm(uv + float2(5.2, 1.3) - float2(t * 0.022, 0.0)));
  float n = fbm(uv + 1.7 * q + float2(t * 0.03, -t * 0.012));
  float3 col = mix(base, mist, smoothstep(0.28, 0.86, n));
  // a breath of light toward the top, like frost catching a window
  col = mix(col, mist, 0.18 * (1.0 - xy.y / res.y));
  float g = (hash(floor(xy)) - 0.5) * grain;
  // translucent frost (premultiplied): the blurred word shapes show through as shapes
  return half4((col + g) * alpha, alpha);
}
`;
const effect = Skia.RuntimeEffect.Make(SKSL);
const rgb = (hex: string) => hexToRgb(hex).map((v) => v / 255) as [number, number, number];

const MAX_POINTS = 420; // x, y, t triples kept (oldest dropped first)

export function Fog({
  width,
  height,
  radius = 0,
  base,
  mist,
  ink,
  rows = 12,
  cols = 2,
  inset = 16,
  revealed = false,
  moving = true,
  resetKey = 0,
  onVisibleChange,
  script = null,
  style,
}: FogProps) {
  const ambient = useAmbientMotion(moving);
  // the drift is only worth drawing while the frost is in front: a lifted fog (the words shown) is fading out and needs no clock
  const drift = ambient && !revealed;
  const theme = useTheme();
  const reduced = useReducedMotion();
  const frostAlpha = FOG.frost[theme.isDark ? 1 : 0];
  // `now` drives the clear path and only moves while there are patches to refog; the patches are stamped with the wall clock (a touch can land while the frame clock
  // sleeps, so its frame timestamps are not there to stamp with), and the drift keeps its own throttle from the frame's timestamps
  const now = useSharedValue(0);
  const t = useSharedValue(0);
  const lastDrift = useSharedValue(0);
  const pts = useSharedValue<number[]>([]);
  const visible = useSharedValue(false);
  const lift = useSharedValue(revealed ? 1 : 0);
  const driftOn = useSharedValue(drift);
  // 1 while the frame clock is awake (only the UI thread resets it; the JS thread sets it with the wake it sends)
  const awake = useSharedValue(drift ? 1 : 0);
  const wantDrift = useRef(drift);
  wantDrift.current = drift;

  // JS thread: the callbacks the UI thread sends (ordered, so the last message agrees with the last write of `awake`)
  const wakeJS = useRef<() => void>(() => {});
  const sleepJS = useRef<() => void>(() => {});
  const wake = useCallback(() => wakeJS.current(), []);
  const sleep = useCallback(() => sleepJS.current(), []);

  // one clock: time for refog and the drift advanced at ~30 fps, only while allowed; it puts itself to sleep when neither is left
  const frame = useFrameCallback((info) => {
    "worklet";
    const ts = info.timestamp;
    const wall = Date.now();
    if (pts.get().length > 0 || now.get() !== 0) now.set(pts.get().length > 0 ? wall : 0);
    if (driftOn.get() && ts - lastDrift.get() >= 33) {
      t.set(t.get() + Math.min(ts - lastDrift.get(), 100) / 1000);
      lastDrift.set(ts);
    } else if (!driftOn.get()) lastDrift.set(ts);
    // prune expired patches and publish "is anything visible?"
    const p = pts.get();
    const life = FOG.hold + FOG.refog;
    let first = 0;
    while (first < p.length && wall - p[first + 2] > life) first += 3;
    if (first > 0) pts.set(p.slice(first));
    const any = pts.get().length > 0;
    if (any !== visible.get()) visible.set(any);
    // nothing left to draw: sleep (the JS thread keeps it awake for the drift itself)
    const r = fogRestStep(awake.get(), fogHasWork(any, now.get() !== 0, driftOn.get()));
    if (r.tell) {
      awake.set(r.awake);
      scheduleOnRN(sleep);
    }
  }, false);
  wakeJS.current = () => frame.setActive(true);
  sleepJS.current = () => {
    if (!wantDrift.current) {
      frame.setActive(false);
      return;
    }
    // refused: the drift wants the clock, so it is awake after all. Say so, or a later drift-off finds `awake` at 0, never rests, and the clock runs for good
    awake.set(1);
  };
  useEffect(() => () => frame.setActive(false), [frame]);

  // the drift turned on or off (focus, foreground, Reduce Motion, lifted): the UI thread's copy first, then the wake, in that order
  useEffect(() => {
    driftOn.set(drift);
    if (!drift) return;
    awake.set(1);
    frame.setActive(true);
  }, [drift, driftOn, awake, frame]);

  useAnimatedReaction(
    () => visible.get() || lift.get() > 0.5,
    (cur, prev) => {
      if (prev !== null && cur !== prev && onVisibleChange) scheduleOnRN(onVisibleChange, cur);
    },
  );

  useEffect(() => {
    // reveal in `crossfade` 200, cover in `quick` 150: hiding is the protective direction, so it's the fast one
    lift.set(withTiming(revealed ? 1 : 0, { duration: ms(revealed ? duration.crossfade : duration.quick), easing: ease.out }));
  }, [revealed, lift]);

  // ── the breath: one soft light band across the frost on first view (the wipe's affordance)
  const breath = useSharedValue(-1);
  useEffect(() => {
    if (reduced || !moving || !width) return;
    breath.set(-1);
    breath.set(withDelay(ms(500), withTiming(1, { duration: ms(FOG.breath), easing: ease.sylo })));
  }, [moving, reduced, width, breath]);
  const band = Math.max(80, width * 0.4);
  const breathX = useDerivedValue(() => [{ translateX: -band + (width + band) * ((breath.get() + 1) / 2) }]);
  const breathOn = useDerivedValue(() => (breath.get() > -1 && breath.get() < 1 ? 1 : 0));

  // ── the words' shapes (seeded, so the card looks the same every time; never the real lengths)
  const shapes = useMemo(() => {
    const path = Skia.Path.Make();
    if (!width || !height) return path;
    const colGap = 12;
    const colW = (width - colGap * (cols - 1)) / cols;
    const rowH = (height - inset * 2) / rows;
    let seed = 7;
    const rnd = () => (seed = (seed * 9301 + 49297) % 233280) / 233280;
    for (let col = 0; col < cols; col++) {
      for (let r = 0; r < rows; r++) {
        const x = col * (colW + colGap);
        const cy = inset + r * rowH + rowH / 2;
        path.addRRect(Skia.RRectXY(Skia.XYWHRect(x + 8, cy - 3.5, 14, 7), 3.5, 3.5));
        const w = Math.min(colW - 40, 38 + rnd() * 52);
        path.addRRect(Skia.RRectXY(Skia.XYWHRect(x + 32, cy - 5, w, 10), 5, 5));
      }
    }
    return path;
  }, [width, height, rows, cols, inset]);

  useEffect(() => {
    if (resetKey) pts.set([]);
  }, [resetKey, pts]);

  // ── the finger: lay soft circles along the stroke, spaced so the wipe has no beads
  const addTo = (x: number, y: number) => {
    "worklet";
    // a touch wakes the clock (UI thread): the patches it lays are refogged by it
    const w = fogWakeStep(awake.get());
    if (w.tell) {
      awake.set(w.awake);
      scheduleOnRN(wake);
    }
    const ts = Date.now();
    const p = pts.get();
    const n = p.length;
    const step = FOG.brush * 0.35;
    if (n >= 3 && ts - p[n - 1] < 40) {
      const lx = p[n - 3];
      const ly = p[n - 2];
      const d = Math.hypot(x - lx, y - ly);
      if (d < step) return;
      const k = Math.min(Math.floor(d / step), 24);
      const add: number[] = [];
      for (let i = 1; i <= k; i++) add.push(lx + ((x - lx) * i) / k, ly + ((y - ly) * i) / k, ts);
      const next = p.concat(add);
      pts.set(next.length > MAX_POINTS * 3 ? next.slice(next.length - MAX_POINTS * 3) : next);
    } else {
      const next = p.concat([x, y, ts]);
      pts.set(next.length > MAX_POINTS * 3 ? next.slice(next.length - MAX_POINTS * 3) : next);
    }
  };
  const pan = usePanGesture({
    minDistance: 0,
    maxPointers: 1,
    onBegin: (e) => {
      "worklet";
      addTo(e.x, e.y);
    },
    onUpdate: (e) => {
      "worklet";
      addTo(e.x, e.y);
    },
  });

  const clear = useDerivedValue(() => {
    const path = Skia.Path.Make();
    const p = pts.get();
    const ts = now.get();
    for (let i = 0; i < p.length; i += 3) {
      const age = ts - p[i + 2];
      // why: refog from the edges inward = the radius shrinks; ease so the last bit closes softly
      const k = age < FOG.hold ? 1 : 1 - Math.min(1, (age - FOG.hold) / FOG.refog);
      const r = FOG.brush * (k * (2 - k));
      if (r > 0.5) path.addCircle(p[i], p[i + 1], r);
    }
    return path;
  });

  const baseRgb = rgb(base);
  const mistRgb = rgb(mist);
  const uniforms = useDerivedValue(() => ({
    res: [width, height],
    t: t.get(),
    base: baseRgb,
    mist: mistRgb,
    grain: 0.04,
    alpha: frostAlpha,
  }));
  const fade = useAnimatedStyle(() => ({ opacity: 1 - lift.get() }));

  // dev: a person's wipe, three slow passes across the rows
  useEffect(() => {
    if (!__DEV__ || script !== "wipe" || !width) return;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const passes = [
      [0.08, 0.12, 0.92, 0.2],
      [0.9, 0.42, 0.1, 0.5],
      [0.1, 0.74, 0.88, 0.86],
    ];
    let at = 600;
    passes.forEach(([x0, y0, x1, y1]) => {
      for (let i = 0; i <= 24; i++) {
        const k = i / 24;
        const x = (x0 + (x1 - x0) * k) * width;
        const y = (y0 + (y1 - y0) * k + 0.03 * Math.sin(k * Math.PI * 3)) * height;
        timers.push(
          setTimeout(() => {
            pts.set([...pts.get(), x, y, Date.now()]);
            awake.set(1);
            frame.setActive(true);
          }, ms(at)),
        );
        at += 22;
      }
      at += 160;
    });
    return () => timers.forEach(clearTimeout);
  }, [script, width, height, pts, awake, frame]);

  if (!effect || !width || !height) return null;
  return (
    <GestureDetector gesture={pan}>
      <Animated.View style={[{ width, height, borderRadius: radius, overflow: "hidden", borderCurve: "continuous" }, fade, style]}>
        <View pointerEvents="none" style={{ width, height }}>
          <Canvas style={{ width, height }}>
            <Group layer>
              {/* opaque surface first, so nothing legible from the real words bleeds through */}
              <Fill color={base} />
              <Path path={shapes} color={ink ?? mist} opacity={0.9}>
                <BlurMask blur={4} style="normal" />
              </Path>
              <Fill>
                <Shader source={effect} uniforms={uniforms} />
              </Fill>
              <Rect x={0} y={0} width={band} height={height} opacity={breathOn} transform={breathX}>
                <SkLinearGradient
                  start={vec(0, 0)}
                  end={vec(band, 0)}
                  colors={["rgba(255,255,255,0)", theme.isDark ? "rgba(255,255,255,0.10)" : "rgba(255,255,255,0.55)", "rgba(255,255,255,0)"]}
                />
              </Rect>
              <Path path={clear} color="black" blendMode="dstOut">
                <BlurMask blur={9} style="normal" />
              </Path>
            </Group>
          </Canvas>
        </View>
      </Animated.View>
    </GestureDetector>
  );
}
