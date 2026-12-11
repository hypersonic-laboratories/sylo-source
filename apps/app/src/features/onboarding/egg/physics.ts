/**
 * The egg's physics, as small pure steps (worklets): gravity with a bounce for the egg's fall and hops and for
 * every piece of shell, damped springs for its squash and its rocking, and a spring's closed form for the
 * creature's pop. Everything moves in points and seconds; y grows downward, as on screen.
 */

/** Gravity (pt/s²): a stylised drop, quick enough that a 600 pt fall lands in about 0.7 s. */
export const G = 2600;

/**
 * A spring's step response at time t (s), 0 → 1, authored as the app's springs are: (response s, damping ratio ζ)
 * (design/motion.ts). Below ζ = 1 it overshoots and rings; that is the creature's pop.
 */
export function springAt(t: number, response: number, zeta: number): number {
  "worklet";
  if (t <= 0) return 0;
  const w = (2 * Math.PI) / response;
  if (zeta >= 1) return 1 - Math.exp(-w * t) * (1 + w * t);
  const wd = w * Math.sqrt(1 - zeta * zeta);
  return 1 - Math.exp(-zeta * w * t) * (Math.cos(wd * t) + ((zeta * w) / wd) * Math.sin(wd * t));
}

/**
 * One step of a damped spring toward `target` (semi-implicit Euler: stable at the step sizes the sim uses).
 * `o` holds the value and its velocity and is moved in place.
 */
export function stepSpring(o: { x: number; v: number }, target: number, dt: number, response: number, zeta: number): void {
  "worklet";
  const w = (2 * Math.PI) / response;
  o.v += (-(w * w) * (o.x - target) - 2 * zeta * w * o.v) * dt;
  o.x += o.v * dt;
}

/**
 * A piece of shell or a flake in flight: its centre (pt, relative to where the egg touches the ground), velocity,
 * angle (rad) and spin, the height it comes to rest at, when it came to rest (−1 still moving), and its opacity.
 * `k`: 0 the cap, 1..4 the lower shell, −1 a flake (`sz` its size, `sd` its shape's seed).
 */
export type Piece = {
  k: number;
  x: number;
  y: number;
  vx: number;
  vy: number;
  a: number;
  va: number;
  floor: number;
  rest: number;
  born: number;
  alpha: number;
  sz: number;
  sd: number;
};

/** A bounce keeps this much of the speed; below SETTLE_V a landing is a rest. */
export const RESTITUTION = 0.34;
export const SETTLE_V = 140;
/** How long a piece lies still before it fades, and how long the fade takes (s). Flakes go sooner. */
const LINGER = { shell: 0.9, flake: 0.45 };
export const FADE = 0.45;
/** Whatever happens, a piece is gone this long after it was made (s): nothing lingers off screen. */
export const LIFETIME = 4;

/** One step of a piece: gravity, a bounce on its floor, a slide to a stop, then the fade. */
export function stepPiece(p: Piece, dt: number, now: number): void {
  "worklet";
  if (p.rest < 0) {
    p.vy += G * dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.a += p.va * dt;
    if (p.y >= p.floor) {
      p.y = p.floor;
      if (p.vy > SETTLE_V) {
        p.vy = -p.vy * RESTITUTION;
        p.vx *= 0.62;
        // a bounce trades some sideways speed for spin, and loses most of the spin it had
        p.va = p.va * 0.45 + p.vx * 0.004;
      } else {
        p.vy = 0;
        p.va = 0;
        p.rest = now;
      }
    }
  } else {
    // at rest it slides a little further and stops
    p.vx *= Math.exp(-dt * 10);
    p.x += p.vx * dt;
  }
  const linger = p.k < 0 ? LINGER.flake : LINGER.shell;
  const restFade = p.rest >= 0 ? Math.max(0, Math.min(1, (now - p.rest - linger) / FADE)) : 0;
  const lifeFade = Math.max(0, Math.min(1, (now - p.born - (LIFETIME - FADE)) / FADE));
  p.alpha = 1 - Math.max(restFade, lifeFade);
}

/**
 * The egg's own fall (or a hop): gravity onto the ground (y = 0), a small bounce, then still. Returns the speed it
 * hit the ground with on this step (0 when it didn't), so the caller can squash it and play the landing.
 */
export function stepFall(b: { y: number; vy: number; air: boolean }, dt: number, restitution = 0.24): number {
  "worklet";
  if (!b.air) return 0;
  b.vy += G * dt;
  b.y += b.vy * dt;
  if (b.y < 0) return 0;
  const hit = b.vy;
  b.y = 0;
  if (hit > SETTLE_V) b.vy = -hit * restitution;
  else {
    b.vy = 0;
    b.air = false;
  }
  return hit;
}
