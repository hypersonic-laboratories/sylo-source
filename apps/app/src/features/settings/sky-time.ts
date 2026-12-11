/** The time-of-day slider's hours (./SkyTime.tsx): pure, so a test walks them. */

export const DAY_MIN = 1440;
/** The slider's step: a quarter hour. */
export const STEP_MIN = 15;

/** Minutes after midnight now, to the quarter hour. */
export function nowMinutes(now: Date = new Date()): number {
  return snapMinutes(now.getHours() * 60 + now.getMinutes());
}

/** A time on the slider, to its quarter hour and within the day (the far end is the next midnight, the same sky as the first). */
export function snapMinutes(minutes: number): number {
  return (Math.round(minutes / STEP_MIN) * STEP_MIN) % DAY_MIN;
}

/** Today at `minutes` after midnight, for design/sky.ts `skyAt`. */
export function dateAt(minutes: number, today: Date = new Date()): Date {
  const d = new Date(today);
  d.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0);
  return d;
}
