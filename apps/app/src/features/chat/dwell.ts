/**
 * Step words that stay long enough to be read, and a running step's seconds once it has taken a while (the design's rules for work shown while it
 * happens: a label stays at least 0.7–1 s; elapsed time appears after about 5–10 s).
 *
 *   const words = useDwell(status);                      // the header's line: each set of words stays DWELL_MS before the next replaces it
 *   const seconds = useElapsed(step.startedAt, running); // null until ELAPSED_AFTER_MS, then whole seconds, once a second
 *
 * Pure rules first (tested in ./dwell.test.ts), the hooks after; render reads no clock.
 */
import { useEffect, useRef, useState } from "react";

/** How long a step's words stay before newer ones replace them (ms). */
export const DWELL_MS = 800;
/** A running step shows its seconds once it has run this long (ms). */
export const ELAPSED_AFTER_MS = 6000;

/** How long to wait before words that came at `now` may replace the ones shown since `shownAt` (0: at once). */
export function dwellWait(shownAt: number, now: number, min = DWELL_MS): number {
  return Math.max(0, min - (now - shownAt));
}

/** A running step's whole seconds at `now`, or null while it's younger than ELAPSED_AFTER_MS (a quick step never shows a clock). */
export function elapsedSeconds(startedAt: number, now: number, after = ELAPSED_AFTER_MS): number | null {
  const ran = now - startedAt;
  return ran < after ? null : Math.floor(ran / 1000);
}

/**
 * `value`, held: words shown stay at least `min` ms, and words that come sooner wait their turn; only the newest waiting words are shown (a run of
 * quick steps never queues up behind the screen). The first words show at once.
 */
export function useDwell<T>(value: T, min = DWELL_MS): T {
  const [shown, setShown] = useState(value);
  const shownAt = useRef(0);
  useEffect(() => {
    shownAt.current = Date.now();
  }, []);
  useEffect(() => {
    if (Object.is(value, shown)) return;
    const put = () => {
      shownAt.current = Date.now();
      setShown(value);
    };
    const wait = dwellWait(shownAt.current, Date.now(), min);
    if (wait === 0) {
      put();
      return;
    }
    const timer = setTimeout(put, wait);
    return () => clearTimeout(timer);
  }, [value, shown, min]);
  return shown;
}

/** A running step's seconds (null until it has run ELAPSED_AFTER_MS, and once it stops), ticking once a second. */
export function useElapsed(startedAt: number, running: boolean): number | null {
  const [seconds, setSeconds] = useState<number | null>(null);
  useEffect(() => {
    if (!running) {
      setSeconds(null);
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tick = () => {
      const now = Date.now();
      setSeconds(elapsedSeconds(startedAt, now));
      // the next whole second, or the moment the clock first shows
      const ran = now - startedAt;
      timer = setTimeout(tick, ran < ELAPSED_AFTER_MS ? ELAPSED_AFTER_MS - ran : 1000 - (ran % 1000));
    };
    tick();
    return () => clearTimeout(timer);
  }, [startedAt, running]);
  return seconds;
}
