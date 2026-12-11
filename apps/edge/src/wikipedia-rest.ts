// What Wikipedia asks of a client of its services: a User-Agent that names the client and where to reach its makers, which the guarded fetch sends on
// every request (`USER_AGENT`), and a pause when the service asks for one. A 429, or a failure of the service that says when to come back (Retry-After),
// rests every lookup of this object's (a page's picture, a page's identity, a document's picture) until then, or for `REST_MS` when it names no time.
// No count and no ledger: one time in this object's memory, so an object started again asks once more, and rests again if it is told to.
import type { GuardedFetch } from "@sylo/cli/guarded-fetch";

/** How long the lookups rest after a 429 that names no time. */
export const REST_MS = 10 * 60_000;
/** The longest rest a Retry-After is taken at: a date far off, or a number that is no time, is read as this. */
export const REST_MAX_MS = 24 * 60 * 60_000;

/** A request not made because the service asked for a pause: no answer about the page, which is looked up again later. */
export class WikipediaResting extends Error {
  constructor() {
    super("wikipedia resting");
    this.name = "WikipediaResting";
  }
}

/** The pause a Retry-After asks for, in milliseconds from `now`: seconds, or an HTTP date; undefined when there is none or it can't be read. */
export function retryAfterMs(value: string | null | undefined, now: number): number | undefined {
  const text = (value ?? "").trim();
  if (text === "") {
    return undefined;
  }
  if (/^\d+$/u.test(text)) {
    return Number(text) * 1000;
  }
  const at = Date.parse(text);
  return Number.isNaN(at) ? undefined : at - now;
}

export class WikipediaRest {
  readonly #now: () => number;
  #until = 0;

  constructor(now: () => number) {
    this.#now = now;
  }

  /** Whether the service asked for a pause that has not ended. */
  resting(): boolean {
    return this.#now() < this.#until;
  }

  /** `fetch`, told of every answer so a pause is kept; undefined while resting, when nothing is looked up. */
  held(fetch: GuardedFetch): GuardedFetch | undefined {
    if (this.resting()) {
      return undefined;
    }
    return async (url, options) => {
      // a request of a lookup that began before the pause is not made either
      if (this.resting()) {
        throw new WikipediaResting();
      }
      const result = await fetch(url, options);
      const after = retryAfterMs(result.headers?.get("retry-after"), this.#now());
      if (result.status === 429 || (result.status >= 500 && after !== undefined)) {
        this.#rest(after ?? REST_MS);
      }
      return result;
    };
  }

  #rest(ms: number): void {
    const until = this.#now() + Math.min(Math.max(ms, 0), REST_MAX_MS);
    this.#until = Math.max(this.#until, until);
  }
}
