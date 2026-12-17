// The open edition's limits on sending sign-in codes: each is an email to an address the asker typed, so these keep a flood off the people at those
// addresses and off the operator's mail sender. Per source and per address in this backend's memory, and for the backend as a whole by the database's count.
import { sourceKey } from "../client-address.ts";
import type { CodeSendGate, GlobalCount, SendRefusal } from "../edition.ts";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export interface OpenSendLimits {
  /** Codes one source may ask for in a clock hour, to any addresses. */
  readonly sourceHour: number;
  /** Codes one source may ask for in a UTC day, to any addresses. */
  readonly sourceDay: number;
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
  // Below an address's own hour and day, so one source alone never uses up the codes of an address it does not hold; still room for a household
  // behind one address each signing in once, and for a code asked again.
  sourceHour: 4,
  sourceDay: 8,
  // A person asks again when a code is slow or mistyped; five is room for that, and the most mail one address gets in an hour.
  addressHour: 5,
  // The database's own day for one address (`MAX_CODES_PER_DAY`): no lower, or that rule would never be reached.
  addressDay: 10,
  // The most sign-in mail a flood across many addresses gets out of the backend, in an hour and in a day: room for a team signing up at once.
  overallHour: 100,
  overallDay: 500,
});

const LIMIT_NAMES = ["sourceHour", "sourceDay", "addressHour", "addressDay", "overallHour", "overallDay"] as const;

/**
 * The sources, and the addresses, one window counts at once: the asker picks both, an address on no list among them. Past it the key counted first in
 * the window is dropped, which hands that key's asks back and refuses nobody; to push one out an asker must bring this many new keys into the window,
 * each through a source's own limit. A listed and an unlisted address are held and dropped alike.
 */
export const SOURCES_HELD = 10_000;
export const ADDRESSES_HELD = 10_000;

// The database's counts slide, so room opens as old codes age out: these say when trying again is worth it, not when it surely succeeds.
const OVERALL_RETRY_SECONDS = { hour: 600, day: 3_600 } as const;

/**
 * Counts by key in a fixed window aligned to the epoch: they all start afresh with the next window, so none is kept past its own. At most `held` keys,
 * the one counted first in the window dropped for a new one past that.
 */
class FixedWindow {
  readonly #ms: number;
  readonly #held: number;
  #start = Number.NEGATIVE_INFINITY;
  #counts = new Map<string, number>();

  constructor(ms: number, held: number) {
    this.#ms = ms;
    this.#held = held;
  }

  count(key: string, now: number): number {
    this.#roll(now);
    return this.#counts.get(key) ?? 0;
  }

  add(key: string, now: number): void {
    const held = this.count(key, now);
    if (held === 0 && this.#counts.size >= this.#held) {
      // A Map iterates in insertion order: its first key is the one first counted in this window.
      const first = this.#counts.keys().next();
      if (first.done !== true) {
        this.#counts.delete(first.value);
      }
    }
    this.#counts.set(key, held + 1);
  }

  /** How many keys the window holds now. */
  size(now: number): number {
    this.#roll(now);
    return this.#counts.size;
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

/** An hour's window and a day's over one kind of key, each holding at most `held` keys, and the refusal once either holds `hour` or `day` counts of a key. */
class HourAndDay {
  readonly #hour: FixedWindow;
  readonly #day: FixedWindow;

  constructor(held: number) {
    this.#hour = new FixedWindow(HOUR_MS, held);
    this.#day = new FixedWindow(DAY_MS, held);
  }

  /** The keys the hour's window holds and the day's. */
  held(now: number): { readonly hour: number; readonly day: number } {
    return { hour: this.#hour.size(now), day: this.#day.size(now) };
  }

  /** The seconds to wait once the key's hour or day is full, or undefined. Waiting out the day also waits out its hour, so the day's is told first. */
  full(key: string, now: number, hour: number, day: number): number | undefined {
    if (this.#day.count(key, now) >= day) {
      return this.#day.retryAfter(now);
    }
    return this.#hour.count(key, now) >= hour ? this.#hour.retryAfter(now) : undefined;
  }

  add(key: string, now: number): void {
    this.#hour.add(key, now);
    this.#day.add(key, now);
  }

  undo(key: string, now: number): void {
    this.#hour.undo(key, now);
    this.#day.undo(key, now);
  }
}

/**
 * One backend's counts of the codes asked for from each source and for each address, a standalone server's unlisted addresses' asks among them. Only
 * an ask that goes on is counted, and each window holds at most `SOURCES_HELD` sources and `ADDRESSES_HELD` addresses. The source is the requester's
 * address, which is the connection's unless the deployment names a header its front door writes (`../client-address.ts`): one the asker could choose
 * would hand them a new source with every ask.
 */
export class OpenSendCounts implements CodeSendGate {
  readonly limits: OpenSendLimits;
  readonly #sources = new HourAndDay(SOURCES_HELD);
  readonly #addresses = new HourAndDay(ADDRESSES_HELD);

  // A limit that is not a whole number above zero (Infinity, NaN, a fraction, none) would let every send through, so it stops the backend's start.
  // Each is read once into the gate's own frozen copy, which is what is checked: the caller's object, changed or a getter, can't lift one later.
  constructor(given: OpenSendLimits = OPEN_SEND_LIMITS) {
    const limits: OpenSendLimits = Object.freeze({
      sourceHour: given.sourceHour,
      sourceDay: given.sourceDay,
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
   * Counts an ask for a code to `email` as the route normalized it, nothing folded, from `source` (an IPv6 one by its /64, `sourceKey`), and the
   * refusal that stops it, or undefined; a refused ask is not counted. The source is asked first, so a source past its limit costs no address any of
   * its allowance. An ask with no source counts toward no source's limit. The review address sends no email and has its own day in the database
   * (`REVIEW_CODES_PER_DAY`), so it is neither limited nor counted.
   */
  ask(source: string | undefined, email: string, now: number, review: boolean): SendRefusal | undefined {
    if (review) {
      return undefined;
    }
    const from = source === undefined ? undefined : sourceKey(source);
    const sourceWait = from === undefined ? undefined : this.#sources.full(from, now, this.limits.sourceHour, this.limits.sourceDay);
    if (sourceWait !== undefined) {
      return { limit: "source", retryAfter: sourceWait };
    }
    const addressWait = this.#addresses.full(email, now, this.limits.addressHour, this.limits.addressDay);
    if (addressWait !== undefined) {
      return { limit: "address", retryAfter: addressWait };
    }
    if (from !== undefined) {
      this.#sources.add(from, now);
    }
    this.#addresses.add(email, now);
    return undefined;
  }

  /** The email for an ask that went on went nowhere, or the backend's limit stopped it: the address is not charged for it. */
  refused(email: string, now: number): void {
    this.#addresses.undo(email, now);
  }

  /** How many sources and addresses the hour's and the day's windows hold now. */
  held(now: number): {
    readonly sources: { readonly hour: number; readonly day: number };
    readonly addresses: { readonly hour: number; readonly day: number };
  } {
    return { sources: this.#sources.held(now), addresses: this.#addresses.held(now) };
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

  /** Nobody is stopped by source at the review address here: its own pause, in the database, is what holds. */
  reviewStopped(_source: string | undefined, _now: number): number | undefined {
    return undefined;
  }

  reviewWrong(_source: string | undefined, _now: number): void {}
}
