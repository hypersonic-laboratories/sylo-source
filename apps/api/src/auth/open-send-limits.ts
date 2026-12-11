// The open edition's limits on sending sign-in codes: each is an email to an address the asker typed, so these keep a flood off the people at those
// addresses and off the operator's mail sender. Per address in this backend's memory, and for the backend as a whole by the database's count.
import type { CodeSendGate, GlobalCount, SendRefusal } from "../edition.ts";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export interface OpenSendLimits {
  /** Codes one address may be sent in a clock hour. */
  readonly addressHour: number;
  /** Codes one address may be sent in a UTC day. */
  readonly addressDay: number;
  /** Codes the backend may have sent in the last hour, to anyone, before it sends no more. */
  readonly overallHour: number;
  /** Codes the backend may have sent in the last day, to anyone, before it sends no more. */
  readonly overallDay: number;
}

export const OPEN_SEND_LIMITS: OpenSendLimits = Object.freeze({
  // A person asks again when a code is slow or mistyped; five is room for that, and the most mail one address gets in an hour.
  addressHour: 5,
  // The database's own day for one address (`MAX_CODES_PER_DAY`): no lower, or that rule would never be reached.
  addressDay: 10,
  // The most sign-in mail a flood across many addresses gets out of the backend, in an hour and in a day: room for a team signing up at once.
  overallHour: 100,
  overallDay: 500,
});

const LIMIT_NAMES = ["addressHour", "addressDay", "overallHour", "overallDay"] as const;

// The database's counts slide, so room opens as old codes age out: these say when trying again is worth it, not when it surely succeeds.
const OVERALL_RETRY_SECONDS = { hour: 600, day: 3_600 } as const;

/** Counts by key in a fixed window aligned to the epoch: they all start afresh with the next window, so none is kept past its own. */
class FixedWindow {
  readonly #ms: number;
  #start = Number.NEGATIVE_INFINITY;
  #counts = new Map<string, number>();

  constructor(ms: number) {
    this.#ms = ms;
  }

  count(key: string, now: number): number {
    this.#roll(now);
    return this.#counts.get(key) ?? 0;
  }

  add(key: string, now: number): void {
    const held = this.count(key, now);
    this.#counts.set(key, held + 1);
  }

  /** Takes back one count of `key` in the current window; a key it holds none of is left as it is. */
  undo(key: string, now: number): void {
    const held = this.count(key, now);
    if (held > 1) {
      this.#counts.set(key, held - 1);
    } else {
      this.#counts.delete(key);
    }
  }

  /** Whole seconds until the current window ends: what `Retry-After` says. */
  retryAfter(now: number): number {
    this.#roll(now);
    return Math.max(1, Math.ceil((this.#start + this.#ms - now) / 1000));
  }

  // Only forward: a clock that steps back stays in the window it had reached, so no count is forgotten early.
  #roll(now: number): void {
    const start = Math.floor(now / this.#ms) * this.#ms;
    if (start > this.#start) {
      this.#start = start;
      this.#counts = new Map();
    }
  }
}

/** One backend's counts of the codes asked for each address. Only an ask that goes on is counted, so the memory holds about a day's codes sent. */
export class OpenSendCounts implements CodeSendGate {
  readonly limits: OpenSendLimits;
  readonly #hour = new FixedWindow(HOUR_MS);
  readonly #day = new FixedWindow(DAY_MS);

  // A limit that is not a whole number above zero (Infinity, NaN, a fraction, none) would let every send through, so it stops the backend's start.
  // Each is read once into the gate's own frozen copy, which is what is checked: the caller's object, changed or a getter, can't lift one later.
  constructor(given: OpenSendLimits = OPEN_SEND_LIMITS) {
    const limits: OpenSendLimits = Object.freeze({
      addressHour: given.addressHour,
      addressDay: given.addressDay,
      overallHour: given.overallHour,
      overallDay: given.overallDay,
    });
    const unlimited = LIMIT_NAMES.filter((name) => !(Number.isSafeInteger(limits[name]) && limits[name] > 0));
    if (unlimited.length > 0) {
      throw new RangeError(`every send limit must be a whole number above zero: ${unlimited.join(", ")}`);
    }
    this.limits = limits;
  }

  /**
   * Counts an ask for a code to `email` as the route normalized it, nothing folded, and the refusal that stops it, or undefined; a refused ask is not
   * counted. The review address sends no email and has its own day in the database (`REVIEW_CODES_PER_DAY`), so it is neither limited nor counted.
   * The source is not counted: a backend with no proxy in front of it takes `x-real-ip` from the asker, who would then choose their own key.
   */
  ask(_source: string | undefined, email: string, now: number, review: boolean): SendRefusal | undefined {
    if (review) {
      return undefined;
    }
    const dayFull = this.#day.count(email, now) >= this.limits.addressDay;
    if (dayFull || this.#hour.count(email, now) >= this.limits.addressHour) {
      // Waiting out the day also waits out its hour.
      return { limit: "address", retryAfter: dayFull ? this.#day.retryAfter(now) : this.#hour.retryAfter(now) };
    }
    this.#hour.add(email, now);
    this.#day.add(email, now);
    return undefined;
  }

  /** The email for an ask that went on went nowhere, or the backend's limit stopped it: the address is not charged for it. */
  refused(email: string, now: number): void {
    this.#hour.undo(email, now);
    this.#day.undo(email, now);
  }

  /** The refusal for the backend as a whole, from the database's count of codes sent, or undefined; the day's first, as its wait is the longer. */
  overall(sent: GlobalCount): SendRefusal | undefined {
    if (sent.day >= this.limits.overallDay) {
      return { limit: "global", retryAfter: OVERALL_RETRY_SECONDS.day };
    }
    if (sent.hour >= this.limits.overallHour) {
      return { limit: "global", retryAfter: OVERALL_RETRY_SECONDS.hour };
    }
    return undefined;
  }

  /** Nobody is stopped by source here, for the reason `ask` counts none: the review address's own pause, in the database, is what holds. */
  reviewStopped(_source: string | undefined, _now: number): number | undefined {
    return undefined;
  }

  reviewWrong(_source: string | undefined, _now: number): void {}
}
