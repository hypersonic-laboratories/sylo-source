/**
 * Skeleton: the honest loading state (Skeleton → content). While a screen's content isn't
 * there yet, its bones hold the content's own layout and one soft light passes across all of them
 * together; then the content crossfades in, in place. The founder's reference is motion.dev's skeleton
 * shimmer; the timing is ours (Skeleton.types.ts).
 *
 *   <Skeleton loading={read === 'loading'} label="Loading your day" bones={<DayBones />}>
 *     <DayTimeline … />
 *   </Skeleton>
 *
 *   function DayBones() {                                   // the content's own shapes and spacing
 *     return (
 *       <>
 *         <SkeletonText variant="headline" widths={['58%']} />
 *         <SkeletonText variant="subheadline" lines={2} />
 *         <SkeletonCircle size={16} />  <SkeletonBlock width={40} height={10} />
 *         <SkeletonCard>…</SkeletonCard>                    // a card's surface; its bones a step up
 *       </>
 *     );
 *   }
 *
 * - Honest only: `loading` means the content truly isn't there (a read in flight). Never a fake delay.
 * - Nothing shows for the first 250 ms, so a quick load never flashes bones; the bones hold their
 *   space from the first frame, so nothing below moves when they appear, or when the content lands
 *   (draw the bones in the content's shapes and line heights: SkeletonText uses the type token's).
 * - One light for the whole screen, never one per bone: a band in window space crosses the window
 *   at a steady speed (1.6 s on a phone), its phase read from the frame clock, so every skeleton shares
 *   it; each bone shows the slice of it that passes over it (its own window x, measured once). It
 *   runs on the UI thread and is the screen's one ambient loop while it shows (the ambient gate:
 *   focused, foreground, Reduce Motion off).
 * - Reduce Motion: no light; the bones hold still, and the crossfades are 150 ms.
 * - Dark and light: ramp steps (bg.sunken on the canvas, a step up on a card), a cool lift in dark.
 * - Screen readers hear one progress element named by `label`; the bones are hidden from them.
 *
 * The web twin (Skeleton.web.tsx) has the same API and draws the light with one CSS animation; this
 * file is the native one (iOS and Android).
 */
import { LinearGradient } from "expo-linear-gradient";
import { type ComponentRef, createContext, type ReactNode, use, useEffect, useRef } from "react";
import { I18nManager, StyleSheet, useWindowDimensions, View } from "react-native";
import Animated, { FadeIn, FadeOut, ReduceMotion, type SharedValue, useAnimatedStyle, useFrameCallback, useSharedValue } from "react-native-reanimated";

import { cssEase, ms } from "../design/motion";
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

type Sweep = {
  /** The band's leading edge, in window x (UI thread). */
  at: SharedValue<number>;
  band: number;
  /** The light passes (false under Reduce Motion, or while the gate holds it). */
  lit: boolean;
  tone: SkeletonTone;
};

const SweepContext = createContext<Sweep | null>(null);

export function Skeleton({ loading, bones, children, label, delay = SKELETON.delay, tone = "canvas", exit = "fade", style }: SkeletonProps) {
  const phase = useSkeletonPhase(loading, delay);
  const reduced = useReducedMotion();
  const showsBones = phase === "wait" || phase === "bones";
  return (
    <View style={style}>
      {phase === "content" || phase === "arrived" ? (
        // the content lands over the bones (only when they were seen; a first render never fades in)
        <Animated.View entering={phase === "arrived" ? (reduced ? CALM_IN : ARRIVE) : undefined}>{children}</Animated.View>
      ) : null}
      {showsBones ? (
        <Animated.View
          exiting={exit === "cut" ? undefined : reduced ? CALM_OUT : LEAVE}
          {...(label ? { accessible: true, accessibilityRole: "progressbar" as const, accessibilityLabel: label, accessibilityState: { busy: true } } : null)}
        >
          <Bones shown={phase === "bones"} tone={tone}>
            {bones}
          </Bones>
        </Animated.View>
      ) : null}
    </View>
  );
}

/** The bones and their one light (the clock lives here, so it stops when they leave). */
function Bones({ shown, tone, children }: { shown: boolean; tone: SkeletonTone; children: ReactNode }) {
  const { width } = useWindowDimensions();
  const reduced = useReducedMotion();
  // the gate: focused, in the foreground, Reduce Motion off, and only once the bones are seen
  const run = useAmbientMotion(shown);
  const band = bandWidth(width);
  const rtl = I18nManager.isRTL;
  const at = useSharedValue(rtl ? width : -band);
  const pass = ms(passPeriod(width));
  // the phase is the frame clock's, so every skeleton on the screen (the summary's and the day's on
  // Today) shows the same band at the same moment: one light across all of them
  const clock = useFrameCallback((info) => {
    "worklet";
    const t = (info.timestamp % pass) / pass;
    // from wholly off the leading edge to wholly off the trailing one
    at.set(rtl ? width - t * (width + band) : -band + t * (width + band));
  }, false);
  // why an effect: useFrameCallback reads its autostart once (README gotcha 1)
  useEffect(() => {
    clock.setActive(run);
  }, [clock, run]);
  const sweep = { at, band, lit: !reduced, tone };
  return (
    <Animated.View
      style={{ opacity: shown ? 1 : 0, transitionProperty: "opacity", transitionDuration: SKELETON.show, transitionTimingFunction: cssEase.out }}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <SweepContext value={sweep}>{children}</SweepContext>
    </Animated.View>
  );
}

/** One bone: its surface, and the slice of the light that passes over it. */
function Bone({ style, round }: { style: object; round: number }) {
  const sweep = use(SweepContext);
  const theme = useTheme();
  const { bone, band: light } = boneColors(theme, sweep?.tone ?? "canvas");
  const ref = useRef<ComponentRef<typeof View>>(null);
  const x = useSharedValue(0);
  const at = sweep?.at;
  const band = sweep?.band ?? 0;
  const slide = useAnimatedStyle(() => ({ transform: [{ translateX: (at ? at.get() : -band) - x.get() }] }));
  return (
    <View
      ref={ref}
      // where the bone sits in the window, once laid out: the light is one band in window space
      onLayout={() => ref.current?.measureInWindow((wx) => x.set(wx))}
      style={[{ backgroundColor: bone, borderRadius: round, borderCurve: "continuous", overflow: "hidden" }, style]}
    >
      {sweep?.lit ? (
        <Animated.View pointerEvents="none" style={[styles.band, { width: band }, slide]}>
          <LinearGradient
            colors={light as unknown as [string, string, ...string[]]}
            locations={BAND_STOPS as unknown as [number, number, ...number[]]}
            start={{ x: 0, y: 0.5 }}
            end={{ x: 1, y: 0.5 }}
            style={StyleSheet.absoluteFill}
          />
        </Animated.View>
      ) : null}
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

/** The content arriving over the bones (a 400 ms crossfade in place), the bones leaving under it. */
const ARRIVE = FadeIn.duration(SKELETON.reveal).reduceMotion(ReduceMotion.Never);
const LEAVE = FadeOut.duration(SKELETON.leave).reduceMotion(ReduceMotion.Never);
/** Reduce Motion: the same crossfade, shorter. */
const CALM_IN = FadeIn.duration(SKELETON.calm).reduceMotion(ReduceMotion.Never);
const CALM_OUT = FadeOut.duration(SKELETON.calm).reduceMotion(ReduceMotion.Never);

const styles = StyleSheet.create({
  // physical left, not start: the band's x is window space, the same in either direction
  band: { position: "absolute", top: 0, bottom: 0, left: 0 },
  line: { justifyContent: "center" },
});
