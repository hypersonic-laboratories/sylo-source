// When a pass starts: every trigger (the bot's ping, a moved `main`, the six hours) asks here, and passes start at least a minute apart. An ask inside that minute, or while a pass
// goes, is answered by the one pass that follows, which reads both `main`s as they are then: however many pings come, none is lost and none makes a pass of its own.

/** The least time between the starts of two passes. */
export const PASS_EVERY_MS = 60_000;

export interface PassClock {
  /** Milliseconds that only go up, so a corrected wall clock never holds a pass back. */
  readonly now: () => number;
  readonly sleep: (ms: number) => Promise<void>;
}

const CLOCK: PassClock = { now: () => performance.now(), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) };

/** An ask for a pass; it settles as the pass that answers it does. */
export function spaced(pass: () => Promise<void>, clock: PassClock = CLOCK): () => Promise<void> {
  let startedAt = Number.NEGATIVE_INFINITY;
  let going: Promise<void> = Promise.resolve();
  let next: Promise<void> | undefined;
  const follow = async (): Promise<void> => {
    // How the pass before ended is told to those who asked for it.
    await going.catch(() => undefined);
    const wait = startedAt + PASS_EVERY_MS - clock.now();
    if (wait > 0) {
      await clock.sleep(wait);
    }
    // From here an ask is for the pass after this one, as this one may have read a `main` already.
    next = undefined;
    startedAt = clock.now();
    going = pass();
    await going;
  };
  return () => {
    next ??= follow();
    return next;
  };
}
