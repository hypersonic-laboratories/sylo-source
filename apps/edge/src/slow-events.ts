// A watch on how long each of a Sylo's events runs, so one that hangs is seen in the logs while it hangs, not only once the runtime ends it.
import type { QueueHead } from "./in-order.ts";
import type { Log } from "./log.ts";

/** How long an event runs before it is logged as slow: past any frame's work, and past the start of a long alarm's slice. */
export const SLOW_EVENT_MS = 60_000;

/** How often an event still running is logged again after that, with where it is now. */
export const SLOW_AGAIN_MS = 300_000;

/** The object's events: a fetch that isn't a connection's plain opening, a frame, a connection's close, an alarm. */
export type ObjectEvent = "fetch" | "message" | "close" | "alarm";

export interface SlowParts {
  readonly log: Log;
  readonly now: () => number;
  /** The task holding the frames' queue, if any: what a slow event most often waits behind. */
  readonly queue: () => QueueHead | undefined;
  /** The step the event is at, where it names its steps (an alarm does): a name, never anything it carries. */
  readonly step?: () => string | undefined;
  readonly afterMs?: number;
  readonly againMs?: number;
}

/**
 * Watches `work`, one event of `kind`: once it has run `afterMs` it is logged with its step and what holds the frames' queue, again every
 * `againMs` while it runs, and once more when it ends, with its whole time. Names and durations only. The work's own result and rejection reach
 * its caller unchanged.
 */
export function watchSlow<T>(kind: ObjectEvent, work: Promise<T>, parts: SlowParts): Promise<T> {
  const started = parts.now();
  let slow = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const look = (): void => {
    slow = true;
    timer = setTimeout(look, parts.againMs ?? SLOW_AGAIN_MS);
    try {
      const now = parts.now();
      const head = parts.queue();
      const step = parts.step?.();
      parts.log("event.slow", {
        kind,
        ms: now - started,
        ...(step === undefined ? {} : { step }),
        ...(head === undefined ? {} : { queue: head.name, queue_ms: now - head.since }),
      });
    } catch {
      // A log's failure is not the event's: it is looked at again all the same.
    }
  };
  timer = setTimeout(look, parts.afterMs ?? SLOW_EVENT_MS);
  const ended = (outcome: "ok" | "failed"): void => {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
    if (slow) {
      parts.log("event.slow_ended", { kind, ms: parts.now() - started, outcome });
    }
  };
  work.then(
    () => ended("ok"),
    () => ended("failed"),
  );
  return work;
}
