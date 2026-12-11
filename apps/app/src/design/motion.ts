/**
 * Motion tokens. Springs are authored Apple-style as (response s, damping ratio ζ) and
 * compiled to physics with mass 1: ω = 2π/response, stiffness = ω², damping = 2ζω.
 * Reanimated's `duration`/`dampingRatio` form is perceptual and is never used as Apple's response.
 *
 * Every export is a plain object/number, so worklets can capture them.
 */
import { PixelRatio, Platform } from "react-native";
import { cubicBezier, Easing, ReduceMotion, type WithTimingConfig } from "react-native-reanimated";

type SpringToken = { stiffness: number; damping: number; mass: 1; overshootClamping?: boolean };

// why: Android draws a boxShadow as a BlurMaskFilter whose cached mask is keyed by the subpixel
// fraction of the view's transform, so a shadow moving at subpixel offsets mints a new GPU mask
// every frame and memory ratchets. Snap animated transforms to whole device pixels to reuse one.
const density = { value: Platform.OS === "android" ? PixelRatio.get() : 0 };
export function snapPx(v: number): number {
  "worklet";
  const d = density.value;
  return d > 1 ? Math.round(v * d) / d : v;
}

/** Compile (response, ζ) to a Reanimated physics config. */
export function compileSpring(response: number, dampingRatio: number): SpringToken {
  const omega = (2 * Math.PI) / response;
  return {
    stiffness: Number((omega * omega).toFixed(1)),
    damping: Number((2 * dampingRatio * omega).toFixed(2)),
    mass: 1,
  };
}

export const springs = {
  /** 0.15 / 1.0 — a value chasing a finger or scroll (gaze, parallax, trails). */
  follow: compileSpring(0.15, 1),
  /** 0.18 / 1.0 — small state changes: chevrons, chips, checks, press release. */
  snap: compileSpring(0.18, 1),
  /** 0.28 / 1.0 — DEFAULT. Surfaces change shape, size or position; reflow; card expand. */
  settle: compileSpring(0.28, 1),
  /** 0.40 / 1.0 — long travel; programmatic sheets; mascot relocation. */
  glide: compileSpring(0.4, 1),
  /** 0.30 / 0.8 — only after a gesture with momentum; always pass `velocity`. */
  release: compileSpring(0.3, 0.8),
  /** KyKu's release spring (k340 / c37), kept for the slide-to-approve A/B. */
  thrown: { stiffness: 340, damping: 37, mass: 1 } as SpringToken,
  /** 0.35 / 0.7 — rare tier only: badge pop, success, celebration. */
  pop: compileSpring(0.35, 0.7),
  /** 0.50 / 0.6 — mascot body and clay objects only. */
  plush: compileSpring(0.5, 0.6),
} as const;
export type SpringName = keyof typeof springs;

/** Cubic-bezier control points. Never ease-in on UI. */
export const curves = {
  /** ★ all enter/exit, press-in, fades */
  out: [0.23, 1, 0.32, 1],
  /** on-screen A→B where no spring is available */
  inOut: [0.77, 0, 0.175, 1],
  /** in-place crossfades <= 150 ms */
  swap: [0.42, 0, 0.58, 1],
  /** CSS-only sheets */
  drawer: [0.32, 0.72, 0, 1],
  /** tiny CSS pops, entrances only */
  pop: [0.34, 1.36, 0.64, 1],
  /** the brand's curve: long tails and timed fades inside brand moments */
  sylo: [0.2, 0.7, 0.2, 1],
} as const;
export type CurveName = keyof typeof curves;

/** Reanimated easing functions for withTiming. */
export const ease = {
  out: Easing.bezier(...curves.out),
  inOut: Easing.bezier(...curves.inOut),
  swap: Easing.bezier(...curves.swap),
  drawer: Easing.bezier(...curves.drawer),
  pop: Easing.bezier(...curves.pop),
  sylo: Easing.bezier(...curves.sylo),
  linear: Easing.linear,
} as const;

/** Timing functions for Reanimated CSS transitions/animations (`transitionTimingFunction`). */
export const cssEase = {
  out: cubicBezier(...curves.out),
  inOut: cubicBezier(...curves.inOut),
  swap: cubicBezier(...curves.swap),
  drawer: cubicBezier(...curves.drawer),
  pop: cubicBezier(...curves.pop),
  sylo: cubicBezier(...curves.sylo),
  linear: "linear" as const,
} as const;

/** Plain CSS strings for web twins (`.web.tsx` and inline `<style>`). */
const bezierString = (c: readonly number[]) => `cubic-bezier(${c.join(", ")})`;
export const cssCurve = {
  out: bezierString(curves.out),
  inOut: bezierString(curves.inOut),
  swap: bezierString(curves.swap),
  drawer: bezierString(curves.drawer),
  pop: bezierString(curves.pop),
  sylo: bezierString(curves.sylo),
  linear: "linear",
} as const;

/** Durations (ms). Exits are ~60% of their enter. */
export const duration = {
  pressIn: 110,
  /** Inside a scroll view, how long a touch waits before it reads as a press (Android's tap timeout). */
  pressDelay: 100,
  micro: 80,
  quick: 150,
  fast: 250,
  medium: 350,
  slow: 400,
  emphasis: 500,
  stagger: 40,
  staggerCap: 300,
  swapGap: 50,
  thinkHold: 2000,
  /** Mascot mood/gesture crossfade. */
  crossfade: 200,
  /** The pod-opens logo beat. */
  podOpen: 700,
} as const;

/** Distances (pt). Surfaces move by '100%' of their own size, never screen constants. */
export const distance = { micro: 4, base: 8, line: 12, toast: 16 } as const;

/** Scales. Never below 0.9; never scale(0). */
export const scale = {
  press: 0.97,
  pressSmall: 0.96,
  pressLarge: 0.98,
  enterModal: 0.96,
  enterMenu: 0.97,
  enterTooltip: 0.98,
  exitMenu: 0.99,
} as const;

/**
 * Dev-only multiplier for every JS-driven duration (1 | 2 | 5 | 10). Native pushes, sheets and the
 * keyboard are not affected; review mixed choreographies with Simulator Slow Animations too.
 */
export let MOTION_SCALE = 1;
// why: `ms` is a worklet, and the worklets plugin captures a module `let` by value when the module
// loads, so reassigning MOTION_SCALE never reached it (ms() stayed 1×). A captured object is read
// live on the JS thread (worklets copy it on the UI thread, where the scale is not needed).
const motionScale = { value: 1 };
export function setMotionScale(next: 1 | 2 | 5 | 10) {
  if (!__DEV__) return;
  MOTION_SCALE = next;
  motionScale.value = next;
}
/** Scale a duration by MOTION_SCALE (dev) — use for every JS-driven timing. */
export function ms(value: number): number {
  "worklet";
  return value * motionScale.value;
}

/**
 * Animation configs that always play, whatever the system Reduce Motion setting.
 *
 * Why: Reanimated's withTiming/withSpring default to `ReduceMotion.System`, which jumps straight to
 * the end value when iOS Reduce Motion is on. Every Sylo primitive already chooses its own calm twin
 * (a fade instead of a rise, a 150 ms settle instead of a spring), so the twin itself must play.
 * The root also mounts <ReducedMotionConfig mode={ReduceMotion.Never} /> (app/_layout.tsx), so a
 * config written without these helpers still plays; use them anyway so the intent is local.
 *
 *   x.set(withTiming(1, tween(duration.quick, 'out')))
 *   x.set(withSpring(0, spring('settle', { velocity })))
 */
export function tween(ms_: number, curve: keyof typeof ease = "out"): WithTimingConfig {
  "worklet";
  return { duration: ms(ms_), easing: ease[curve], reduceMotion: ReduceMotion.Never };
}
export function spring<T extends object = object>(name: SpringName, extra?: T): SpringToken & T & { reduceMotion: ReduceMotion } {
  "worklet";
  return { ...springs[name], ...(extra as T), reduceMotion: ReduceMotion.Never };
}
/**
 * A surface that slides on or off an edge (a sheet, a drawer) never overshoots: past its resting place it would lift off the screen's edge and show the page
 * behind it. `release` is for a thing a finger throws; this is the same spring held to its target, so a sheet comes to rest in one motion. Always pass the finger's `velocity`.
 */
export function surfaceSpring<T extends object = object>(name: "settle" | "glide" | "release", extra?: T) {
  "worklet";
  return spring(name, { ...(extra as T), overshootClamping: true });
}
/**
 * A gesture's release under Reduce Motion: settle-like, <= 150 ms, no overshoot, no
 * velocity carried. Use in place of `release`/`thrown` when `reduced` is true.
 */
export const calmRelease = { duration: 150, easing: Easing.bezier(...curves.out), reduceMotion: ReduceMotion.Never } as const;

/** Projection and rubber-band. */
export function project(velocity: number, decelerationRate = 0.998): number {
  "worklet";
  return ((velocity / 1000) * decelerationRate) / (1 - decelerationRate);
}
export { rubberband, unrubberband } from "./rubberband";
