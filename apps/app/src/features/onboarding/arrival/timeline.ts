/**
 * "Pod opens": the beat sheet. Every value on the stage is a reading of ONE clock
 * (ms since the script started, in design time; MOTION_SCALE stretches the real duration), plus a
 * `skip` value that pulls every reading to its end state (tap anywhere).
 *
 * One script: the intro after sign-in (<= 3.2 s to a tappable Next). Returning people never see it.
 */
import { Easing } from "react-native-reanimated";

import { curves } from "@/design";

export type Beat = { at: number; dur: number };

export type Script = {
  /** LogoMark facets part, Sylo Light spills from the seams (`sylo`). */
  logoOpen: Beat;
  /** The light core grows out of the seams… */
  coreIn: Beat;
  /** …and the logo dissolves into it (an exit: short). */
  logoOut: Beat;
  /** The sky blooms from that point: radial reveal, `out`. */
  skyBloom: Beat;
  /** The whole pod condenses out of the light: blur 24 -> 0, opacity, scale .96 -> 1. */
  condense: Beat;
  /** The core's light settles into the pod's own glow. */
  coreOut: Beat;
  /** Hand-off from the Skia poster to the live clip; the clip starts here (the wave). */
  play: number;
  /** `wake` haptic: the frame the paw first lifts (clip rest pose -> rise, see ArrivalHero). */
  wake: number;
  /** The pod glides from where the light was to its place in the composition. */
  rise: number;
  /** Headline focus-reveal (<= 400 ms, as RevealText). */
  headline: Beat;
  /** "Your AI, not theirs." */
  tagline: Beat;
  /** Deep CTA rises 6 pt + fades in (260 ms), then one shimmer pass. */
  cta: Beat;
  /** The sky dims to 40% and slows, so the copy and the CTA own the screen. */
  dim: Beat;
  /** The wave is over: the screen settles (the clip sits at rest). */
  idle: number;
  /** The clock stops here (everything settled). */
  end: number;
};

export const FIRST_RUN: Script = {
  logoOpen: { at: 0, dur: 700 },
  // why: the light starts once the facets have visibly parted (~1/3 in), so it reads as spilling out
  coreIn: { at: 250, dur: 750 },
  // why: 240 ms is ~60% of a 400 ms enter; it leaves while the core is brightest (hide the swap)
  logoOut: { at: 760, dur: 240 },
  skyBloom: { at: 700, dur: 900 },
  condense: { at: 1000, dur: 700 },
  coreOut: { at: 1250, dur: 650 },
  play: 1700,
  // why: the clip's paw starts lifting ~600 ms after its rest frame (after the blink); the tap lands on that frame
  wake: 2300,
  // why: starts while the pod is still sharpening so it has arrived (glide ≈ 600 ms) before the words
  rise: 1450,
  headline: { at: 2000, dur: 400 },
  tagline: { at: 2300, dur: 350 },
  cta: { at: 2800, dur: 260 },
  dim: { at: 2800, dur: 900 },
  // why: the first wave is over (~2 s into the clip): the greeting is done and the screen settles (the clip goes on looping)
  idle: 4500,
  end: 3800,
};

/** Sky gain over the script: the bloom pours out bright, settles to 1, then dims to 40%. */
export const SKY = { bloomGain: { dark: 2.1, light: 1.35 }, restGain: 1, dimGain: 0.4, dimSpeed: 0.5 } as const;

// Curve functions (the design's token curves, callable inside worklets).
export const outFn = Easing.bezierFn(...curves.out);
export const syloFn = Easing.bezierFn(...curves.sylo);

/** Progress 0..1 of a beat at clock `t`. */
export function seg(t: number, b: Beat): number {
  "worklet";
  if (b.dur <= 0) return t >= b.at ? 1 : 0;
  return Math.min(1, Math.max(0, (t - b.at) / b.dur));
}

/** Linear mix toward the end state as `skip` goes 0 -> 1. */
export function toEnd(value: number, end: number, skip: number): number {
  "worklet";
  return value + (end - value) * skip;
}
