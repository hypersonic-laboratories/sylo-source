// What both sides' pairing cores share: how a run stops when another start replaced it, how one ends its pairing with a code, and how a
// snapshot changes, a member set to undefined leaving it. And the joiner's waits, the new phone's and the browser's alike: one loop each,
// at the cadence rule 127's limit fits, waiting out a `rate_limited` rather than ending on it.
import { PAIRING_JOINER_POLL_MS } from "@sylo/protocol/api/pairing";
import type { Answered, Polled } from "./backend.ts";

/** Thrown inside a run another start replaced: it stops where it is, and ends nothing. */
export class Stopped extends Error {
  override readonly name = "Stopped";
}

/** Thrown inside a run to end its pairing with `code`. */
export class Ended extends Error {
  override readonly name = "Ended";
  readonly code: string;

  constructor(code: string, options?: ErrorOptions) {
    super(code, options);
    this.code = code;
  }
}

/** A change to a snapshot: each member given replaces the snapshot's, and one given as undefined takes it out. */
export type Change<T> = { readonly [K in keyof T]?: T[K] | undefined };

/** `snapshot` with `change` made: a member `change` sets to undefined is left out. */
export function patched<T extends object>(snapshot: T, change: Change<T>): T {
  const next: Record<string, unknown> = { ...(snapshot as Readonly<Record<string, unknown>>) };
  for (const [name, value] of Object.entries(change)) {
    if (value === undefined) {
      delete next[name];
    } else {
      next[name] = value;
    }
  }
  return next as unknown as T;
}

/** How often the approver polls while it waits on the other side (backend API spec, rule 137), with app requests: about once a second. */
export const POLL_MS = 1000;

/** How often a joiner polls while it waits (rule 133): every 2 seconds, which keeps a join's requests well under rule 127's limit. */
export const JOINER_POLL_MS = PAIRING_JOINER_POLL_MS;

/** How long a `rate_limited` is waited out when its `Retry-After` couldn't be read (a proxy kept it from a browser, say). */
const LIMITED_MS = 10_000;
/** The longest wait a `Retry-After` is taken for: rule 127's limit counts a minute. */
const LIMITED_MAX_MS = 60_000;
/** How long polling goes on through failures to reach the backend before the pairing counts as lapsed. */
const OFFLINE_MS = 60_000;

/** A wait of `ms`, on the platform's timers. */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** How long to wait before asking again after `answered`: a `rate_limited`'s `Retry-After`, from a second to a minute; undefined otherwise. */
export function limitedFor(answered: Answered<unknown>): number | undefined {
  if (answered.ok || answered.code !== "rate_limited") {
    return undefined;
  }
  return Math.min(Math.max(answered.retryAfter ?? LIMITED_MS, 1000), LIMITED_MAX_MS);
}

/** What a joiner's waits run on: the clock, and `live`, which throws `Stopped` once another start replaced the run. */
export interface JoinerClock {
  readonly now: () => number;
  readonly wait: (ms: number) => Promise<void>;
  readonly live: () => void;
}

/** A joiner's poll of the pairing in hand, on its clock. */
export interface JoinerWait extends JoinerClock {
  readonly poll: () => Promise<Answered<Polled>>;
}

/**
 * Asks until the answer isn't a `rate_limited`, waiting out each one, as long as the wait ends before `until`: the last answer, then. For
 * the joiner's requests that aren't polls (a lookup, an offer), which a limit only delays.
 */
export async function outwaiting<T>(on: JoinerClock, until: number, ask: () => Promise<Answered<T>>): Promise<Answered<T>> {
  for (;;) {
    const answered = await ask();
    on.live();
    const limited = limitedFor(answered);
    if (limited === undefined || on.now() + limited >= until) {
      return answered;
    }
    await on.wait(limited);
    on.live();
  }
}

/**
 * Polls a pairing the joiner shows until the responder answers it, or its code stopped working with no one on it (`renew`). A
 * `rate_limited` is waited out: only an answered poll, or none reaching the backend, says the code lapsed open.
 */
export async function untilAnswered(on: JoinerWait, exp: number): Promise<Polled | "renew"> {
  let pause = JOINER_POLL_MS;
  for (;;) {
    await on.wait(pause);
    on.live();
    const isLapsed = on.now() >= exp;
    const polled = await on.poll();
    on.live();
    const limited = limitedFor(polled);
    pause = limited ?? JOINER_POLL_MS;
    if (polled.ok && polled.value.state !== "open") {
      return polled.value;
    }
    if (limited !== undefined) {
      continue;
    }
    if (isLapsed) {
      return "renew";
    }
    if (!polled.ok && polled.code !== "network") {
      throw new Ended(polled.code);
    }
  }
}

/**
 * Polls until the person approved (the poll that finds it so claims it) or said no. A `rate_limited` is waited out; past `until` the
 * pairing ends as `expired`, and after a minute of no answer at all as `network`.
 */
export async function untilApproved(on: JoinerWait, until: number): Promise<Polled> {
  let pause = JOINER_POLL_MS;
  let offlineSince: number | undefined;
  for (;;) {
    await on.wait(pause);
    on.live();
    const next = nextOnApproval(await on.poll());
    on.live();
    if (next instanceof Ended) {
      throw next;
    }
    if ("state" in next) {
      return next;
    }
    pause = next.pause;
    offlineSince = next.isOffline ? (offlineSince ?? on.now()) : undefined;
    if (offlineSince !== undefined && on.now() - offlineSince >= OFFLINE_MS) {
      throw new Ended("network");
    }
    if (on.now() >= until) {
      throw new Ended("expired");
    }
  }
}

/** What a poll while waiting on the person says: go on with what it gave, poll again after `pause` (unreached, or not), or end. */
function nextOnApproval(polled: Answered<Polled>): Polled | { readonly pause: number; readonly isOffline: boolean } | Ended {
  if (polled.ok) {
    return polled.value.state === "claimed" || polled.value.state === "declined" ? polled.value : { pause: JOINER_POLL_MS, isOffline: false };
  }
  const limited = limitedFor(polled);
  if (limited !== undefined) {
    return { pause: limited, isOffline: false };
  }
  if (polled.code === "network") {
    return { pause: JOINER_POLL_MS, isOffline: true };
  }
  return new Ended(polled.code === "pairing_not_found" ? "expired" : polled.code);
}
