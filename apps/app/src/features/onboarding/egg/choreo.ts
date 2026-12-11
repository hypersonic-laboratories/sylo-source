/**
 * The hatch's readings: where the creature is, how big, how stretched, and the bloom, at time h (s) after the
 * hatch began. Closed forms of one clock (as the Arrival's timeline is), so any moment can be drawn exactly: the
 * dev states freeze on them and the tests check them.
 */
import type { Twin } from "./machine";
import { springAt } from "./physics";
import { HATCH } from "./sim";

/** The creature's growth: a spring with a visible overshoot (the app's `pop` tier is 0.35 / 0.7; a touch looser here). */
export const POP = { response: 0.44, zeta: 0.58 } as const;
/** The anticipation: a small crouch before it jumps (s). */
export const DIP = 0.09;
/** The jump out of the shell: how long it's in the air (s) and how high it gets (× the egg's height). */
export const JUMP = { time: 0.42, height: 0.3 } as const;
/** It starts inside the shell at this size, standing where the egg stood. */
const START_SCALE = 0.56;
/** How much the crouch sinks it (pt) and shrinks it. */
const DIP_Y = 3;
const DIP_SCALE = 0.05;
/** Stretch in the air at full speed and the squash on landing (fractions): enough to read, never so much the art looks wrong. */
const STRETCH = 0.1;
const LAND = 0.09;

export type CreaturePose = { opacity: number; y: number; sx: number; sy: number };

const clamp01 = (v: number) => {
  "worklet";
  return Math.max(0, Math.min(1, v));
};

/**
 * The creature at h s after the hatch began, in an egg H pt tall: its opacity, its lift (pt, negative up) and its scale
 * about its feet. Inside the shell, small; a crouch; then a hop up out of the broken shell while it grows to its own
 * size with an overshoot, stretching as it rises and falls, and a squash as it lands, then still.
 */
export function creatureAt(h: number, twin: Twin, H: number): CreaturePose {
  "worklet";
  if (twin === "calm") {
    // the calm twin: it's simply there, faded in, while the egg fades out
    return { opacity: clamp01((h - HATCH.calm.emerge) / 0.3), y: 0, sx: 1, sy: 1 };
  }
  const c = h - HATCH.full.antic;
  if (c <= 0) return { opacity: 0, y: 0, sx: START_SCALE, sy: START_SCALE };
  const opacity = clamp01(c / 0.07);
  if (c < DIP) {
    const d = Math.sin((c / DIP) * (Math.PI / 2));
    const s = START_SCALE - DIP_SCALE * d;
    // crouching: a little wider and shorter as it gathers itself
    return { opacity, y: DIP_Y * d, sx: s * (1 + 0.05 * d), sy: s * (1 - 0.06 * d) };
  }
  const r = c - DIP;
  const base = START_SCALE - DIP_SCALE;
  const s = base + (1 - base) * springAt(r, POP.response, POP.zeta);
  const u = r / JUMP.time;
  if (u < 1) {
    // in the air: a parabola, stretched along its motion (most at take-off and touch-down, none at the top)
    const lift = -JUMP.height * H * 4 * u * (1 - u);
    const k = STRETCH * Math.abs(1 - 2 * u) ** 1.5;
    return { opacity, y: lift + DIP_Y * Math.max(0, 1 - u * 6), sx: s * (1 - k * 0.7), sy: s * (1 + k) };
  }
  // landed: one squash that springs back
  const l = r - JUMP.time;
  const q = LAND * Math.exp(-l / 0.07) * Math.cos((l * 2 * Math.PI) / 0.22);
  return { opacity, y: 0, sx: s * (1 + q), sy: s * (1 - q) };
}

/** The bloom in the creature's colour: its radius (× the egg's height) and opacity. It leaves a faint halo. */
export function bloomAt(h: number, twin: Twin): { radius: number; alpha: number } {
  "worklet";
  if (h < 0) return { radius: 0, alpha: 0 };
  if (twin === "calm") return { radius: 1.1, alpha: 0.12 * clamp01(h / 0.4) };
  const p = h - 0.1;
  if (p <= 0) return { radius: 0.45, alpha: 0 };
  const grow = 1 - (1 - clamp01(p / 0.7)) ** 3;
  const rise = clamp01(p / 0.12);
  const fall = clamp01((p - 0.12) / 1.3);
  const settle = 1 - (1 - fall) ** 2;
  return { radius: 0.45 + 1.35 * grow, alpha: rise * (0.6 - (0.6 - 0.12) * settle) };
}

/** The egg's opacity during a calm hatch (it fades as the creature fades in); the full twin breaks it instead. */
export function eggAlphaAt(h: number, twin: Twin): number {
  "worklet";
  if (h < 0) return 1;
  return twin === "calm" ? 1 - clamp01(h / 0.3) : 1;
}
