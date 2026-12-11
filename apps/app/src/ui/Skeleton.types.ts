/**
 * Skeleton: what both twins share (Skeleton.tsx draws the sweep with Reanimated and a
 * gradient per bone; Skeleton.web.tsx with one CSS animation). The API, the timing, the tones and
 * the bones' geometry live here, so a screen's bones are the same shapes on every platform.
 */
import { type ReactNode, useEffect, useState } from "react";
import type { DimensionValue } from "react-native";

import { duration } from "../design/motion";
import type { ViewStyleProp } from "../design/styles";
import { type TypeToken, typeScale } from "../design/typography";

import { BAND_STOPS, boneColors, pageBone, previewLoadingLabel, type SkeletonTone } from "./bones";

export { BAND_STOPS, boneColors, pageBone, previewLoadingLabel, type SkeletonTone };

export type SkeletonProps = {
  /** The content isn't there yet: its bones show (after `delay`), then the content crossfades in. */
  loading: boolean;
  /** The bones: the content's own layout, drawn in blocks, text lines, circles and cards. */
  bones: ReactNode;
  /** The content, when it's there. */
  children?: ReactNode;
  /**
   * What's loading, for screen readers ("Loading your day"): one progress element. Give it to one
   * skeleton per screen; the others' bones stay out of the way.
   */
  label?: string;
  /** ms before the bones show, so a quick load never flashes them (250). */
  delay?: number;
  /** The surface under the bones. */
  tone?: SkeletonTone;
  /**
   * How the bones go when they are taken away: `fade` (the default) plays their exit (SKELETON.leave); `cut` leaves no exit at all. A stand-in for a wait that a thread
   * replaces in one frame (features/chat/ThreadWait.tsx) cuts: an exit is a clone of the bones, drawn again for its length over what has taken their place.
   */
  exit?: "fade" | "cut";
  style?: ViewStyleProp;
};

/** A block: an image, a chip, a button, a mark. */
export type SkeletonBlockProps = { width?: DimensionValue; height: number; radius?: number; style?: ViewStyleProp };

/** Text lines at a type token's metrics (a line box per line, the bar inside it), so the words land where the bars were. */
export type SkeletonTextProps = {
  variant?: TypeToken;
  /** How many lines (default 1). */
  lines?: number;
  /** Each line's width; the last one repeats (default: full lines, the last at 62%). */
  widths?: DimensionValue[];
  /** The token's cap on Dynamic Type, as the real Text has it (default: the token's own). */
  maxFontSizeMultiplier?: number;
  style?: ViewStyleProp;
};

/** A circle: an avatar, a letter disc, a mark. */
export type SkeletonCircleProps = { size: number; style?: ViewStyleProp };

/** A card's surface (radius, rim and shadow as the real card), its bones a step up from it. */
export type SkeletonCardProps = { children?: ReactNode; radius?: number; padding?: number; style?: ViewStyleProp };

/** Timing, from the motion tokens. */
export const SKELETON = {
  /** Before the bones show. */
  delay: 250,
  /** One pass of the light across the window: at least 1.6 s, at most 2.4 s (passPeriod). */
  pass: 1600,
  passMax: 2400,
  /** The light's speed across a wide window (pt/s), so a desktop page isn't crossed in a flash. */
  speed: 900,
  /** The bones arrive after the delay: a fade, not a pop. */
  show: duration.quick,
  /** The content crossfades in over the bones (400). */
  reveal: duration.slow,
  /** The bones leave under it (exits ~60% of the enter). */
  leave: duration.fast,
  /** Reduce Motion: both ways a short crossfade (≤ 200). */
  calm: duration.quick,
} as const;

/** The light's width for a window this wide (soft and wide, as the reference's band). */
export function bandWidth(windowWidth: number): number {
  return Math.round(Math.min(480, Math.max(180, windowWidth * 0.45)));
}

/**
 * One pass, from wholly off the leading edge to wholly off the trailing one, at a steady speed
 * (loops are linear): 1.6 s on a phone, up to 2.4 s across a desktop window.
 */
export function passPeriod(windowWidth: number): number {
  const travel = windowWidth + 2 * bandWidth(windowWidth);
  return Math.round(Math.min(SKELETON.passMax, Math.max(SKELETON.pass, (travel / SKELETON.speed) * 1000)));
}

/**
 * A text line's box and bar at a token and text size: the box is the line's own height (so a bone
 * column is as tall as its words), the bar sits in its middle, about the height of a lowercase word.
 */
export function lineMetrics(variant: TypeToken, fontScale: number, cap?: number): { box: number; bar: number; scale: number } {
  const t = typeScale[variant];
  const limit = cap ?? t.maxFontSizeMultiplier;
  const s = limit ? Math.min(fontScale, limit) : fontScale;
  return { box: Math.round(t.lineHeight * s), bar: Math.max(6, Math.round(t.fontSize * 0.62 * s)), scale: s };
}

/**
 * The widths of `lines` lines at 1×: full lines, the last shorter (a paragraph's last line rarely
 * fills). Larger text (`scale`, the token's own Dynamic Type scale) wraps the same words over more
 * lines, so the bones grow as the words would: lines given in % spread their total over
 * ⌈total × scale⌉ full lines; a fixed width (a label) grows with the text, up to the line.
 */
export function lineWidths(lines: number, widths?: DimensionValue[], scale = 1): DimensionValue[] {
  const base = widths?.length
    ? Array.from({ length: lines }, (_, i) => widths[Math.min(i, widths.length - 1)])
    : Array.from({ length: lines }, (_, i): DimensionValue => (lines > 1 && i === lines - 1 ? "62%" : "100%"));
  if (scale <= 1.05) return base;
  const percents = base.map((w) => (typeof w === "string" && w.endsWith("%") ? parseFloat(w) / 100 : NaN));
  if (percents.every((f) => !Number.isNaN(f))) {
    const total = percents.reduce((a, b) => a + b, 0) * scale;
    const n = Math.max(1, Math.ceil(total - 0.02));
    const last = Math.min(1, Math.max(0.3, total - (n - 1)));
    return Array.from({ length: n }, (_, i): DimensionValue => (i < n - 1 ? "100%" : `${Math.round(last * 100)}%`));
  }
  return base.map((w) => (typeof w === "number" ? Math.round(w * scale) : w));
}

/**
 * Where a skeleton stands: `content` (nothing to wait for), `wait` (loading, the bones laid out but
 * unseen for `delay`), `bones` (shown, the light passing), `arrived` (the content came in over the
 * bones: it crossfades). A load faster than the delay goes from `wait` to `content` and shows nothing
 * but the content (never a flash of bones). With no delay (0) a skeleton opens on `bones`: its first frame already shows them (a screen that always has something to wait for).
 */
export type SkeletonPhase = "content" | "wait" | "bones" | "arrived";

export function useSkeletonPhase(loading: boolean, delay: number): SkeletonPhase {
  const [phase, setPhase] = useState<SkeletonPhase>(loading ? (delay <= 0 ? "bones" : "wait") : "content");
  // a change of `loading` moves the phase in the same render (React's state-from-props pattern)
  if (loading && (phase === "content" || phase === "arrived")) setPhase("wait");
  if (!loading && phase === "wait") setPhase("content");
  if (!loading && phase === "bones") setPhase("arrived");
  useEffect(() => {
    if (phase !== "wait") return;
    const t = setTimeout(() => setPhase("bones"), delay);
    return () => clearTimeout(t);
  }, [phase, delay]);
  return phase;
}
