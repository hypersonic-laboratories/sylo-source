/**
 * The typing indicator's maths, pure (no React, no Reanimated: a node test loads it by relative path, and TypingWave's worklet runs it on the UI thread).
 *
 * `wave` (full motion), KyKu TypingWave's, ported:
 *   along = (t mod 1.4)/1.4 ; head = (along < .5 ? along·2 : 2 − along·2)·3 − 0.5   (forth and back)
 *   per dot i: amount = exp(−1.6 (i − head)²) → opacity .55 + .45·amount, scale .85 + .2·amount
 *   colour walks the closed Sylo Light ring every 2.8 s, each dot a step behind the one before (the hue, 0 to 1, of the ring).
 * `pulse` (the app is calm: Reduce Motion, or the person chose Reduced): the three beads breathe together in opacity only, .55 to 1 and back on a
 * cosine over 2.4 s. Nothing travels, nothing scales, the colour stays where it began: a fade is what Reduce Motion asks for in place of movement,
 * and this is the only sign before a reply's first event that it is on its way.
 * `still` (the app is in the background or its screen is out of sight): the beads at rest.
 */
import type { TypingMotion } from "../design/motion-choice";

export const WAVE_PERIOD = 1.4;
export const PULSE_PERIOD = 2.4;
export const RING_PERIOD = 2.8;
/** Each dot's step behind the one before on the colour ring. */
export const HUE_STEP = 0.14;

export interface DotLook {
  opacity: number;
  scale: number;
  /** Where on the colour ring (0 to 1) this dot is. */
  hue: number;
}

/** A worklet itself: typingDot runs on the UI thread, and a plain function it captured would be a remote function there, which throws when called. */
function wrap01(x: number): number {
  "worklet";
  const m = x % 1;
  return m < 0 ? m + 1 : m;
}

/** Dot `i` of the three at `t` seconds. */
export function typingDot(mode: TypingMotion, t: number, i: number): DotLook {
  "worklet";
  if (mode === "wave") {
    const along = (t % WAVE_PERIOD) / WAVE_PERIOD;
    const head = (along < 0.5 ? along * 2 : 2 - along * 2) * 3 - 0.5;
    const d = i - head;
    const amount = Math.exp(-1.6 * d * d);
    return { opacity: 0.55 + 0.45 * amount, scale: 0.85 + 0.2 * amount, hue: wrap01(t / RING_PERIOD - i * HUE_STEP) };
  }
  if (mode === "pulse") {
    const breath = 0.5 - 0.5 * Math.cos((2 * Math.PI * t) / PULSE_PERIOD);
    return { opacity: 0.55 + 0.45 * breath, scale: 1, hue: wrap01(-i * HUE_STEP) };
  }
  return { opacity: 0.775, scale: 1, hue: wrap01(-i * HUE_STEP) };
}
