/**
 * The egg's whole life as one state and one step, run on the UI thread every frame (a worklet) and in the tests
 * and the dev states on the JS thread (the same code). The renderers only read it (paint.ts); the screen hears of
 * the few moments that matter (landed, a new stage, the break, the creature out, the greeting) as events.
 *
 *   const s = createSim({ twin: "full", seed, drop: 640 });
 *   stepSim(s, 1 / 60, meta);           // each frame
 *   touchDown(s, x, y); touchUp(s);     // from the gesture, in the egg's frame
 *
 * Beat sheet (s, from the screen's start; full twin), for an egg that `arrived` (the screen's own: it is there from the first frame, with
 * its hint, since the person came to it to hold it):
 *   0           the egg stands on the ground and breathes (3.3 s), the hint shows and the egg leans toward the thumb
 *   then        every 1.4 to 4.8 s it rocks on its base or hops, nudging toward the thumb while the hint shows (never on a beat)
 * An egg that hasn't arrived (the dev states, the tests) drops first:
 *   0.25        the egg drops from above the fold (gravity, stretching a little as it falls)
 *   ~0.95       lands: a squash (wider, shorter) by how hard it hit, one small bounce, settles; `land`
 *   4 s still   the hint fades in
 * After the hatch begins (h = 0):
 *   0 to 0.12   it squashes and trembles hard; the light in its cracks brightens
 *   0.12        breaks: the cap flies up and tumbles away, the lower shell falls apart, flakes burst; `break`
 *   0.12 to 0.21 the creature dips (anticipation), then pops up on a spring (0.44 s, ζ 0.58) with a stretch
 *   0.16        it's visibly out: `emerge` (the success haptic, the wave)
 *   0.9         `greet`: the speech bubble; Continue follows (on the phones, once the pieces have all begun to fade, about 2: the
 *               creature shows clear of them then)
 *   ~3          every piece has rested and faded: `settled` (the frame loop can stop)
 */
import { type Crack, makeCrack } from "./cracks";
import { CAP_LINE, EGG_H, EGG_W, mix, rng, toLocal } from "./geometry";
import { afterHold, afterTap, HOLD_AFTER, hatched, stageOf, type Twin } from "./machine";
import { FADE, LIFETIME, type Piece, stepFall, stepPiece, stepSpring } from "./physics";

/** The events the screen hears (codes in `ev`, each followed by a value). */
export const EV = { land: 1, stage: 2, break: 3, emerge: 4, greet: 5, settled: 6 } as const;

/** When the egg drops (s): the push onto the screen has landed by then. */
export const DROP_AT = 0.25;
/** A touched egg shows its hint again after this long without a touch (s). */
export const HINT_AFTER = 4;
/** How far the egg leans toward the thumb while the hint shows (deg; positive tips its top to the right). */
export const LEAN = 4.5;
/** The hatch's beats (s after it begins). */
export const HATCH = {
  full: { antic: 0.12, emerge: 0.16, greet: 0.9, settled: 3 },
  calm: { antic: 0, emerge: 0.1, greet: 0.5, settled: 0.6 },
} as const;

export type Sim = {
  twin: Twin;
  seed: number;
  W: number;
  H: number;
  /** Half the screen's width (pt): see createSim. */
  bound: number;
  greetWhenClear: boolean;
  t: number;
  /** Drop height (pt above the ground at the start). */
  drop: number;
  // the body: height (negative up), its speed, in the air, has it landed yet
  y: number;
  vy: number;
  air: boolean;
  landed: boolean;
  // squash (positive: wider and shorter; negative: stretched) and rocking (deg), each a spring
  sq: { x: number; v: number };
  rot: { x: number; v: number };
  lean: number;
  /** The hold's tremble: its strength (0..1) and phase (rad). */
  trem: number;
  phase: number;
  /** A hop waits for its anticipation: when it launches (−1 none) and how fast. */
  hopAt: number;
  hopV: number;
  nextIdle: number;
  /** The hint: its opacity and when it started showing (−1 not showing). */
  hint: number;
  hintAt: number;
  lastTouch: number;
  // the finger
  down: boolean;
  downAt: number;
  /** When the last finger (or key) lifted (−1 never): a click right after it is that press's own, not a new tap. */
  upAt: number;
  tx: number;
  ty: number;
  holding: boolean;
  /** The finger slid well off the egg before it became a hold: letting go is then not a tap. */
  strayed: boolean;
  /** Dev: hold without making progress (the half-way dev state stays half-way). */
  pinned: boolean;
  damage: number;
  stage: number;
  /** The ring of light's opacity (it fills to `damage`). */
  ring: number;
  cracks: Crack[];
  pieces: Piece[];
  hatchAt: number;
  broke: boolean;
  emerged: boolean;
  greeted: boolean;
  settled: boolean;
  /** Draws for timing and flakes, made from the seed (the sim's own: deterministic). */
  r: number;
  ev: number[];
  /** Steps taken (a renderer paints only when this moves), and display time owed to the next step (s; frameTick). */
  n: number;
  owed: number;
};

/** What the hatch needs to know about the shell's pieces: their centres and sizes (geometry.ts). */
export type PieceMeta = { cx: number; cy: number; r: number }[];

export function createSim({
  twin,
  seed,
  drop,
  arrived = false,
  W = EGG_W,
  H = EGG_H,
  bound = Infinity,
  greetWhenClear = false,
}: {
  twin: Twin;
  seed: number;
  drop: number;
  /** Already standing on the ground, hint showing, from the first frame: no fall, no waiting for the hint. */
  arrived?: boolean;
  W?: number;
  H?: number;
  /** Half the width of the screen (pt): a piece that flies to its edge starts to fade there instead of lying half out of sight. */
  bound?: number;
  /** The words wait until the pieces have all begun to fade: on the phones the creature only shows clear of them (the web's is out at once). */
  greetWhenClear?: boolean;
}): Sim {
  const calm = twin === "calm";
  const s: Sim = {
    twin,
    seed,
    W,
    H,
    bound,
    greetWhenClear,
    t: 0,
    drop,
    y: calm ? 0 : -drop,
    vy: 0,
    air: false,
    landed: calm,
    sq: { x: 0, v: 0 },
    rot: { x: 0, v: 0 },
    lean: 0,
    trem: 0,
    phase: 0,
    hopAt: -1,
    hopV: 0,
    nextIdle: 1e9,
    hint: 0,
    hintAt: -1,
    lastTouch: 0,
    down: false,
    downAt: 0,
    upAt: -1,
    tx: 0,
    ty: 0,
    holding: false,
    strayed: false,
    pinned: false,
    damage: 0,
    stage: 0,
    ring: 0,
    cracks: [],
    pieces: [],
    hatchAt: -1,
    broke: false,
    emerged: false,
    greeted: false,
    settled: false,
    r: mix(seed, 101),
    ev: [],
    n: 0,
    owed: 0,
  };
  if (arrived) {
    s.y = 0;
    s.landed = true;
    // the calm twin never idles; the full one's first beat comes soon, off any beat
    if (!calm) s.nextIdle = 1.4 + draw(s) * 0.8;
    s.lastTouch = -HINT_AFTER;
    s.hint = 1;
    s.hintAt = 0;
  }
  return s;
}

/** The sim's next draw (0..1). */
function draw(s: Sim): number {
  "worklet";
  s.r = mix(s.r, 0x2545f491);
  return rng(s.r)();
}

function emit(s: Sim, code: number, value = 0): void {
  "worklet";
  s.ev.push(code, value);
}

/** A flake off the shell at (x, y) (egg frame), flying away from the middle. */
function flake(s: Sim, x: number, y: number, burst: boolean): void {
  "worklet";
  const side = Math.abs(x) < 2 ? (draw(s) < 0.5 ? -1 : 1) : Math.sign(x);
  const sz = 2.4 + draw(s) * 2.6;
  s.pieces.push({
    k: -1,
    x,
    y,
    vx: side * (burst ? 90 + draw(s) * 160 : 60 + draw(s) * 90) + (draw(s) - 0.5) * 40,
    vy: -(burst ? 300 + draw(s) * 260 : 150 + draw(s) * 170),
    a: draw(s) * Math.PI,
    va: (draw(s) - 0.5) * 26,
    // why a depth: pieces come to rest a little in front of or behind the egg, not on one line
    floor: -sz * 0.3 + draw(s) * 9,
    rest: -1,
    born: s.t,
    alpha: 1,
    sz,
    sd: Math.floor(draw(s) * 1e6),
  });
}

function beginHatch(s: Sim): void {
  "worklet";
  s.hatchAt = s.t;
  s.down = false;
  s.holding = false;
  s.hint = 0;
}

/** Damage has grown at (x, y): a crack (and, in the full twin, a flake) per new stage; maybe the hatch. */
function onDamage(s: Sim, x: number, y: number): void {
  "worklet";
  const next = stageOf(s.damage, s.twin);
  for (let st = s.stage + 1; st <= next; st++) {
    // a hold spreads its crack: each new stage runs on from the tip of the last one (a tap cracks where it lands)
    let ox = x;
    let oy = y;
    const last = s.cracks[s.cracks.length - 1];
    if (s.holding && last && last.lines[0].length >= 4) {
      const main = last.lines[0];
      ox = main[main.length - 2];
      oy = main[main.length - 1];
    }
    s.cracks.push(makeCrack(s.seed, ox, oy, st, s.t, s.W, s.H));
    if (s.twin === "full") flake(s, x, y, false);
    emit(s, EV.stage, st);
  }
  s.stage = Math.max(s.stage, next);
  if (hatched(s.damage) && s.hatchAt < 0) beginHatch(s);
}

/** A tap at (x, y): the next stage, a squash under the finger, a recoil away from it. */
export function tap(s: Sim, x: number, y: number): void {
  "worklet";
  if (!s.landed || s.hatchAt >= 0) return;
  s.lastTouch = s.t;
  s.damage = afterTap(s.damage, s.twin);
  if (s.twin === "full") {
    s.sq.v += 3.4;
    // poked on the right, its top recoils left (and the other way): by how far from the middle
    s.rot.v -= Math.max(-1, Math.min(1, x / (s.W / 2))) * 62;
  }
  onDamage(s, x, y);
}

/** A finger down on the egg at (x, y) in the egg's frame. Ignored while it falls and once it hatches. */
export function touchDown(s: Sim, x: number, y: number): void {
  "worklet";
  if (!s.landed || s.hatchAt >= 0 || s.down) return;
  s.down = true;
  s.strayed = false;
  s.downAt = s.t;
  s.tx = x;
  s.ty = y;
  s.lastTouch = s.t;
  s.nextIdle = Math.max(s.nextIdle, s.t + 2.5);
}

/** How far past the egg's edge a finger may slide and still tap it (pt): about a thumb's width beyond the hit area. */
export const STRAY = 72;

export function touchMove(s: Sim, x: number, y: number): void {
  "worklet";
  if (!s.down) return;
  s.tx = x;
  s.ty = y;
  // a hold that drifts keeps holding (a thumb wanders in 1.5 s); a quick slide off the egg is not a tap
  if (!s.holding && (Math.abs(x) > s.W / 2 + STRAY || y < -s.H - STRAY || y > STRAY)) s.strayed = true;
}

/** The finger lifts: under HOLD_AFTER it was a tap (unless it slid off first); a hold just ends (its cracks stay). */
export function touchUp(s: Sim): void {
  "worklet";
  if (!s.down) return;
  s.down = false;
  s.lastTouch = s.t;
  s.upAt = s.t;
  if (!s.holding && !s.strayed) tap(s, s.tx, s.ty);
  s.holding = false;
}

/** The touch is taken away (the system cancelled it, the app went to the background, the window lost focus): never a tap; a hold lets go and its cracks stay. */
export function touchCancel(s: Sim): void {
  "worklet";
  if (!s.down) return;
  s.down = false;
  s.holding = false;
  s.lastTouch = s.t;
  s.upAt = s.t;
}

/**
 * A click on the egg's button (the web): a pointer or a key the gesture handler saw makes one as it lifts, which
 * is that press's own (already counted); a screen reader presses with a click alone, which is a tap at the middle.
 */
export function click(s: Sim): void {
  "worklet";
  if (s.down || (s.upAt >= 0 && s.t - s.upAt < 0.3)) return;
  tap(s, 0, -s.H * 0.55);
}

/** Hatch now (the Hatch button, the accessibility action): lands it first if it's still falling. */
export function hatchNow(s: Sim): void {
  "worklet";
  if (s.hatchAt >= 0) return;
  if (!s.landed) {
    s.y = 0;
    s.vy = 0;
    s.air = false;
    s.landed = true;
  }
  s.damage = 1;
  beginHatch(s);
}

/** The shell breaks: the cap flies, the lower shell falls apart, flakes burst from the line it broke along. */
function breakShell(s: Sim, meta: PieceMeta): void {
  "worklet";
  s.broke = true;
  s.trem = 0;
  const half = s.W / 2;
  for (let k = 0; k < meta.length; k++) {
    const m = meta[k];
    const cap = k === 0;
    const out = cap ? (draw(s) < 0.5 ? -1 : 1) : m.cx / half;
    const vx = cap ? out * (150 + draw(s) * 90) : out * 260 + (draw(s) - 0.5) * 60;
    s.pieces.push({
      k,
      x: m.cx,
      y: m.cy + s.y,
      vx,
      vy: cap ? -(780 + draw(s) * 120) : -(240 + draw(s) * 200),
      a: (s.rot.x * Math.PI) / 180,
      va: Math.sign(vx || 1) * (cap ? 7 + draw(s) * 4 : 2.5 + draw(s) * 4),
      floor: -m.r * 0.3 + draw(s) * 10,
      rest: -1,
      born: s.t,
      alpha: 1,
      sz: m.r,
      sd: 0,
    });
  }
  const [, lineY] = toLocal(0, CAP_LINE, s.W, s.H);
  for (let i = 0; i < 7; i++) flake(s, (draw(s) * 2 - 1) * s.W * 0.4, lineY + s.y, true);
}

function substep(s: Sim, h: number, meta: PieceMeta): void {
  "worklet";
  s.t += h;
  const t = s.t;
  const full = s.twin === "full";
  const hatching = s.hatchAt >= 0;

  // ── the fall, and hops
  if (full && !s.landed && !s.air && t >= DROP_AT) s.air = true;
  if (s.hopAt >= 0 && t >= s.hopAt) {
    s.hopAt = -1;
    s.air = true;
    s.vy = -s.hopV;
    s.sq.v -= 2.2;
  }
  const hit = stepFall(s, h);
  if (hit > 0) {
    // squash by how hard it hit (capped: a squash, never a pancake)
    s.sq.v += Math.min(6, hit * 0.0031);
    if (!s.landed) {
      s.landed = true;
      s.lastTouch = t;
      s.nextIdle = t + 1.4 + draw(s) * 0.8;
      emit(s, EV.land, Math.round(hit));
    }
  }

  // ── the hold
  if (s.down && !hatching) {
    if (!s.holding && t - s.downAt >= HOLD_AFTER / 1000) {
      s.holding = true;
      // holding counts from the touch: the first 200 ms that told it apart from a tap aren't lost
      if (!s.pinned) s.damage = afterHold(s.damage, HOLD_AFTER);
      onDamage(s, s.tx, s.ty);
    } else if (s.holding && !s.pinned) {
      s.damage = afterHold(s.damage, h * 1000);
      onDamage(s, s.tx, s.ty);
    }
  }
  const holding = s.holding && !hatching;
  s.ring += ((holding ? 1 : 0) - s.ring) * (1 - Math.exp(-h * (holding ? 10 : 5)));

  // ── the body's springs (full twin)
  if (full) {
    const antic = hatching && !s.broke;
    // tremble: quick to start, slower to let go (asymmetric: slow where you decide, quick where it answers)
    const tremTo = antic ? 1.4 : holding ? 1 : 0;
    s.trem += (tremTo - s.trem) * (1 - Math.exp(-h * (tremTo > s.trem ? 14 : 6)));
    s.phase += 2 * Math.PI * (9 + 13 * s.damage) * h;
    const sqTo = s.air ? -Math.min(0.07, Math.abs(s.vy) * 0.00004) : antic ? 0.11 : holding ? 0.035 : 0;
    // jelly: a quick, underdamped squash
    stepSpring(s.sq, sqTo, h, 0.24, 0.42);
    // a weighted toy: rocks a few times about its base and comes to rest
    const leanTo = s.hint > 0.5 && !s.down ? LEAN : 0;
    s.lean += (leanTo - s.lean) * (1 - Math.exp(-h * 3));
    stepSpring(s.rot, antic ? 0 : s.lean, h, 0.55, 0.14);
  }

  // ── idle life: never on a beat
  if (s.landed && !hatching && !s.down && t >= s.nextIdle) {
    if (full) {
      const hintOn = s.hint > 0.5;
      if (hintOn && draw(s) < 0.6)
        s.rot.v += 55; // a nudge toward the thumb
      else if (!s.air && draw(s) < 0.3) {
        s.sq.v += 2.6; // crouch first
        s.hopAt = t + 0.09;
        s.hopV = 300 + draw(s) * 120;
      } else s.rot.v += (draw(s) < 0.5 ? -1 : 1) * (70 + draw(s) * 60);
    }
    s.nextIdle = t + 2.1 + draw(s) * 2.7;
  }

  // ── the hint
  const wantHint = s.landed && !hatching && !s.down && t - s.lastTouch > HINT_AFTER;
  if (wantHint && s.hintAt < 0) s.hintAt = t;
  s.hint += ((wantHint ? 1 : 0) - s.hint) * (1 - Math.exp(-h * (wantHint ? 3 : 12)));
  // the word it was showing stays while it fades out (no swap mid-fade)
  if (!wantHint && s.hint < 0.02) s.hintAt = -1;

  // ── the hatch
  if (hatching) {
    const beats = full ? HATCH.full : HATCH.calm;
    const since = t - s.hatchAt;
    if (!s.broke && since >= beats.antic) {
      if (full) breakShell(s, meta);
      else s.broke = true;
      emit(s, EV.break);
    }
    if (!s.emerged && since >= beats.emerge) {
      s.emerged = true;
      emit(s, EV.emerge);
    }
  }

  // ── the pieces
  for (let i = s.pieces.length - 1; i >= 0; i--) {
    const p = s.pieces[i];
    // at the screen's edge a piece would lie there half out of sight, a sliver: it starts to go as it gets there
    if (Math.abs(p.x) > s.bound - 12) p.born = Math.min(p.born, t - (LIFETIME - FADE));
    stepPiece(p, h, t);
    if (p.alpha <= 0) s.pieces.splice(i, 1);
  }
  if (hatching && s.broke && !s.settled && s.pieces.length === 0 && t - s.hatchAt >= (full ? HATCH.full : HATCH.calm).settled) {
    s.settled = true;
    emit(s, EV.settled);
  }
  // why not before the shell has begun to go (on the phones): the creature shows through as the pieces fade, so its words come with
  // it, not a second before; and in the step the shell is gone, the settling stops the frame loop, so it is never left unsaid
  if (hatching && !s.greeted && t - s.hatchAt >= (full ? HATCH.full : HATCH.calm).greet && (!full || !s.greetWhenClear || s.pieces.every((p) => p.alpha < 1))) {
    s.greeted = true;
    emit(s, EV.greet);
  }
}

/** The longest frame the sim takes in one go while anything moves (s). */
export const MAX_FRAME = 1 / 20;

/** Advance the egg by dt (s). `meta`: the shell's pieces (for the break). `max`: the clamp (frameTick lifts it while nothing moves). */
export function stepSim(s: Sim, dt: number, meta: PieceMeta, max: number = MAX_FRAME): void {
  "worklet";
  // why the clamp: a dropped frame (or a tab coming back) must not fling the shell through the floor
  const total = Math.min(Math.max(dt, 0), max);
  const n = Math.max(1, Math.ceil(total / (1 / 120)));
  const h = total / n;
  for (let i = 0; i < n; i++) substep(s, h, meta);
  s.n++;
}

/** While only the breath moves, the sim steps this often (s): the breath travels 4 pt/s at most, 0.2 pt a step. */
export const BREATH_STEP = 1 / 20;
/** While nothing moves at all (the calm egg waiting), this often, only to keep the clock for the hint (s). */
export const WAIT_STEP = 1 / 4;
/** The squash and rocking springs' natural frequencies (rad/s), as substep sets them (0.24 s and 0.55 s). */
const SQ_W = (2 * Math.PI) / 0.24;
const ROT_W = (2 * Math.PI) / 0.55;

/**
 * How long the frame loop may wait before the next step (s): 0 (every frame) while anything moves; BREATH_STEP
 * while the full egg only breathes; up to WAIT_STEP while nothing moves (never past the moment the hint or the
 * next idle beat is due, so nothing starts late or in one jump); Infinity once it has hatched and settled.
 */
export function cadence(s: Sim): number {
  "worklet";
  if (s.settled) return Infinity;
  if (s.hatchAt >= 0 || !s.landed || s.air || s.hopAt >= 0 || s.down || s.holding || s.pieces.length > 0) return 0;
  if (s.ring > 0.002 || s.trem > 0.002) return 0;
  const calm = s.twin === "calm";
  // the calm egg's fade-in; a crack still running out (160 ms) or fading in (200 ms)
  if (calm && s.t < 0.25) return 0;
  const last = s.cracks[s.cracks.length - 1];
  if (last && s.t - last.born < 0.2) return 0;
  // the hint fading in or out, or its words cross-fading
  const wantHint = s.t - s.lastTouch > HINT_AFTER;
  if (Math.abs((wantHint ? 1 : 0) - s.hint) > 0.004) return 0;
  if (!calm) {
    const leanTo = s.hint > 0.5 ? LEAN : 0;
    // each spring's swing (its offset and its speed over its frequency): below these it moves under a quarter of a
    // point at the egg's top, which a breath's pace draws as smoothly as every frame
    if (Math.hypot(s.sq.x, s.sq.v / SQ_W) > 0.0015) return 0;
    if (Math.abs(s.lean - leanTo) > 0.05 || Math.hypot(s.rot.x - s.lean, s.rot.v / ROT_W) > 0.12) return 0;
  }
  // what's due next: the hint, and (full) the next idle beat
  let due = wantHint ? Infinity : HINT_AFTER - (s.t - s.lastTouch);
  if (!calm) due = Math.min(due, s.nextIdle - s.t);
  return Math.max(0, Math.min(calm ? WAIT_STEP : BREATH_STEP, due));
}

/**
 * One display frame, dt s after the last: steps the sim when a step is due (cadence) and says whether it did, so
 * the picture is redrawn only then. Nothing moving costs a few draws a second; a hatched, settled egg none.
 */
export function frameTick(s: Sim, dt: number, meta: PieceMeta): boolean {
  "worklet";
  const need = cadence(s);
  if (need === Infinity) {
    s.owed = 0;
    return false;
  }
  s.owed += Math.max(0, dt);
  if (s.owed + 1e-6 < need) return false;
  const total = s.owed;
  s.owed = 0;
  stepSim(s, total, meta, Math.max(need, MAX_FRAME));
  return true;
}

/** The hint's one word, Hold me: its opacity, and the little rise as it fades in. */
export function hintReading(s: Sim): { opacity: number; transform: { translateY: number }[] } {
  "worklet";
  if (s.hint < 0.005 || s.hintAt < 0) return { opacity: 0, transform: [{ translateY: 0 }] };
  return { opacity: s.hint, transform: [{ translateY: s.twin === "calm" ? 0 : (1 - s.hint) * 4 }] };
}
