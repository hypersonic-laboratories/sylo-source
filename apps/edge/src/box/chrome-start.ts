// The check at a task's start that its first page may open in the person's own Chrome (the commands spec, rule 140), made as a fact worth acting on.
// It was a snapshot: a Chrome whose link dropped a moment before (a restart of the extension's worker, a network blip) was "not connected", and the
// task the person asked to run in their Chrome went elsewhere. That Chrome is back within seconds (a call already in flight waits for it,
// `CHROME_AWAY_WAIT_MS` in place.ts), so the start waits for it the same way, for a bound, and only a Chrome that stays away is a miss.
import type { ChromeRefusal } from "./mac-route.ts";

/**
 * How long a start waits for a paired Chrome that is not connected to connect again. A person who asks for their own Chrome has a Chrome that blinked or sat idle
 * (its worker asleep, its computer just woken): it is back in seconds, sometimes a quarter of a minute, so the start waits for it as a person would, and only a Chrome
 * that stays away is a miss that is said and asked about.
 */
export const CHROME_START_WAIT_MS = 30_000;
/** A paired Chrome that has been away for longer than this is not one that sat idle: it is not waited for. */
export const CHROME_AWAY_RECENT_MS = 15 * 60_000;

/** A paired Chrome that is not connected now and has a stored session (the edge's record of the worker it admitted last, which resumes), since when. */
export interface AwayChrome {
  readonly hostId: string;
  readonly since: number;
}

export interface ChromeStartParts {
  /** The refusal of the snapshot: why their Chrome can't be used now, or none when it can. */
  check(): ChromeRefusal | undefined;
  /** The paired Chromes that have a stored session and are not connected. */
  away(): readonly AwayChrome[];
  /** Resolves true when a new connection of one of these links is admitted within `ms`, false when none is. */
  admitted(hostIds: readonly string[], ms: number): Promise<boolean>;
  now(): number;
  /** `CHROME_START_WAIT_MS` when absent. */
  readonly waitMs?: number;
  /** `CHROME_AWAY_RECENT_MS` when absent. */
  readonly recentMs?: number;
}

export interface ChromeStart {
  /** Why their Chrome can't be used, after the wait; none when it can. */
  readonly refusal?: ChromeRefusal;
  /** How long the Chrome the person has paired has been away, when one has a stored session. */
  readonly awayMs?: number;
  /** How long the start waited for a Chrome that had just dropped; none when it did not wait. */
  readonly waitedMs?: number;
}

/** Whether their Chrome can be used at a task's start: now, or once a Chrome that just dropped is back within the wait. */
export async function chromeAtStart(parts: ChromeStartParts): Promise<ChromeStart> {
  let why = parts.check();
  if (why !== "none") {
    return why === undefined ? {} : { refusal: why };
  }
  const began = parts.now();
  const deadline = began + (parts.waitMs ?? CHROME_START_WAIT_MS);
  const recent = parts.recentMs ?? CHROME_AWAY_RECENT_MS;
  while (why === "none") {
    const near = parts.away().filter((each) => parts.now() - each.since <= recent);
    const left = deadline - parts.now();
    if (near.length === 0 || left <= 0) {
      break;
    }
    await parts.admitted(
      near.map((each) => each.hostId),
      left,
    );
    why = parts.check();
  }
  const waitedMs = parts.now() - began;
  const waited = waitedMs > 0 ? { waitedMs } : {};
  if (why === undefined) {
    return waited;
  }
  const gone = parts.away();
  return {
    ...waited,
    refusal: why,
    ...(gone.length === 0 ? {} : { awayMs: Math.max(0, parts.now() - Math.max(...gone.map((each) => each.since))) }),
  };
}
