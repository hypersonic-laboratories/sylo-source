/**
 * What couldn't be had for a passing reason is asked for again (client protocol, rule 444), by one hook for every reader of a document, a picture or a
 * stored file, so no screen keeps a broken look behind a reconnect or a busy moment:
 *
 *   useAskAgainWhenOpen(phase, retry, source.onOpen)   // phase: "loading" | "failed" | anything else; retry asks once more
 *
 * While `phase` is "failed" it asks again (1) each time the connection opens, and (2) when it is already open and the answer was a passing
 * refusal (keys not there yet, busy, no answer): once after 5 s and once after 30 s, then it waits for a tap or the next opening. A final answer
 * ("gone", "ready", or a reader's own "stopped") asks for nothing, and an opening or a good answer starts the count again.
 */
import { useEffect, useRef, useState } from "react";

/** How long after a failure the connection, already open, is asked again: the first, then the second, then no more. */
export const BACKOFF_MS: readonly number[] = [5_000, 30_000];

/** Hears each time the connection opens, until the returned stop (a source's `onOpen`). */
export type Watch = (opened: () => void) => () => void;

export type AskAgain = {
  /** The reader's phase now. "failed" arms the asking again, "loading" holds the count, any other phase is final and disarms it. */
  phase: (phase: string) => void;
  /** Lets go of the watch and the timer. */
  stop: () => void;
};

export function askAgain(
  watch: Watch,
  retry: () => void,
  delays: readonly number[] = BACKOFF_MS,
  timers: { set: (run: () => void, ms: number) => unknown; clear: (timer: unknown) => void } = {
    set: (run, ms) => setTimeout(run, ms),
    clear: (timer) => clearTimeout(timer as ReturnType<typeof setTimeout>),
  },
): AskAgain {
  let armed = false;
  let used = 0;
  let timer: unknown;
  let unwatch: (() => void) | undefined;

  const disarm = (): void => {
    armed = false;
    if (timer !== undefined) {
      timers.clear(timer);
      timer = undefined;
    }
    unwatch?.();
    unwatch = undefined;
  };

  const schedule = (): void => {
    const wait = delays[used];
    if (wait === undefined) {
      return;
    }
    timer = timers.set(() => {
      timer = undefined;
      used += 1;
      retry();
    }, wait);
  };

  return {
    phase: (phase) => {
      if (phase === "failed") {
        if (!armed) {
          armed = true;
          unwatch = watch(() => {
            // the connection opened: a fresh count, and ask now
            if (timer !== undefined) {
              timers.clear(timer);
              timer = undefined;
            }
            used = 0;
            retry();
          });
        }
        if (timer === undefined) {
          schedule();
        }
        return;
      }
      disarm();
      if (phase !== "loading") {
        used = 0;
      }
    },
    stop: disarm,
  };
}

/** The hook for a reader: its phase, its retry (the one a tap runs), and where openings are heard (`artifactSource.onOpen`, `librarySource.onOpen`). */
export function useAskAgainWhenOpen(phase: string, retry: () => void, watch: Watch): void {
  const latest = useRef({ retry, watch });
  latest.current = { retry, watch };
  // counts the asks made here, so a failure that answers before the screen shows "loading" still arms the next one
  const [asked, setAsked] = useState(0);
  const control = useRef<AskAgain | undefined>(undefined);
  if (control.current === undefined) {
    control.current = askAgain(
      (opened) => latest.current.watch(opened),
      () => {
        latest.current.retry();
        setAsked((n) => n + 1);
      },
    );
  }
  // `asked` only says the phase may have been asked about again
  useEffect(() => {
    control.current?.phase(phase);
  }, [phase, asked]);
  useEffect(() => () => control.current?.stop(), []);
}
