/**
 * When the onboarding creature's rise is done: how long its spring takes to bring it up from behind the ledge to its place, so Perch can
 * put it there at that moment if the spring hasn't (./Perch.tsx).
 *
 *   riseSettledAfter(96 * 0.7, springs.plush)   // ≈ 700 ms: by then it is within half a point of its place
 *
 * - Why it's needed: a spring moves only when the screen draws a frame, and each frame moves it 64 ms of its time at most (Reanimated).
 *   Where frames come seldom (a browser tab in the background, a page captured headless, a busy first second), the spring was left most
 *   of the way down: a sliver of the head over the ledge, the bubble pointing at nothing; and before its first frame, the fade still at
 *   nothing, no creature at all. A timer is kept by the clock, not by frames.
 * - At full frames the spring is there first (within RISE_REST, a half point), so putting it in its place then moves nothing you'd see.
 * - Worked out by stepping the spring itself, a millisecond at a time, to the last moment it is more than a quarter point out: any spring,
 *   with a bounce or without.
 */

/** How near its place the creature is when the rise counts as done (pt). */
export const RISE_REST = 0.5;

/** The longest a rise is waited for (ms), whatever the spring. */
const MOST = 5000;

type Spring = { readonly stiffness: number; readonly damping: number; readonly mass: number };

/** ms from the start of a rise from `sink` pt below its place on `spring` until it stays within RISE_REST of it. */
export function riseSettledAfter(sink: number, spring: Spring): number {
  const within = RISE_REST / 2;
  if (Math.abs(sink) <= within) return 0;
  let x = sink;
  let v = 0;
  let lastOut = 0;
  const dt = 0.001;
  for (let ms = 1; ms <= MOST; ms++) {
    v += ((-spring.stiffness * x - spring.damping * v) / spring.mass) * dt;
    x += v * dt;
    if (Math.abs(x) > within) lastOut = ms;
  }
  return lastOut + 1;
}
