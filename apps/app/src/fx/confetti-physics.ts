/**
 * Confetti's physics, shared by both twins (./Confetti.native.tsx draws it with Skia on the UI thread; ./Confetti.web.tsx bakes it into CSS
 * keyframes). Plain numbers, worklet-safe, tested without a screen (./confetti-physics.test.ts).
 *
 *   const pieces = confettiPieces(seed, 28, colors)   // seeded: the same burst every time for the same seed
 *   pieceAt(pieces[i], t, life)                       // where a piece is t seconds in: offset from the burst's origin (pt), turn, flip, alpha
 *
 * - Paper bits burst upward in a wide fan from the origin, then fall: linear air drag (so they slow and drift instead of flying off the
 *   screen) with gravity, which gives the falling-leaf curve; each spins on its own and flips (a cosine on its height reads as a turning bit
 *   of paper, with no 3D). They fade over the last third of their life.
 * - Seeded (mulberry32) rather than random: the repository refuses Math.random, and a seeded burst is the same in every screenshot.
 */

export type ConfettiPiece = {
  /** Launch velocity (pt/s); negative y is up. */
  readonly vx: number;
  readonly vy: number;
  /** Starting turn (deg) and spin (deg/s). */
  readonly rot: number;
  readonly spin: number;
  /** How fast it flips (rad/s). */
  readonly flip: number;
  /** Size (pt). A round bit has w === h. */
  readonly w: number;
  readonly h: number;
  readonly round: boolean;
  readonly color: string;
};

export type PieceState = { x: number; y: number; rot: number; flip: number; alpha: number };

/** Gravity (pt/s²) and air drag (1/s): the bits fall at about GRAVITY / DRAG at most. */
export const CONFETTI_GRAVITY = 1500;
export const CONFETTI_DRAG = 1.7;
/** When the fade begins, as a share of the life. */
const FADE_FROM = 0.65;

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A seed from a string (a sticker's id): the same sticker bursts the same way. */
export function confettiSeed(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
  return h >>> 0;
}

/** `count` pieces in `colors` (cycled, so each colour is there), seeded. `power` scales the launch (1: a phone's burst). */
export function confettiPieces(seed: number, count: number, colors: readonly string[], power = 1): ConfettiPiece[] {
  const rnd = mulberry32(seed);
  const pieces: ConfettiPiece[] = [];
  for (let i = 0; i < count; i++) {
    // up, in a fan 150° wide; a little more speed toward the middle so the burst has a crown
    const spread = (rnd() * 2 - 1) * 75;
    const angle = ((-90 + spread) * Math.PI) / 180;
    const speed = (520 + rnd() * 420 - Math.abs(spread) * 1.6) * power;
    const round = i % 5 === 4;
    const w = round ? 6 + rnd() * 2 : 6 + rnd() * 4;
    pieces.push({
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      rot: rnd() * 360,
      spin: (rnd() * 2 - 1) * 540,
      flip: 6 + rnd() * 10,
      w,
      h: round ? w : 9 + rnd() * 5,
      round,
      color: colors.length > 0 ? (colors[i % colors.length] as string) : "#FFFFFF",
    });
  }
  return pieces;
}

/** A piece `t` seconds after the burst, over a life of `life` seconds. */
export function pieceAt(p: ConfettiPiece, t: number, life: number): PieceState {
  "worklet";
  const k = CONFETTI_DRAG;
  const g = CONFETTI_GRAVITY;
  const decay = 1 - Math.exp(-k * t);
  const x = (p.vx * decay) / k;
  const y = (p.vy * decay) / k + (g * t) / k - (g * decay) / (k * k);
  const fadeFrom = life * FADE_FROM;
  const alpha = t <= fadeFrom ? 1 : Math.max(0, 1 - (t - fadeFrom) / (life - fadeFrom));
  return { x, y, rot: p.rot + p.spin * t, flip: Math.cos(p.flip * t), alpha };
}

/** A piece's path sampled at `steps` + 1 even moments (the web's keyframes). */
export function pieceFrames(p: ConfettiPiece, life: number, steps = 12): (PieceState & { offset: number })[] {
  const frames: (PieceState & { offset: number })[] = [];
  for (let i = 0; i <= steps; i++) {
    const offset = i / steps;
    frames.push({ offset, ...pieceAt(p, offset * life, life) });
  }
  return frames;
}
