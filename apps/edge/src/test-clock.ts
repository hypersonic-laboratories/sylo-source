// The clock for a test that compares what the model was sent across two captures. The prompt reads the time to the minute ("Today is ...", "Right now it
// is 12:50 UTC."), so two captures taken a little apart differ in that line whenever a minute turns between them; masking one line's wording only hides
// the next one added. The clock is held instead: the test's own, for the whole comparison, so every line made from the time is identical.
import { vi } from "vitest";
import { HUB_SEED_TEXT } from "./skills/seed-staging.ts";

const MINUTE = 60_000;

/**
 * The last instant of a minute, the worst moment to hold: whatever reads the clock twice and expects it to move shows here. It is the minute after the Hub seed
 * was signed, read from the seed itself: a reader refuses a head issued after its clock (the hub spec's checks of a head), so a fixed date would put every skill out of reach the day
 * the seed is signed again.
 */
export function heldAt(): number {
  const issued = (JSON.parse(HUB_SEED_TEXT) as { issued: number }).issued;
  return (Math.floor(issued / MINUTE) + 2) * MINUTE - 1;
}

/** Holds `Date` at `at` until `releaseClock` (the timers stay real: only the time it is does not move). */
export function holdClock(at: number = heldAt()): void {
  vi.useFakeTimers({ toFake: ["Date"], now: at });
}

export function releaseClock(): void {
  vi.useRealTimers();
}
