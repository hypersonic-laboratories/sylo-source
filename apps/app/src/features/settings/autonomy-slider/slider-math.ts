/**
 * The autonomy slider's arithmetic, as plain worklet functions (./AutonomySlider runs them on the UI thread; ./slider-math.test.ts runs
 * them in Node). One value drives the whole slider: `p`, where the thumb is in stops (0 Conservative, 1 Proactive, 2 Transcendence), past the
 * ends only by a rubber band.
 *
 *   detentOf(1.6)               → 2       the stop nearest the thumb (a haptic tick when it changes mid-drag)
 *   stopFromRelease(0.2, 3)     → 1       where a release lands: the throw projected, at most one stop past where the finger let go
 *   layerOpacities(1.5).deep    → 0.5     how lit each layer is at p
 *   pitchOf([62, 80, 70])       → 88      one row's height: the tallest row, never under 88 pt
 *   beamPhases([3600, 5900])    → [-…]    each beam's start, seeded (the same every time, never Math.random)
 */
// apart from design/motion (which needs Reanimated, so Node can't load it): the rubber band from its own module, the projection as motion's
import { rubberband } from "@/design/rubberband";

/** The stops: Conservative, Proactive, Transcendence. */
export const STOPS = 3;
const LAST = STOPS - 1;
/** A row is never shorter than this (the whole row is the target, and the thumb is the row). */
export const MIN_PITCH = 88;
/** How far past an end the thumb can be pulled, at most (pt): the card clips 4 pt out, so the give stays a hint. */
export const END_GIVE = 24;

/** How far a throw carries at `velocity` (per second), as design/motion's `project` (iOS's normal deceleration). */
function project(velocity: number, decelerationRate = 0.998): number {
  "worklet";
  return ((velocity / 1000) * decelerationRate) / (1 - decelerationRate);
}

const clamp = (v: number, lo: number, hi: number) => {
  "worklet";
  return Math.min(hi, Math.max(lo, v));
};
const unit = (v: number) => {
  "worklet";
  return clamp(v, 0, 1);
};

/** The stop nearest `p`: crossings at 0.5 and 1.5. */
export function detentOf(p: number): number {
  "worklet";
  return clamp(Math.round(p), 0, LAST);
}

/**
 * Where a release lands. `velocity` is the finger's, in stops per second (pt/s over the pitch); it is projected as a throw would carry it
 * (design/motion `project`, as the onboarding track does), rounded and kept on the track, and never more than one stop past the stop nearest
 * the finger at lift: a flick from Conservative lands on Proactive, never on Transcendence.
 */
export function stopFromRelease(p: number, velocity: number): number {
  "worklet";
  const at = detentOf(p);
  const thrown = clamp(Math.round(p + project(velocity)), 0, LAST);
  return clamp(thrown, at - 1, at + 1);
}

/** The thumb under a finger: `from` where it was grabbed, moved `dy` pt on rows `pitch` tall; past either end it gives, less the further it goes. */
export function followP(from: number, dy: number, pitch: number): number {
  "worklet";
  if (pitch <= 0) return from;
  const raw = from + dy / pitch;
  if (raw < 0) return -rubberband(-raw * pitch, END_GIVE) / pitch;
  if (raw > LAST) return LAST + rubberband((raw - LAST) * pitch, END_GIVE) / pitch;
  return raw;
}

export type LayerOpacities = {
  /** The half gradient (blue to violet) over the plain thumb: Proactive's fill. */
  half: number;
  /** The deep gradient over the half: Transcendence's fill. */
  deep: number;
  /** The plain thumb's own small shadow. */
  shadow: number;
  /** The blue glow, Proactive's. */
  blue: number;
  /** The violet glow (the CTA's), Transcendence's. */
  violet: number;
  /** The soft wash over the track. */
  wash: number;
  /** The accent rim round the track. */
  rim: number;
  /** The white words in the thumb (the dark ones are 1 − this): a narrow window, so mixed ink is a mid-drag moment only. */
  white: number;
  /** The streams of light down the gutters. */
  field: number;
};

/** How lit each layer is with the thumb at `p` (every one clamped: the rubber band past an end changes nothing). */
export function layerOpacities(p: number): LayerOpacities {
  "worklet";
  const toOne = unit(p);
  const toTwo = unit(p - 1);
  return {
    half: toOne,
    deep: toTwo,
    shadow: 1 - toOne,
    blue: p <= 1 ? toOne : 1 - toTwo,
    violet: toTwo,
    wash: 0.9 * toOne,
    rim: toOne,
    white: unit((p - 0.4) / 0.2),
    field: unit((p - 1.5) / 0.5),
  };
}

/** One row's height for all three: the tallest measured row, never under MIN_PITCH; 0 until every row has measured (nothing is placed before). */
export function pitchOf(heights: readonly (number | undefined)[]): number {
  if (heights.length < STOPS) return 0;
  let tallest = 0;
  for (let i = 0; i < STOPS; i++) {
    const h = heights[i];
    if (h === undefined || !(h > 0)) return 0;
    tallest = Math.max(tallest, h);
  }
  return Math.ceil(Math.max(MIN_PITCH, tallest));
}

/** Deterministic 0..1 from an index and a salt (no Math.random): the same show every time. */
export function seeded(i: number, salt: number): number {
  const s = Math.sin(i * 61.7 + salt * 197.3) * 43758.5453;
  return s - Math.floor(s);
}

/** Each beam's start as a negative delay (ms) into its own period, so every beam is already on its way when the field appears. */
export function beamPhases(periods: readonly number[], salt = 1): number[] {
  return periods.map((period, i) => -Math.round(seeded(i, salt) * period));
}
