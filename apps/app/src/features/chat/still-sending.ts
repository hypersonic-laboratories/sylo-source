// When a message that has not been taken is called "still sending". The count is of the message, not of the bubble that shows it: it starts when the
// message was written (a bubble that mounts again, in a long thread or after a switch of chats, does not restart it), and not before the app is back in
// front and has had its turn to reach your Sylo (a timer that slept in the background fires the moment the app wakes, before the connection is back).
// Apart from the screen so the tests hold it.
import { NOT_SENT_AFTER_MS, STILL_SENDING_MS } from "./send-foot";

export type StuckClock = {
  /** When the message was written (its row's `at`). */
  readonly at: number;
  /** When the app last came back to the front; 0 if it has not left. */
  readonly resumedAt: number;
  /** The connection is being opened this moment: the attempt has not failed yet, so nothing is stuck yet. */
  readonly connecting: boolean;
  readonly now: number;
};

/** How long a message on its way has been, counted from the later of its writing and the app's return. */
export function sendingFor({ at, resumedAt, now }: Pick<StuckClock, "at" | "resumedAt" | "now">): number {
  return Math.max(0, now - Math.max(at, resumedAt));
}

/**
 * Milliseconds until the message counts as stuck: 0 if it already does, null while a connection attempt is under way (it is asked again when
 * that ends).
 */
export function stuckIn(clock: StuckClock): number | null {
  if (clock.connecting) return null;
  return Math.max(0, STILL_SENDING_MS - sendingFor(clock));
}

/** The timers the watch sets: the real ones, or a test's. */
export type Timers = { setTimeout(run: () => void, ms: number): unknown; clearTimeout(handle: unknown): void };
const REAL_TIMERS: Timers = {
  setTimeout: (run, ms) => setTimeout(run, ms),
  clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/**
 * Calls `onStuck` once the message counts as stuck, at the time `stuckIn` gives; the returned function cancels it. `clock` is read again at the
 * moment, so a timer that fired late (the app slept) re-checks instead of trusting that its time has come.
 */
export function watchStuck(clock: () => StuckClock, onStuck: () => void, timers: Timers = REAL_TIMERS): () => void {
  let timer: unknown;
  let live = true;
  const arm = () => {
    const wait = stuckIn(clock());
    if (wait === null) return;
    if (wait === 0) {
      onStuck();
      return;
    }
    timer = timers.setTimeout(() => {
      timer = undefined;
      if (live) arm();
    }, wait);
  };
  arm();
  return () => {
    live = false;
    if (timer !== undefined) timers.clearTimeout(timer);
  };
}

/** Milliseconds until words that may have gone, unconfirmed since the later of `at` (written) and `pressedAt` (Retry), count as not sent: 0 when they already do. */
export function unconfirmedIn(at: number, pressedAt: number, now: number): number {
  return Math.max(0, NOT_SENT_AFTER_MS - Math.max(0, now - Math.max(at, pressedAt)));
}
