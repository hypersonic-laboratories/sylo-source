/**
 * The plush bot's life: a small rig advanced on the UI thread (worklets), one frame at a time.
 *
 *   const sim = makeSim(seed)             // the state that persists between frames
 *   step(sim, dt, 'working', poked)       // advance it (mutates sim)
 *   const pose = poseOf(sim)              // what the renderer draws
 *
 * The pose: a turn (yaw), a tilt (pitch), a roll, a hop (y), a squash (sx, sy), a spin (a whole turn,
 * for a flip), and the face: eyes open, glancing (gx, gy), happy (^ ^), asleep, wide; a smile; a mouth
 * that talks.
 *
 * Every state sets targets and runs its own events:
 *   idle      looks to one corner, stays a few seconds, swings across to the other; blinks; now and then
 *             a jump with a full turn in the air
 *   working   hops, every third a flip; smiling, the odd laugh (eyes ^ ^)
 *   sleeping  head down, eyes shut, slow breaths, the odd nod
 *   thinking  looks up and to the side, eyes narrowed, a slow sway; switches side now and then
 *   happy     small quick hops, eyes ^ ^, a big smile
 *   talking   faces you, the mouth going in syllables and phrases, a small bob with them
 *   needsYou  leans in, eyes wide, a little bounce every so often
 * A state change eases every channel from where it is to the new targets, so nothing ever snaps. A poke
 * (a tap) makes it jump and turn right round from any state.
 */

export type PlushState = "idle" | "working" | "sleeping" | "thinking" | "happy" | "talking" | "needsYou";

export type Pose = {
  yaw: number;
  pitch: number;
  roll: number;
  y: number;
  sx: number;
  sy: number;
  spin: number;
  open: number;
  gx: number;
  gy: number;
  happy: number;
  sleep: number;
  wide: number;
  smile: number;
  talk: number;
};

type Jump = { at: number; height: number; flip: boolean; crouch: number; air: number };

export type Sim = {
  t: number;
  seed: number;
  // eased channels
  yaw: number;
  pitch: number;
  roll: number;
  open: number;
  gx: number;
  gy: number;
  happy: number;
  sleep: number;
  wide: number;
  smile: number;
  talk: number;
  lift: number;
  // the look: where it's going and the timed move there
  look: { from: [number, number]; to: [number, number]; at: number; dur: number; next: number; side: number };
  blink: { at: number; next: number };
  jump: Jump | null;
  nextJump: number;
  hop: { phase: number; count: number };
  laugh: number;
  nod: number;
  pokes: number;
  /** The state last frame: a change starts the new look from where the head is. */
  was: PlushState;
};

const TAU = Math.PI * 2;
const AIR = 0.68;
const CROUCH = 0.14;
const LAND = 0.5;

function rand(sim: Sim): number {
  "worklet";
  sim.seed = (sim.seed * 16807) % 2147483647;
  return (sim.seed - 1) / 2147483646;
}

export function makeSim(seed: number): Sim {
  "worklet";
  const s = Math.max(1, Math.floor(seed) % 2147483646);
  return {
    t: 0,
    seed: s,
    yaw: 0,
    pitch: 0,
    roll: 0,
    open: 1,
    gx: 0,
    gy: 0,
    happy: 0,
    sleep: 0,
    wide: 0,
    smile: 0,
    talk: 0,
    lift: 0,
    look: { from: [0, 0], to: [0, 0], at: 0, dur: 0.8, next: 0.6, side: 1 },
    blink: { at: -1, next: 1.6 },
    jump: null,
    nextJump: 3 + (s % 7),
    hop: { phase: 0, count: 0 },
    laugh: -10,
    nod: 4,
    pokes: 0,
    was: "idle",
  };
}

const easeInOut = (x: number) => {
  "worklet";
  return x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2;
};
const approach = (v: number, to: number, rate: number, dt: number) => {
  "worklet";
  return v + (to - v) * (1 - Math.exp(-rate * dt));
};

/** The landing's squash, 0 → peak → a small overshoot → 0, over the landing's time (p: 0–1). */
function landSquash(p: number): number {
  "worklet";
  if (p <= 0 || p >= 1) return 0;
  const peak = 0.26;
  if (p < peak) return Math.sin((p / peak) * (Math.PI / 2));
  const q = (p - peak) / (1 - peak);
  return Math.exp(-q * 5.2) * Math.cos(q * 9.5);
}

function startJump(sim: Sim, height: number, flip: boolean) {
  "worklet";
  if (sim.jump) return;
  sim.jump = { at: sim.t, height, flip, crouch: CROUCH, air: AIR };
}

/** The look: a timed glide from where the head points to a new target (a soft start and finish). */
function lookTo(sim: Sim, yaw: number, pitch: number, dur: number) {
  "worklet";
  sim.look.from = [sim.yaw, sim.pitch];
  sim.look.to = [yaw, pitch];
  sim.look.at = sim.t;
  sim.look.dur = dur;
}

export function step(sim: Sim, dt: number, state: PlushState, pokes: number) {
  "worklet";
  sim.t += dt;
  const t = sim.t;

  // a tap: jump and turn right round, in any state
  if (pokes !== sim.pokes) {
    sim.pokes = pokes;
    sim.jump = null;
    startJump(sim, 24, true);
  }

  // targets per state
  let yawT = 0;
  let pitchT = 0;
  let rollT = 0;
  let openT = 1;
  let happyT = 0;
  let sleepT = 0;
  let wideT = 0;
  let smileT = 0;
  let talkT = 0;
  let gyT = 0;
  let liftT = 0;
  const lookAround = state === "idle" || state === "thinking" || state === "talking";
  if (state !== sim.was) {
    sim.was = state;
    sim.look.next = t;
    sim.hop.count = 0;
    // each bot starts its own rhythm: a roster never hops (or jumps) in unison
    sim.nextJump = t + (state === "idle" ? 3 + rand(sim) * 6 : rand(sim) * 0.7);
  }

  if (lookAround && t >= sim.look.next) {
    // idle: corner to corner; thinking: up and to one side; talking: a small turn toward you
    sim.look.side = -sim.look.side;
    if (state === "idle") lookTo(sim, sim.look.side * (0.38 + rand(sim) * 0.14), (rand(sim) - 0.6) * 0.32, 0.75 + rand(sim) * 0.25);
    else if (state === "thinking") lookTo(sim, sim.look.side * 0.3, -0.24 - rand(sim) * 0.06, 1.1);
    else lookTo(sim, sim.look.side * (0.08 + rand(sim) * 0.08), (rand(sim) - 0.5) * 0.08, 0.7);
    sim.look.next = t + (state === "idle" ? 2.2 + rand(sim) * 2.4 : state === "thinking" ? 3.5 + rand(sim) * 2.5 : 1.6 + rand(sim) * 1.4);
  }
  if (lookAround) {
    const p = Math.min(1, (t - sim.look.at) / sim.look.dur);
    const e = easeInOut(p);
    yawT = sim.look.from[0] + (sim.look.to[0] - sim.look.from[0]) * e;
    pitchT = sim.look.from[1] + (sim.look.to[1] - sim.look.from[1]) * e;
  }

  switch (state) {
    case "idle":
      if (t >= sim.nextJump) {
        startJump(sim, 26, true);
        sim.nextJump = t + 6 + rand(sim) * 6;
      }
      break;
    case "working": {
      smileT = 1;
      yawT = 0.1 * Math.sin(t * 1.3);
      pitchT = -0.04;
      // hop on a beat; every third hop a flip
      if (!sim.jump && t >= sim.nextJump) {
        sim.hop.count++;
        startJump(sim, sim.hop.count % 3 === 0 ? 24 : 9, sim.hop.count % 3 === 0);
      }
      if (t - sim.laugh > 4.5 + rand(sim) * 3) sim.laugh = t;
      if (t - sim.laugh < 0.7) happyT = 1;
      break;
    }
    case "sleeping": {
      sleepT = 1;
      openT = 0;
      pitchT = 0.3;
      rollT = 0.05;
      liftT = 3;
      // the nod plays over the 1.2 s before `nod` (poseOf), then the next is set
      if (t >= sim.nod) sim.nod = t + 6 + rand(sim) * 4;
      break;
    }
    case "thinking":
      openT = 0.8;
      gyT = -1;
      rollT = 0.035 * Math.sin(t * 0.9);
      smileT = 0;
      break;
    case "happy":
      happyT = 1;
      smileT = 1.2;
      if (!sim.jump && t >= sim.nextJump) startJump(sim, 7, false);
      break;
    case "talking": {
      smileT = 0.3;
      // syllables, gathered into phrases with a breath between
      const syl = Math.abs(Math.sin(t * Math.PI * 4.6));
      const phrase = Math.sin(t * 1.9) > -0.45 ? 1 : 0;
      talkT = 0.25 + 0.75 * syl * phrase;
      liftT = -1.2 * syl * phrase;
      break;
    }
    case "needsYou":
      wideT = 1;
      pitchT = 0.1;
      if (t >= sim.nextJump) {
        startJump(sim, 5, false);
        sim.nextJump = t + 1.3 + rand(sim) * 0.6;
      }
      break;
  }

  // blinks (awake)
  if (state !== "sleeping") {
    if (t >= sim.blink.next) {
      sim.blink.at = t;
      sim.blink.next = t + 2.2 + rand(sim) * 3 - (rand(sim) < 0.18 ? 1.8 : 0);
    }
    const b = (t - sim.blink.at) / 0.16;
    if (b >= 0 && b <= 1) openT *= 1 - Math.sin(b * Math.PI) * 0.95;
  }

  // ease every channel toward its target (quick for the eyes, softer for the body)
  sim.yaw = lookAround ? yawT : approach(sim.yaw, yawT, 4, dt);
  sim.pitch = lookAround ? pitchT : approach(sim.pitch, pitchT, 3.5, dt);
  sim.roll = approach(sim.roll, rollT, 3, dt);
  sim.open = approach(sim.open, openT, 30, dt);
  sim.happy = approach(sim.happy, happyT, 10, dt);
  sim.sleep = approach(sim.sleep, sleepT, 3, dt);
  sim.wide = approach(sim.wide, wideT, 6, dt);
  sim.smile = approach(sim.smile, smileT, 6, dt);
  sim.talk = approach(sim.talk, talkT, 22, dt);
  sim.gy = approach(sim.gy, gyT, 5, dt);
  sim.gx = approach(sim.gx, Math.max(-1, Math.min(1, sim.yaw * 2.2)), 8, dt);
  sim.lift = approach(sim.lift, liftT, 8, dt);

  // a jump that has run its course ends
  if (sim.jump && t - sim.jump.at > sim.jump.crouch + sim.jump.air + LAND) sim.jump = null;
}

export function poseOf(sim: Sim, state: PlushState): Pose {
  "worklet";
  const t = sim.t;
  let y = sim.lift;
  let squash = 0;
  let spin = 0;
  const j = sim.jump;
  if (j) {
    const k = t - j.at;
    const big = j.height > 15;
    const sq = big ? 0.17 : 0.1;
    if (k < j.crouch) {
      squash = sq * Math.sin((k / j.crouch) * (Math.PI / 2));
    } else if (k < j.crouch + j.air) {
      const p = (k - j.crouch) / j.air;
      y -= j.height * 4 * p * (1 - p);
      // stretched on the way up, round again at the top, stretched on the way down
      squash = -0.09 * (big ? 1 : 0.6) * Math.abs(Math.cos(p * Math.PI));
      if (j.flip) spin = TAU * easeInOut(p);
    } else {
      const p = (k - j.crouch - j.air) / LAND;
      squash = sq * landSquash(p);
    }
  }
  // asleep: slow breaths and the odd nod
  let pitch = sim.pitch;
  if (state === "sleeping" || sim.sleep > 0.05) {
    const breath = Math.sin((t / 3.8) * TAU);
    squash += -0.03 * breath * sim.sleep;
    const n = sim.nod - t;
    if (n > 0 && n < 1.2) pitch += 0.12 * Math.sin((1 - n / 1.2) * Math.PI) * sim.sleep;
  }
  return {
    yaw: sim.yaw,
    pitch,
    roll: sim.roll,
    y,
    sx: 1 + squash * 0.75,
    sy: 1 - squash,
    spin,
    open: sim.open,
    gx: sim.gx,
    gy: sim.gy,
    happy: sim.happy,
    sleep: sim.sleep,
    wide: sim.wide,
    smile: sim.smile,
    talk: sim.talk,
  };
}

/** The still pose of a state (Reduce Motion, or paused). */
export function restPose(state: PlushState): Pose {
  "worklet";
  return {
    yaw: state === "thinking" ? 0.28 : 0,
    pitch: state === "sleeping" ? 0.3 : state === "thinking" ? -0.22 : state === "needsYou" ? 0.1 : 0,
    roll: state === "sleeping" ? 0.05 : 0,
    y: state === "sleeping" ? 3 : 0,
    sx: 1,
    sy: 1,
    spin: 0,
    open: state === "sleeping" ? 0 : state === "thinking" ? 0.8 : 1,
    gx: 0,
    gy: state === "thinking" ? -1 : 0,
    happy: state === "happy" ? 1 : 0,
    sleep: state === "sleeping" ? 1 : 0,
    wide: state === "needsYou" ? 1 : 0,
    smile: state === "working" ? 1 : state === "happy" ? 1.2 : state === "talking" ? 0.3 : 0,
    talk: state === "talking" ? 0.5 : 0,
  };
}
