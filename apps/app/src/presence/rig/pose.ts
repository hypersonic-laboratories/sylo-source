/**
 * The rig's poses: what every part of an avatar does in each state, as numbers, at time `t` (s).
 * A worklet, so the frame clock reads it on the UI thread; Avatar blends the last state's pose into
 * the next over a beat, so a change of state moves, never cuts.
 *
 *   const p = poseOf(STATE.thinking, t);   // p[ARM_R] = the right arm's angle (deg), …
 *
 * Angles are degrees, clockwise; distances are the rig's 200-unit box. Arms hang straight down at 0:
 * the right arm reaches its chin at about +120, waves at about −150; the left arm mirrors (negated).
 */

export const STATES = ["idle", "thinking", "working", "wave", "happy", "needsYou", "sleeping", "guard", "offline", "phone", "phoneTalk", "covering"] as const;
export type AvatarState = (typeof STATES)[number];
/** A state's index (shared values carry numbers). */
export const STATE: Record<AvatarState, number> = Object.fromEntries(STATES.map((s, i) => [s, i])) as Record<AvatarState, number>;

/** The pose's channels. */
export const ARM_L = 0;
export const ARM_R = 1;
export const HEAD_TILT = 2;
/** The face's shift as the head turns (a 3D-ish turn: features slide, the head narrows a little). */
export const HEAD_TURN = 3;
export const LEAN = 4;
export const HOP = 5;
export const BREATH = 6;
export const LOOK_X = 7;
export const LOOK_Y = 8;
/** 1 open, 0 shut (asleep). Blinks come on top (Avatar). */
export const EYES = 9;
export const LAPTOP = 10;
export const THINK = 11;
export const ZZZ = 12;
export const SPARKLE = 13;
export const ALERT = 14;
/** 1: happy eyes (closed arcs) and an open smile. */
export const JOY = 15;
export const EARS = 16;
export const TAIL = 17;
/** The body's turn in depth (deg, rotateY). */
export const TURN_3D = 18;
/** The screen's glow on the face while it types. */
export const GLOW = 19;
/** The handset at its ear (a call; no state uses it now: calls wear the headset). */
export const PHONE = 20;
/** 1: talking (the mouth moves; Avatar times the syllables). */
export const TALK = 21;
/**
 * 0 facing you, 1 turned to its own work: the whole body in a three-quarter view to the right (body,
 * face, arms and laptop together). The plush rig draws it; the drawn rig keeps its smaller turn.
 */
export const SIDE = 22;
/** The headset: a band over the head, an ear cup, a boom mic at the mouth (calls, and work). */
export const HEADSET = 23;
export const CHANNELS = 24;

const TAU = Math.PI * 2;

/** A smooth 0 → 1 → 0 bump at phase `x` of a cycle (0..1), peaking at `at`, `w` wide. */
function bump(x: number, at: number, w: number): number {
  "worklet";
  const d = Math.abs(x - at);
  return d >= w ? 0 : 0.5 + 0.5 * Math.cos((d / w) * Math.PI);
}

/** The pose of state `s` at time `t` (s). `still`: the state's resting pose (Reduce Motion, a still). */
export function poseOf(s: number, t: number, still: boolean): number[] {
  "worklet";
  const p = new Array<number>(CHANNELS).fill(0);
  p[EYES] = 1;
  const T = still ? 0 : t;
  // what every awake state shares: a breath, a little sway, the ears and tail alive
  const breath = Math.sin((T / 3.6) * TAU);
  p[BREATH] = 0.018 * breath;
  p[LEAN] = 1.6 * Math.sin((T / 7.2) * TAU);
  p[EARS] = 3 * Math.sin((T / 2.8) * TAU);
  p[TAIL] = 8 * Math.sin((T / 2.2) * TAU);
  p[ARM_L] = -12 + 2 * breath;
  p[ARM_R] = 12 - 2 * breath;

  switch (s) {
    case 0: {
      // idle: looks round now and then, turning its head and body a little in depth
      const c = (T % 9) / 9;
      const glance = bump(c, 0.3, 0.12) - bump(c, 0.72, 0.12);
      p[HEAD_TURN] = 5 * glance;
      p[LOOK_X] = 3.2 * glance;
      p[TURN_3D] = 10 * glance;
      p[HEAD_TILT] = 3 * Math.sin((T / 5.4) * TAU);
      // paws held together on its belly, as the plush sits
      p[ARM_L] = -46 + 2 * breath;
      p[ARM_R] = 46 - 2 * breath;
      break;
    }
    case 1: {
      // thinking: a paw at its chin, eyes up and away, head tipped, the bubbles rising
      p[ARM_R] = 118 + 4 * Math.sin((T / 0.9) * TAU) * (Math.sin((T / 4) * TAU) > 0.4 ? 1 : 0.2);
      p[HEAD_TILT] = -7 + 1.5 * Math.sin((T / 3) * TAU);
      p[LOOK_X] = 3.4;
      p[LOOK_Y] = -3.6;
      p[HEAD_TURN] = 3;
      p[TURN_3D] = 7 + 3 * Math.sin((T / 4.8) * TAU);
      p[THINK] = 1;
      break;
    }
    case 2: {
      // working: turned to its laptop (a 3/4 view of the whole body, the founder), headset on, paws
      // typing in turn, eyes on the screen, talking into its mic, a little bob
      const k = Math.sin((T / 0.32) * TAU);
      const pause = Math.sin((T / 3.1) * TAU) > 0.75 ? 0.15 : 1;
      p[ARM_L] = -64 + 6 * k * pause;
      p[ARM_R] = 64 + 6 * k * pause;
      p[TURN_3D] = 27 + 2 * Math.sin((T / 4.6) * TAU);
      p[HEAD_TURN] = 8;
      p[HEAD_TILT] = 3;
      p[LOOK_Y] = 3.2;
      p[LOOK_X] = 2.4 + 1.2 * Math.sin((T / 1.9) * TAU);
      p[HOP] = 0.8 * Math.abs(Math.sin((T / 0.64) * TAU)) * pause;
      p[LAPTOP] = 1;
      p[GLOW] = 0.75 + 0.25 * Math.sin((T / 1.3) * TAU);
      p[SIDE] = 1;
      p[HEADSET] = 1;
      p[TALK] = 1;
      break;
    }
    case 3: {
      // wave: the right paw up, waving, a big smile
      p[ARM_R] = -148 + 18 * Math.sin((T / 0.55) * TAU);
      p[HEAD_TILT] = 5 * Math.sin((T / 1.1) * TAU);
      p[TURN_3D] = 6;
      p[JOY] = 1;
      p[LEAN] = 3 * Math.sin((T / 1.1) * TAU);
      break;
    }
    case 4: {
      // happy: hops with both paws up, sparkles round it
      const c = (T % 1.4) / 1.4;
      const up = Math.sin(Math.min(1, c / 0.55) * Math.PI);
      p[HOP] = -9 * up;
      p[BREATH] = 0.035 * (up - 0.3);
      // both paws up and out (a cheer), never across its face
      p[ARM_L] = 142 - 16 * up;
      p[ARM_R] = -142 + 16 * up;
      p[JOY] = 1;
      p[SPARKLE] = 1;
      p[TURN_3D] = 14 * Math.sin((T / 2.8) * TAU);
      break;
    }
    case 5: {
      // needs you: leans in, eyes wide, one paw raised, the little alert bubble bobbing
      p[LEAN] = 0;
      p[ARM_R] = -112 + 8 * Math.sin((T / 0.9) * TAU);
      p[HEAD_TILT] = 6;
      p[HOP] = -2.5 * Math.abs(Math.sin((T / 1.2) * TAU));
      p[ALERT] = 1;
      p[LOOK_Y] = 1;
      break;
    }
    case 6: {
      // sleeping: eyes shut, head down, a slower breath, the z's drifting up
      p[EYES] = 0;
      p[BREATH] = 0.03 * Math.sin((T / 5) * TAU);
      p[HEAD_TILT] = 9;
      p[LEAN] = 2;
      p[ARM_L] = -26;
      p[ARM_R] = 26;
      p[ZZZ] = 1;
      p[EARS] = 0;
      p[TAIL] = 3 * Math.sin((T / 5) * TAU);
      break;
    }
    case 7: {
      // guard (a money approval waits): still, paws together, never moving toward Allow
      for (let i = 0; i < CHANNELS; i++) p[i] = 0;
      p[EYES] = 1;
      p[ARM_L] = -30;
      p[ARM_R] = 30;
      break;
    }
    case 8: {
      // offline: still
      for (let i = 0; i < CHANNELS; i++) p[i] = 0;
      p[EYES] = 1;
      p[ARM_L] = -10;
      p[ARM_R] = 10;
      break;
    }
    case 9: {
      // on a call, listening: headset on, a paw pressing the ear cup, head tipped onto it, eyes off to
      // the side, a nod now and then
      const nod = bump((T % 3.4) / 3.4, 0.5, 0.08);
      p[ARM_R] = -150 + 2 * breath;
      p[HEAD_TILT] = 8 + 1.2 * Math.sin((T / 4.2) * TAU);
      p[LOOK_X] = -2.6;
      p[LOOK_Y] = 1.2 + 1.8 * nod;
      p[HOP] = 1.2 * nod;
      p[HEAD_TURN] = -2;
      p[HEADSET] = 1;
      break;
    }
    case 10: {
      // on a call, talking into the mic: headset on, mouth going, both paws explaining
      p[ARM_R] = 52 + 12 * Math.sin((T / 1.7) * TAU + 1.3);
      p[ARM_L] = -58 + 14 * Math.sin((T / 1.5) * TAU);
      p[HEAD_TILT] = 6 + 2 * Math.sin((T / 1.3) * TAU);
      p[LOOK_Y] = 0.6;
      p[HEADSET] = 1;
      p[TALK] = 1;
      break;
    }
    case 11: {
      // covering its eyes (you're typing something private): both paws up over its eyes, eyes shut behind them, a small shy
      // smile, the head tipped a little; now and then the right paw dips for a quick peek (the eyes open for it) and covers again
      const c = (T % 6) / 6;
      const peek = bump(c, 0.55, 0.09);
      p[ARM_L] = -160 + 1.5 * breath;
      p[ARM_R] = 160 - 1.5 * breath - 22 * peek;
      p[EYES] = peek > 0.5 ? 1 : 0;
      p[HEAD_TILT] = 4 + 1.5 * Math.sin((T / 4.4) * TAU) - 3 * peek;
      p[LEAN] = 0.8 * Math.sin((T / 7.2) * TAU);
      p[EARS] = -3 + 1.5 * Math.sin((T / 2.8) * TAU);
      break;
    }
  }
  return p;
}

/** Blend two poses (k = 0 → a, 1 → b). */
export function mixPose(a: number[], b: number[], k: number): number[] {
  "worklet";
  const out = new Array<number>(CHANNELS);
  for (let i = 0; i < CHANNELS; i++) out[i] = a[i] + (b[i] - a[i]) * k;
  return out;
}
