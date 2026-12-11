// What a test needs to run the broker's own waits on a clock it moves: the broker's `delay` (node:timers/promises) is out of reach of the fake
// timers, so a test that fakes them mocks that module with `timersPromises` below, and moves the clock on with `advanceUntilSettled`.
import { vi } from "vitest";

/**
 * `node:timers/promises` with a `setTimeout` that runs on the global timers, so the fake timers move it too (under real timers it is the same
 * wait, with the same abort). Used as `vi.mock("node:timers/promises", () => import("./virtual-time.world.ts").then((each) => each.timersPromises))`.
 */
export const timersPromises = {
  setTimeout: <T>(ms: number, value?: T, options?: { signal?: AbortSignal }): Promise<T | undefined> =>
    new Promise((resolve, reject) => {
      const signal = options?.signal;
      const abort = (): void => {
        clearTimeout(timer);
        reject(Object.assign(new Error("The operation was aborted"), { name: "AbortError", code: "ABORT_ERR" }));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener("abort", abort);
        resolve(value);
      }, ms);
      if (signal?.aborted) {
        abort();
        return;
      }
      signal?.addEventListener("abort", abort, { once: true });
    }),
};

/**
 * Moves the fake timers on, a millisecond at a time, until `work` has settled, and answers with `work` (its value, or its error again). The time
 * it took is the faked clock's, read by the caller (`Date.now()`, `performance.now()`), and exact: nothing a runner does moves it. Only for a test
 * that has called `vi.useFakeTimers()`.
 */
export async function advanceUntilSettled<T>(work: Promise<T>): Promise<T> {
  let settled = false;
  const note = (): void => {
    settled = true;
  };
  work.then(note, note);
  // Far past anything the work could wait for, so a call that never ends fails the test rather than hangs it.
  for (let ms = 0; ms < 600_000 && !settled; ms += 1) {
    await vi.advanceTimersByTimeAsync(1);
  }
  if (!settled) {
    throw new Error("the work did not settle in ten minutes of virtual time");
  }
  return work;
}
