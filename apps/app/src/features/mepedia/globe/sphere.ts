/**
 * The globe's geometry: a unit sphere you turn like Google Earth's, as worklets (the gestures and the
 * native canvas run them on the UI thread; the web runs the same functions on its own frames).
 *
 * World space: x right, y down, z toward you, the globe's centre at 0. At rest you look straight at
 * (0, 0, 1), where You are (place.ts). The camera is two angles and a zoom:
 *  - yaw turns the globe about its poles (its own y axis), as a desk globe turns on its stand;
 *  - pitch tilts it toward you or away (about the screen's x axis), clamped short of the poles, so
 *    north stays up the way Google Earth keeps it: you can't tumble it.
 * Orthographic: a world point v shows at (cx + R·x, cy + R·y) once turned, and faces you while z > 0.
 *
 *   const t = turnOf(yaw, pitch)                  // the turn, once per frame
 *   const [x, y, z] = rot(t, v.x, v.y, v.z)       // world → view
 *   grabAt(...)                                   // the yaw and pitch that keep a held point under a finger
 */

/** How far the globe tilts toward or away from you (rad): short of a pole, so north stays up. */
export const PITCH_MAX = 1.25;
export const TAU = Math.PI * 2;

export type V3 = { x: number; y: number; z: number };

/** A turn's sines and cosines, worked out once a frame. */
export type TurnT = { cy: number; sy: number; cp: number; sp: number };

export function turnOf(yaw: number, pitch: number): TurnT {
  "worklet";
  return { cy: Math.cos(yaw), sy: Math.sin(yaw), cp: Math.cos(pitch), sp: Math.sin(pitch) };
}

/** World → view: yaw about y, then pitch about x. */
export function rot(t: TurnT, x: number, y: number, z: number): [number, number, number] {
  "worklet";
  const x1 = x * t.cy + z * t.sy;
  const z1 = -x * t.sy + z * t.cy;
  return [x1, y * t.cp - z1 * t.sp, y * t.sp + z1 * t.cp];
}

/** View → world (the inverse of `rot`). */
export function unrot(t: TurnT, x: number, y: number, z: number): [number, number, number] {
  "worklet";
  const y1 = y * t.cp + z * t.sp;
  const z1 = -y * t.sp + z * t.cp;
  return [x * t.cy - z1 * t.sy, y1, x * t.sy + z1 * t.cy];
}

/** The angle a into (−π, π]. */
export function wrap(a: number): number {
  "worklet";
  const r = ((a % TAU) + TAU) % TAU;
  return r > Math.PI ? r - TAU : r;
}

/**
 * Where a point of the stage lands on the globe's face, as a view-space unit vector: on the disc it's
 * the surface under the point; beside the disc it's the nearest point of the rim (so a drag that
 * starts or strays off the disc still turns it).
 */
export function faceAt(px: number, py: number, cx: number, cy: number, R: number): [number, number, number] {
  "worklet";
  const nx = (px - cx) / R;
  const ny = (py - cy) / R;
  const d2 = nx * nx + ny * ny;
  if (d2 <= 1) return [nx, ny, Math.sqrt(1 - d2)];
  const d = Math.sqrt(d2);
  return [nx / d, ny / d, 0];
}

/**
 * The yaw and pitch that put world point g (a unit vector) under view point f (a unit vector on the
 * face): the held point stays under the finger, as Google Earth does.
 *
 * Yaw first (pitch never changes x): turned by yaw, g's x is ρ·sin(φ0 + yaw), where ρ is the radius
 * of g's circle of latitude, so sin(φ0 + yaw) = fx / ρ. Of the two answers, the one that keeps g on
 * the near side (cos ≥ 0) is the one a hand means: the other would need the globe tipped past its
 * pole. Then pitch turns what's left in the y–z plane onto f. When no yaw can do it (the finger has
 * gone further sideways than g's circle reaches, near a pole) the point slips sideways. The yaw keeps
 * the whole turns of `yaw0` (no jump at ±π); the pitch is raw, for the caller to clamp or rubber-band.
 */
export function grabAt(gx: number, gy: number, gz: number, fx: number, fy: number, fz: number, yaw0: number): { yaw: number; pitch: number } {
  "worklet";
  const rho = Math.sqrt(gx * gx + gz * gz);
  if (rho < 1e-6) return { yaw: yaw0, pitch: Math.atan2(gy, 0) - Math.atan2(fy, fz) };
  const phi0 = Math.atan2(gx, gz);
  const a = Math.asin(Math.max(-1, Math.min(1, fx / rho)));
  const yaw = yaw0 + wrap(a - phi0 - yaw0);
  const qz = rho * Math.cos(a);
  return { yaw, pitch: Math.atan2(gy, qz) - Math.atan2(fy, fz) };
}

/** The yaw and pitch that bring world point v front and centre (pitch clamped short of a pole). */
export function frontOf(vx: number, vy: number, vz: number, yaw0: number): { yaw: number; pitch: number } {
  "worklet";
  const yaw = yaw0 + wrap(-Math.atan2(vx, vz) - yaw0);
  const pitch = Math.atan2(vy, Math.sqrt(vx * vx + vz * vz));
  return { yaw, pitch: Math.max(-PITCH_MAX, Math.min(PITCH_MAX, pitch)) };
}

/** A pitch held inside the limit. */
export function clampPitch(p: number): number {
  "worklet";
  return Math.max(-PITCH_MAX, Math.min(PITCH_MAX, p));
}

/** A pitch past the limit resists (a rubber band in angle), as a scroll view's edge does. */
export function rubberPitch(p: number): number {
  "worklet";
  const over = Math.abs(p) - PITCH_MAX;
  if (over <= 0) return p;
  const band = (over * 0.55) / (1 + 0.55 * over * 2.2);
  return Math.sign(p) * (PITCH_MAX + band);
}

/** A unit vector at angle `theta` from `from` (a unit vector), toward screen direction `bearing` (0 is up, clockwise). */
export function away(theta: number, bearing: number): V3 {
  // tangent at the front point (0, 0, 1): up is −y, right is +x
  const dx = Math.sin(bearing);
  const dy = -Math.cos(bearing);
  return { x: Math.sin(theta) * dx, y: Math.sin(theta) * dy, z: Math.cos(theta) };
}

/** The angle between two unit vectors (rad). */
export function between(a: V3, b: V3): number {
  const d = Math.max(-1, Math.min(1, a.x * b.x + a.y * b.y + a.z * b.z));
  return Math.acos(d);
}

/**
 * Points along the great circle from a to b, lifted off the surface in the middle like a flight's
 * path (higher for longer arcs), so a link curves over the globe instead of cutting through it.
 * Flat x, y, z triples; at least `min` steps, one every ~4°.
 */
export function arcPoints(a: V3, b: V3, min = 8): number[] {
  const omega = between(a, b);
  const steps = Math.max(min, Math.ceil(omega / (Math.PI / 45)));
  const lift = 0.006 + 0.028 * (omega / Math.PI);
  const so = Math.sin(omega);
  const out: number[] = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    // slerp (a straight blend when the two are nearly one point)
    const ka = so > 1e-6 ? Math.sin((1 - t) * omega) / so : 1 - t;
    const kb = so > 1e-6 ? Math.sin(t * omega) / so : t;
    const h = 1 + lift * Math.sin(Math.PI * t);
    out.push((a.x * ka + b.x * kb) * h, (a.y * ka + b.y * kb) * h, (a.z * ka + b.z * kb) * h);
  }
  return out;
}

/** Seeded 0..1 from a string and a salt (seeded, never random). */
export function seeded(id: string, salt: number): number {
  let h = 2166136261 ^ salt;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  h ^= h >>> 13;
  h = Math.imul(h, 0x5bd1e995);
  h ^= h >>> 15;
  return (h >>> 0) / 4294967295;
}
