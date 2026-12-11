// The pairing routes' simplest limits (docs/specs/backend-api/v1.md, rules 127 and 130): a joiner's requests per source address, and an app
// user's lookups that found nothing. Counted in this process's memory for a minute, and kept nowhere else, so they hold only while the
// backend runs one instance.
import { PAIRING_JOINER_PER_MINUTE } from "@sylo/protocol/api/pairing";
import type { PairingGate } from "../edition.ts";

const WINDOW_MS = 60_000;
/** Past this many keys, a window drops the keys whose counts have all left the minute, at most once a minute. */
const PRUNE_ABOVE = 10_000;

/** What one key counted in the last minute: when, and how much each counted. */
interface Counted {
  readonly at: number;
  readonly weight: number;
}

/**
 * Counts by key over a sliding minute, toward `limit`. Every request is counted, a refused one too, so a key keeps only the newest counts that
 * still put it past its limit: a source hammered at a thousand a second holds as little, and costs as little to count, as one past it by one.
 */
export class MinuteCounts {
  readonly #limit: number;
  readonly #counts = new Map<string, Counted[]>();
  #pruned = 0;

  constructor(limit: number) {
    this.#limit = limit;
  }

  /** Counts `weight` for a key, and answers its total over the last minute, this included (past the limit, at least the limit and one). */
  add(key: string, now: number, weight = 1): number {
    const kept = this.#current(key, now);
    kept.push({ at: now, weight });
    let total = kept.reduce((sum, counted) => sum + counted.weight, 0);
    while (kept.length > 1 && total - (kept[0]?.weight ?? 0) > this.#limit) {
      total -= kept.shift()?.weight ?? 0;
    }
    this.#counts.set(key, kept);
    this.#prune(now);
    return total;
  }

  /** A key's total over the last minute. */
  total(key: string, now: number): number {
    return this.#current(key, now).reduce((total, counted) => total + counted.weight, 0);
  }

  /**
   * Whole seconds until one more count of a key stays within the limit: what `Retry-After` says. The oldest count leaving frees no room when the
   * refused requests were counted too, or when a lookup that found nothing counted 5: the counts held must fall below the limit, which is when
   * the newest ones that reach it, counted from the newest, have left.
   */
  retryAfter(key: string, now: number): number {
    const kept = this.#current(key, now);
    let held = 0;
    let freed = now;
    for (let index = kept.length - 1; index >= 0; index--) {
      const counted = kept[index];
      held += counted?.weight ?? 0;
      if (counted !== undefined && held >= this.#limit) {
        freed = counted.at;
        break;
      }
    }
    return Math.max(1, Math.ceil((freed + WINDOW_MS - now) / 1000));
  }

  #current(key: string, now: number): Counted[] {
    return (this.#counts.get(key) ?? []).filter((counted) => counted.at > now - WINDOW_MS);
  }

  #prune(now: number): void {
    if (this.#counts.size <= PRUNE_ABOVE || now - this.#pruned < WINDOW_MS) {
      return;
    }
    this.#pruned = now;
    for (const [key, counts] of this.#counts) {
      if (counts.every((counted) => counted.at <= now - WINDOW_MS)) {
        this.#counts.delete(key);
      }
    }
  }
}

/** The limits rules 127 and 130 set (provisional), which a test may raise. */
export interface PairingLimits {
  /** A joiner's requests a minute from one source address, a lookup that found nothing counting 5. */
  readonly joinerPerMinute: number;
  /** An app user's lookups that found nothing in a minute, after which their lookups are refused. */
  readonly failedLookupsPerMinute: number;
}

export const PAIRING_LIMITS: PairingLimits = { joinerPerMinute: PAIRING_JOINER_PER_MINUTE, failedLookupsPerMinute: 10 };
/** What a lookup that finds nothing counts toward its source's limit, in all (rule 130). */
export const FAILED_LOOKUP_WEIGHT = 5;

/** The counts the pairing routes keep, for one backend process. */
export class PairingCounts implements PairingGate {
  readonly limits: PairingLimits;
  readonly #sources: MinuteCounts;
  readonly #lookups: MinuteCounts;

  constructor(limits: PairingLimits = PAIRING_LIMITS) {
    this.limits = limits;
    this.#sources = new MinuteCounts(limits.joinerPerMinute);
    this.#lookups = new MinuteCounts(limits.failedLookupsPerMinute);
  }

  /** Counts a joiner's request from a source; the seconds to wait when it is past the limit, or undefined. */
  joiner(source: string, now: number): number | undefined {
    return this.#sources.add(source, now) > this.limits.joinerPerMinute ? this.#sources.retryAfter(source, now) : undefined;
  }

  /** A joiner's lookup found nothing: the request counts 5 in all (rule 130). */
  joinerMissed(source: string, now: number): void {
    this.#sources.add(source, now, FAILED_LOOKUP_WEIGHT - 1);
  }

  /** The seconds an app user waits before looking up again, once 10 of their lookups found nothing in a minute; undefined before. */
  appLookup(user: string, now: number): number | undefined {
    return this.#lookups.total(user, now) >= this.limits.failedLookupsPerMinute ? this.#lookups.retryAfter(user, now) : undefined;
  }

  appMissed(user: string, now: number): void {
    this.#lookups.add(user, now);
  }
}
