/**
 * The crack stage machine: how taps and holding become cracks and then a hatch. Pure, and a worklet, so the UI
 * thread runs exactly what the tests check.
 *
 * One number carries it, `damage` (0..1). A tap moves it to the next stage's mark, so every tap shows a new
 * crack; holding adds to it continuously, 1.5 s from nothing to hatched. They mix freely and neither undoes the
 * other: letting go keeps every crack made. At 1 the egg hatches.
 *
 * Two twins: the full one (five taps; four cracked stages, then the hatch) and the calm one for Reduce Motion
 * (four taps; three cracked stages cross-fading, then the hatched creature): the same machine, a different count.
 */

export type Twin = "full" | "calm";

/** What each twin does. The calm one keeps the meaning (cracks, the hatch) and drops the travel. */
export const TWINS = {
  full: { taps: 5, fall: true, idle: true, tumble: true, tremble: true },
  calm: { taps: 4, fall: false, idle: false, tumble: false, tremble: false },
} as const satisfies Record<Twin, { taps: number; fall: boolean; idle: boolean; tumble: boolean; tremble: boolean }>;

/** Reduce Motion (the system's, or the app's dev override, both read by useReducedMotion) plays the calm twin. */
export function twinFor(reduceMotion: boolean): Twin {
  return reduceMotion ? "calm" : "full";
}

/** How long a hold takes from an unmarked egg to the hatch (ms). */
export const HOLD_MS = 1500;
/** A touch held this long is a hold, not a tap (ms). Holding counts from the touch, so nothing is lost. */
export const HOLD_AFTER = 200;

const EPS = 1e-6;

/** Cracked stages before the hatch: four, or three in the calm twin. */
export function stagesOf(twin: Twin): number {
  "worklet";
  return (twin === "calm" ? TWINS.calm.taps : TWINS.full.taps) - 1;
}

/** The stage (0 = unmarked … stagesOf(twin); a hatched egg reads as its last stage) at `damage`. */
export function stageOf(damage: number, twin: Twin): number {
  "worklet";
  const n = stagesOf(twin) + 1;
  return Math.min(n - 1, Math.max(0, Math.floor(damage * n + EPS)));
}

/** A tap: on to the next stage's mark (so each tap is one new crack), or the hatch. */
export function afterTap(damage: number, twin: Twin): number {
  "worklet";
  const n = stagesOf(twin) + 1;
  return Math.min(1, (Math.floor(damage * n + EPS) + 1) / n);
}

/** Holding for `ms` more. */
export function afterHold(damage: number, ms: number): number {
  "worklet";
  return Math.min(1, damage + Math.max(0, ms) / HOLD_MS);
}

export function hatched(damage: number): boolean {
  "worklet";
  return damage >= 1 - EPS;
}

/**
 * The haptic for reaching `stage` of `stages`: stronger with each one (a selection tick, a light tap, a rigid
 * tap, a medium thud), the last stage always the strongest. The hatch itself is `success`.
 */
export const STAGE_HAPTICS = ["select", "commit", "arm", "heavy"] as const;
export type StageHaptic = (typeof STAGE_HAPTICS)[number];

export function hapticFor(stage: number, stages: number): StageHaptic {
  "worklet";
  const top = STAGE_HAPTICS.length - 1;
  const i = top - (stages - stage);
  return STAGE_HAPTICS[Math.max(0, Math.min(top, i))];
}
