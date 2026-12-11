import { MISSES_BEFORE_NOTE } from "@sylo/protocol/client/remote-budget";

// How soon the open thread is read again. One rule, so the pace is decided in one place and is testable on its own.

/** How often the open thread is read while its session works or asks, how often otherwise, and how rarely once `QUIET_READS` reads in a row brought nothing. */
export const THREAD_POLL_MS = 2000;
export const THREAD_IDLE_MS = 10_000;
export const THREAD_QUIET_MS = 30_000;
export const QUIET_READS = 6;
/**
 * A session that says it works or asks is read at the quick pace while its reads bring something, and until this many in a row (30 s) bring nothing: a long
 * tool run, or a question nobody has answered yet, is then read every `THREAD_IDLE_MS` and not every two seconds for as long as it says so. Anything the read brings,
 * a change of the session's state, and the person's own words end the run of quiet reads (./store.ts), so the quick pace is back when something happens.
 */
export const WORKING_QUIET_READS = 15;
/** A thread that is moving (lines just came, or the person's words were just taken) keeps the quick pace until this many reads in a row bring nothing. */
export const MOVING_QUIET_READS = 3;

/**
 * A thread the host tells about (capability `remote_follow`: the read said `follows`) is read when it moves (`remote_moved`), and once in this long to keep the
 * follow alive: the host keeps one for 120 s from its latest read (client protocol, rule 844), so this is half of that.
 */
export const THREAD_FOLLOW_MS = 60_000;

/**
 * A read that came to nothing for now is tried again this soon, while fewer than `MISSES_BEFORE_NOTE` misses have followed one another: a miss is not a quiet
 * read. From then on the wait doubles with each miss up to `THREAD_MISS_MAX_MS`, so a computer that is slow is never asked again every two seconds on top of
 * its own queue.
 */
export const THREAD_MISS_MS = 3000;
export const THREAD_MISS_MAX_MS = 30_000;

export interface Pace {
  /** The session's state as the list last said it. */
  state: string | undefined;
  /** Reads in a row that brought nothing. */
  quiet: number;
  /** The last news in this thread was lines on a thread already on screen, or the person's words being taken by the host, and not yet `MOVING_QUIET_READS` quiet reads ago. */
  moving: boolean;
  /** The last read of this thread said `follows`: the host tells when it moves, so none of the timers below is needed. Absent: not followed. */
  follows?: boolean;
  /** Reads in a row that came to nothing for now (`no_answer`, `failed`, `budget`, `busy`): not quiet reads, so they never slow the poll. */
  misses?: number;
}

/** The wait before the open thread is read again. */
export function threadDelay({ state, quiet, moving, follows, misses = 0 }: Pace): number {
  if (misses > 0 && misses < MISSES_BEFORE_NOTE) return THREAD_MISS_MS;
  if (misses >= MISSES_BEFORE_NOTE) return Math.min(THREAD_MISS_MS * 2 ** (misses - MISSES_BEFORE_NOTE + 1), THREAD_MISS_MAX_MS);
  if (follows === true) return THREAD_FOLLOW_MS;
  if (state === "working" || state === "asking") return quiet >= WORKING_QUIET_READS ? THREAD_IDLE_MS : THREAD_POLL_MS;
  if (moving && quiet < MOVING_QUIET_READS) return THREAD_POLL_MS;
  return quiet >= QUIET_READS ? THREAD_QUIET_MS : THREAD_IDLE_MS;
}
