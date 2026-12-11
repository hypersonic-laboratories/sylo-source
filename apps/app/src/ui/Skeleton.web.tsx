/**
 * Skeleton (web twin of Skeleton.tsx; the same API, the same bones, the same timing). The one
 * light is a band inside each bone (clipped by it) that a transform keyframe carries across the
 * window, once a pass, offset by the bone's own x (measured once, and again when the window or the
 * skeleton resizes) and phased to the document's clock. So all bones on a page show one band crossing
 * them together, moved by the compositor alone: no style or paint work per frame.
 * Paused (holding its phase) when the gate holds it; under Reduce Motion no band at all.
 */
import { type ComponentRef, createContext, type ReactNode, use, useEffect, useLayoutEffect, useRef, useState } from "react";
import { StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, { FadeIn, FadeOut, ReduceMotion } from "react-native-reanimated";

import { cssEase } from "../design/motion";
import { useTheme } from "../design/theme";
import { radius as radii } from "../design/tokens";
import { useAmbientMotion, useReducedMotion } from "../design/useReducedMotion";

import {
  BAND_STOPS,
  bandWidth,
  boneColors,
  lineMetrics,
  lineWidths,
  passPeriod,
  SKELETON,
  type SkeletonBlockProps,
  type SkeletonCardProps,
  type SkeletonCircleProps,
  type SkeletonProps,
  type SkeletonTextProps,
  type SkeletonTone,
  useSkeletonPhase,
} from "./Skeleton.types";
import { useFontScale } from "./useFontScale";

export type { SkeletonBlockProps, SkeletonCardProps, SkeletonCircleProps, SkeletonProps, SkeletonTextProps, SkeletonTone } from "./Skeleton.types";

const CSS = `
@keyframes sylo-sk { from { transform: translateX(calc(0px - var(--sk-band, 0px) - var(--sk-x, 0px))); }
  to { transform: translateX(calc(var(--sk-w, 0px) - var(--sk-x, 0px))); } }
[data-sylo-bone] > [data-sylo-band] { position: absolute; top: 0; bottom: 0; left: 0; width: var(--sk-band, 0px); pointer-events: none;
  animation: sylo-sk var(--sk-pass, ${SKELETON.pass}ms) linear infinite; animation-play-state: paused; }
[data-sylo-sk="run"] [data-sylo-band] { animation-play-state: running; }
[data-sylo-sk="still"] [data-sylo-band] { display: none; }
[dir="rtl"] [data-sylo-band] { animation-direction: reverse; }
`;
if (typeof document !== "undefined" && !document.getElementById("sylo-skeleton")) {
  const el = document.createElement("style");
  el.id = "sylo-skeleton";
  el.textContent = CSS;
  document.head.appendChild(el);
}

type Sweep = { tone: SkeletonTone; band: string[]; register: (el: HTMLElement) => () => void };

/** Where a bone's band is: its x in the window. */
const place = (el: HTMLElement) => el.style.setProperty("--sk-x", `${el.getBoundingClientRect().left}px`);
/**
 * Puts a bone's band on the page's one clock (each band runs its own animation): as it mounts, as its pass changes and as the skeleton runs again after a
 * hold, so bones mounted at any time, and bones held and let go, show one light together. A seek, once: the compositor runs it from there.
 */
const inStep = (el: HTMLElement) => {
  const now = typeof document === "undefined" ? null : document.timeline?.currentTime;
  if (typeof now !== "number") return;
  for (const a of el.firstElementChild?.getAnimations?.() ?? []) if (Math.abs(Number(a.currentTime ?? Number.NaN) - now) > 1) a.currentTime = now;
};
const SweepContext = createContext<Sweep | null>(null);

export function Skeleton({ loading, bones, children, label, delay = SKELETON.delay, tone = "canvas", exit = "fade", style }: SkeletonProps) {
  const phase = useSkeletonPhase(loading, delay);
  const reduced = useReducedMotion();
  const showsBones = phase === "wait" || phase === "bones";
  return (
    <View style={style}>
      {phase === "content" || phase === "arrived" ? (
        <Animated.View entering={phase === "arrived" ? (reduced ? CALM_IN : ARRIVE) : undefined}>{children}</Animated.View>
      ) : null}
      {showsBones ? (
        <Animated.View
          exiting={exit === "cut" ? undefined : reduced ? CALM_OUT : LEAVE}
          {...(label ? { accessible: true, accessibilityRole: "progressbar" as const, accessibilityLabel: label, "aria-busy": true } : null)}
        >
          <Bones shown={phase === "bones"} tone={tone}>
            {bones}
          </Bones>
        </Animated.View>
      ) : null}
    </View>
  );
}

function Bones({ shown, tone, children }: { shown: boolean; tone: SkeletonTone; children: ReactNode }) {
  const theme = useTheme();
  const { width } = useWindowDimensions();
  const reduced = useReducedMotion();
  const run = useAmbientMotion(shown);
  const host = useRef<ComponentRef<typeof View>>(null);
  // the bones register here; each one's window x places its slice of the one band
  const [bones] = useState(() => new Set<HTMLElement>());
  const measure = () => bones.forEach((el) => el.style.setProperty("--sk-x", `${el.getBoundingClientRect().left}px`));
  const sweep: Sweep = {
    tone,
    band: boneColors(theme, tone).band,
    register: (el) => {
      bones.add(el);
      place(el);
      inStep(el);
      return () => bones.delete(el);
    },
  };
  // the window's width sets the band and its pass; the phase is the document's clock, so every
  // skeleton on the page (Today's summary and its day) shows the same band at the same moment
  useLayoutEffect(() => {
    const el = host.current as unknown as HTMLElement | null;
    if (!el) return;
    const pass = passPeriod(width);
    el.style.setProperty("--sk-w", `${width}px`);
    el.style.setProperty("--sk-band", `${bandWidth(width)}px`);
    el.style.setProperty("--sk-pass", `${pass}ms`);
    bones.forEach((b) => {
      place(b);
      inStep(b);
    });
  }, [width]);
  // held (another screen in front, the app away) and let go: back on the page's clock with every other band
  useLayoutEffect(() => {
    if (run) bones.forEach(inStep);
  }, [run, bones]);
  // a resize moves the bones in the window (the window, a panel beside the page): measure again
  useEffect(() => {
    const el = host.current as unknown as HTMLElement | null;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => measure());
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <Animated.View
      ref={host}
      style={{ opacity: shown ? 1 : 0, transitionProperty: "opacity", transitionDuration: SKELETON.show, transitionTimingFunction: cssEase.out }}
      aria-hidden
      {...({ dataSet: { syloSk: reduced ? "still" : run ? "run" : "paused" } } as object)}
    >
      <SweepContext value={sweep}>{children}</SweepContext>
    </Animated.View>
  );
}

function Bone({ style, round }: { style: object; round: number }) {
  const sweep = use(SweepContext);
  const theme = useTheme();
  const { bone, band } = boneColors(theme, sweep?.tone ?? "canvas");
  const ref = useRef<ComponentRef<typeof View>>(null);
  const register = sweep?.register;
  useLayoutEffect(() => {
    const el = ref.current as unknown as HTMLElement | null;
    return el && register ? register(el) : undefined;
  }, [register]);
  const image = `linear-gradient(90deg, ${band.map((c, i) => `${c} ${(BAND_STOPS[i] * 100).toFixed(2)}%`).join(", ")})`;
  return (
    <View
      ref={ref}
      style={[{ backgroundColor: bone, borderRadius: round, borderCurve: "continuous", overflow: "hidden" } as object, style]}
      {...({ dataSet: { syloBone: "" } } as object)}
    >
      <View style={{ backgroundImage: image } as object} {...({ dataSet: { syloBand: "" } } as object)} />
    </View>
  );
}

export function SkeletonBlock({ width = "100%", height, radius = 6, style }: SkeletonBlockProps) {
  return <Bone round={radius} style={[{ width, height }, style] as object} />;
}

export function SkeletonCircle({ size, style }: SkeletonCircleProps) {
  return <Bone round={size / 2} style={[{ width: size, height: size }, style] as object} />;
}

export function SkeletonText({ variant = "body", lines = 1, widths, maxFontSizeMultiplier, style }: SkeletonTextProps) {
  const fontScale = useFontScale();
  const { box, bar, scale } = lineMetrics(variant, fontScale, maxFontSizeMultiplier);
  return (
    <View style={style}>
      {lineWidths(lines, widths, scale).map((w, i) => (
        <View key={i} style={[styles.line, { height: box }]}>
          <Bone round={bar / 2} style={{ width: w, maxWidth: "100%", height: bar }} />
        </View>
      ))}
    </View>
  );
}

export function SkeletonCard({ children, radius = radii.panel, padding = 20, style }: SkeletonCardProps) {
  const { colors, elevation } = useTheme();
  const sweep = use(SweepContext);
  return (
    <View style={[{ backgroundColor: colors.bg.surface, boxShadow: elevation.card, borderRadius: radius, borderCurve: "continuous", padding }, style]}>
      <SweepContext value={sweep ? { ...sweep, tone: "card" } : null}>{children}</SweepContext>
    </View>
  );
}

const ARRIVE = FadeIn.duration(SKELETON.reveal).reduceMotion(ReduceMotion.Never);
const LEAVE = FadeOut.duration(SKELETON.leave).reduceMotion(ReduceMotion.Never);
const CALM_IN = FadeIn.duration(SKELETON.calm).reduceMotion(ReduceMotion.Never);
const CALM_OUT = FadeOut.duration(SKELETON.calm).reduceMotion(ReduceMotion.Never);

const styles = StyleSheet.create({
  line: { justifyContent: "center" },
});
