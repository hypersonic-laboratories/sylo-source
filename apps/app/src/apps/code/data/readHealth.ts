/**
 * A thread's read health, apart from its sends: whether its stream is attached, whether a reopen is scheduled, and the note the composer draws. Pure: no React, no
 * transport, no clock; the stream effect feeds it events and schedules exactly the one reopen it returns.
 *
 * The rule it enforces in one place: a thread never shows a read note unless a reopen of its stream is scheduled or a named event it waits for will make one. The outbox
 * takes no part of this state.
 */

/** How many refusals in a row are retried before the thread says it could not be read. */
export const FAST_REFUSAL_TRIES = 3;
/** The wait between reopens once the fast ones are spent, for as long as the thread is open, in front and connected (ms). */
export const SLOW_REOPEN_MS = 30_000;

/** RS's reopen backoff: `min(8000, 1000 * 2^min(failures - 1, 3))` ms after the `failures`-th failure in a row. */
export const reopenAfter = (failures: number): number => Math.min(8000, 1000 * 2 ** Math.min(Math.max(failures, 1) - 1, 3));

const WAITS_ON_PERSON = new Set(["not_found", "unsupported", "outside_folders", "folder_access", "denied", "invalid_args"]);

/** Refusals a later try can change; `offline` waits on the computer's return (asking a computer that is off only adds load), the rest on the person or an update. */
export const retriesRefusal = (code: string): boolean => !WAITS_ON_PERSON.has(code) && code !== "offline";

export type ReadHealth =
  | { readonly kind: "attached" }
  | { readonly kind: "retrying"; readonly code: string; readonly tries: number }
  | { readonly kind: "waiting"; readonly code: string; readonly on: "computer" | "person" };

export type ReadEvent =
  | { readonly type: "frame" }
  | { readonly type: "refused"; readonly code: string }
  | { readonly type: "unanswered" }
  | { readonly type: "foreground" }
  | { readonly type: "reconnected" }
  | { readonly type: "computerBack" }
  | { readonly type: "timer" };

export type ReadStep = {
  readonly health: ReadHealth;
  /** The reopen to schedule in ms, replacing any scheduled before; null: none is scheduled. */
  readonly reopenIn: number | null;
  /** The code of the note to draw; undefined: none. */
  readonly note: string | undefined;
};

export const ATTACHED: ReadHealth = { kind: "attached" };

/** The wait before the reopen after the `tries`-th refusal in a row, jittered so a fleet of phones does not return together. */
export const retryDelay = (tries: number, random: () => number = Math.random): number =>
  Math.round((tries <= 4 ? reopenAfter(tries) : SLOW_REOPEN_MS) * (0.75 + 0.5 * random()));

const noteOf = (h: ReadHealth): string | undefined => {
  if (h.kind === "waiting") return h.code;
  return h.kind === "retrying" && h.tries > FAST_REFUSAL_TRIES ? h.code : undefined;
};

const stepOf = (health: ReadHealth, reopenIn: number | null): ReadStep => ({ health, reopenIn, note: noteOf(health) });

export function readHealth(health: ReadHealth, event: ReadEvent, random: () => number = Math.random): ReadStep {
  switch (event.type) {
    case "frame":
      return stepOf(ATTACHED, null);
    case "refused": {
      if (retriesRefusal(event.code)) {
        const tries = (health.kind === "retrying" ? health.tries : 0) + 1;
        return stepOf({ kind: "retrying", code: event.code, tries }, retryDelay(tries, random));
      }
      return stepOf({ kind: "waiting", code: event.code, on: event.code === "offline" ? "computer" : "person" }, null);
    }
    case "foreground":
    case "reconnected":
      return stepOf(health, health.kind === "attached" ? null : 0);
    case "computerBack":
      return stepOf(health, health.kind === "retrying" || (health.kind === "waiting" && health.on === "computer") ? 0 : null);
    // a reopen nothing answers is made again at the slow pace, so a retrying thread always has one scheduled; a frame or a refusal moves the health first
    case "timer":
      return stepOf(health, health.kind === "retrying" ? retryDelay(5, random) : null);
    // an unanswered open keeps its own counter and timers in the stream effect
    case "unanswered":
      return stepOf(health, health.kind === "retrying" ? retryDelay(5, random) : null);
  }
}
