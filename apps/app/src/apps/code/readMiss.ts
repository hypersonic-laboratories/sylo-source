// When a read that came to nothing for now (the line was busy, the answer was late) becomes news. One rule, so it is decided in one place and testable on its own.
import { MISS_NOTE_AFTER_MS, MISSES_BEFORE_NOTE } from "@sylo/protocol/client/remote-budget";

/** Reads in a row that came to nothing for now, and when the first of them came. */
export interface Misses {
  readonly count: number;
  readonly since: number;
}

/** One more miss after `before` (none yet: the first). */
export function noteMiss(before: Misses | undefined, now: number): Misses {
  return before === undefined ? { count: 1, since: now } : { count: before.count + 1, since: before.since };
}

/** Whether the thread says it could not be read: after `MISSES_BEFORE_NOTE` misses in a row, or once the first is `MISS_NOTE_AFTER_MS` old. */
export function saysMiss(misses: Misses, now: number): boolean {
  return misses.count >= MISSES_BEFORE_NOTE || now - misses.since >= MISS_NOTE_AFTER_MS;
}

/**
 * The code of a read whose frame never left this device (the connection was not open or not welcomed, or refused the frame outright). It is this device's own word, never on the
 * wire: nothing reached the computer, so it is no miss of the computer. It counts for nothing, says nothing (the app's connection bar speaks for a dropped connection), and the
 * read is asked again when the connection is back (`NOT_SENT_RETRY_MS` is the longest that takes to notice).
 */
export const READ_NOT_SENT = "not_sent";

/** How soon a read that could not be sent is tried again; nothing is asked of the computer until the connection carries it. */
export const NOT_SENT_RETRY_MS = 2000;

/** Whether a read's refusal is the device's own `not_sent`. */
export const isNotSent = (code: string): boolean => code === READ_NOT_SENT;

/**
 * Whether a thread that was refused because its computer was away is opened again now: the computer has just come back and the thread still shows that refusal.
 * The refusal is never retried on a timer (asking for a computer that is off only adds load), and a live connection's pings keep the liveness reopen from firing, so
 * the computer's return is the one thing that asks again; without it the notice says "shows when it's back" and nothing ever shows.
 */
export function reopensOnReturn(back: boolean, refusal: string | undefined): boolean {
  return back && refusal === "offline";
}
