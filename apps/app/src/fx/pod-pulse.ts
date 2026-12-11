/**
 * PodPulse's shared part: the glyph's types, the maths of what each dot wants in each state, and which states need a frame clock at all.
 * PodPulse.native.tsx draws it as ONE Skia picture; PodPulse.web.tsx as 25 dots (the browser composites those for free).
 */
import type { ColorValue } from "react-native";

import { type PodState, usePresence } from "@/presence";

export type PodPulseState = PodState | "offline";

export type PodPulseProps = {
  /** Width and height of the glyph (pt). Default 15. */
  size?: number;
  /** The state to show. Default: the presence store (offline beats the pod; sealed beats offline). */
  state?: PodPulseState;
  /** Animate (subject to the ambient gate). False holds a still frame: another loop owns the screen. */
  moving?: boolean;
  /** Dot ink. Default `text.primary`. */
  color?: ColorValue;
};

export const N = 5;
export const C = (N - 1) / 2;
const MAX_D = Math.hypot(C, C);
/** Each dot's distance from the centre, 0 (centre) … 1 (corner). */
export const D = Array.from({ length: N * N }, (_, i) => Math.hypot((i % N) - C, Math.floor(i / N) - C) / MAX_D);
export const XY = Array.from({ length: N * N }, (_, i) => [(i % N) - C, Math.floor(i / N) - C] as const);
export const CENTRE = (N * N - 1) / 2;
export const DIM = 0.16;
/** A still frame's crossfade (ms): the calm twin's ≤ 200 ms. */
export const STILL_FADE = 200;
/** The sealed heartbeat: one beat (ms) every `BEAT_EVERY` ms. */
export const BEAT_MS = 600;
export const BEAT_EVERY = 4000;
/** The sealing iris is done at 0.45 s; the dots then ease the last of the way for about as long again, and the clock rests. */
export const SEALING_REST = 0.9;

/** State codes for the worklet. */
export const CODE: Record<PodPulseState, number> = { awake: 0, working: 1, sealing: 2, sealed: 3, unsealing: 4, offline: 5, unreachable: 6 };

/** What each dot wants at time `t` (s) in state `code`, `since` seconds after entering it. */
export function targets(code: number, t: number, since: number, out: number[]) {
  "worklet";
  for (let i = 0; i < N * N; i++) {
    const d = D[i];
    let v = DIM;
    if (code === 0) v = 0.62 + 0.12 * Math.sin(t * 1.05 - d * 2.4);
    else if (code === 1) {
      // three gaussian orbiters, radii in grid units (the grid's radius is C)
      let heat = 0;
      const R = [0.62, 0.4, 0.8];
      const W = [2.2, -1.7, 1.15];
      const P = [0, 2.1, 4.2];
      for (let k = 0; k < 3; k++) {
        const a = t * W[k] + P[k];
        const ox = Math.cos(a) * R[k] * C;
        const oy = Math.sin(a) * R[k] * C;
        const dx = XY[i][0] - ox;
        const dy = XY[i][1] - oy;
        heat += Math.exp(-(dx * dx + dy * dy) / 0.9);
      }
      v = 0.2 + 0.75 * Math.min(1, heat);
    } else if (code === 2) {
      // the iris closes from the rim inward over 450 ms
      const s = Math.min(1, since / 0.45);
      v = d >= 1 - s ? DIM : 0.62;
    } else if (code === 3) {
      // a heartbeat in the centre every 4 s: up and down in 600 ms
      if (i === CENTRE) {
        const u = (t % 4) / 0.6;
        v = u < 1 ? DIM + 0.62 * Math.sin(Math.PI * u) : DIM;
      }
    } else if (code === 4) {
      // the iris opens from the centre over 300 ms
      const s = Math.min(1, since / 0.3);
      v = d <= s ? 0.62 : DIM;
    } else if (code === 5) v = i === CENTRE ? 0.42 : 0.2;
    else if (code === 6) v = i === CENTRE ? 1 : DIM;
    out[i] = v;
  }
}

/**
 * How a state is kept alive, by its code:
 * - `loop`: a frame clock at ~30 fps (the orbiters, an iris opening into the breathe; the closing iris for under a second), the breathe at 10.
 * - `beat`: no clock; a short timer-scheduled animation every 4 s (sealed's heartbeat).
 * - `still`: nothing runs (offline, unreachable, and the awake breathe in a glyph too small to show it): a crossfade to the frame and no more.
 */
export type PodKeeping = "loop" | "beat" | "still";

/**
 * The smallest glyph (pt) whose awake breathe is drawn. The breathe moves a dot's light by about 12% over six seconds: on the 12 to 16 pt glyph a
 * Settings row or a header carries, that is not a thing a person sees move, yet each 10 a second tick recomposited the whole window, off screen too
 * (a Settings page with the Pod row scrolled out of view still drew 10 frames a second). Small, the awake glyph is the still frame; the states that
 * say something (working, sealing, sealed's beat) keep their motion at any size.
 */
export const BREATHE_FROM = 24;

export function keeping(code: number, size: number = BREATHE_FROM): PodKeeping {
  if (code === CODE.sealed) return "beat";
  if (code === CODE.offline || code === CODE.unreachable) return "still";
  if (code === CODE.awake && size < BREATHE_FROM) return "still";
  return "loop";
}

/** The centre dot's extra light at beat position `u` (0 … 1 over BEAT_MS): the same half sine the clocked heartbeat drew. */
export function beatLift(u: number): number {
  "worklet";
  return u > 0 && u < 1 ? 0.62 * Math.sin(Math.PI * u) : 0;
}

/**
 * How often a clocked state draws (ticks a second). Each tick redraws the glyph and, on a phone, recomposites the window it sits in (a Skia view is a
 * TextureView), so a state draws no faster than its motion needs: the breathe moves a dot's light by at most 0.126 a second, which at 10 a second is a step
 * under 1/64, too small to see on a dot a few points wide (the test reads the maths); 30 a second made Settings, which carries one, redraw its whole window
 * 30 times a second. The orbiters and the irises move fast and keep ~30.
 */
export function tickHz(code: number): number {
  "worklet";
  return code === CODE.awake ? 10 : 32;
}

/** The still frame a state rests in (sealing and unsealing hold their end frame; the breathe rests at t = 0, the orbiters parked). */
export function stillFrame(code: number): number[] {
  const still: number[] = new Array(N * N);
  targets(code === CODE.sealing ? CODE.sealed : code === CODE.unsealing ? CODE.awake : code, code === CODE.working ? 0.6 : 0, 1, still);
  if (code === CODE.sealed || code === CODE.sealing) still[CENTRE] = DIM;
  return still;
}

/** The presence store's state, as the glyph shows it (sealed beats offline). */
export function usePodPulseState(): PodPulseState {
  const pod = usePresence((s) => s.snapshot.podState);
  const offline = usePresence((s) => s.snapshot.isOffline);
  if (pod === "sealed" || pod === "sealing") return pod;
  if (offline) return "offline";
  return pod;
}
