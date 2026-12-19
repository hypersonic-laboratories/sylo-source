// A standalone server's own count of the edge's routes that take no credential, per source (`Services.sourceLimits`), where no Cloudflare binding
// counts them: the cloud's bindings' limit, and the proof's route's own, each route apart, in the edge process's memory alone. A restart of the edge
// starts every count afresh.
import type { CountedRoute, SourceLimits } from "./services.ts";

/** The cloud's bindings' `simple` limit, `PLACE_LIMIT`'s and `HOME_LIMIT`'s alike (`apps/edge/wrangler.jsonc`): 30 requests per source in 60 seconds. */
export const SOURCE_LIMIT = Object.freeze({ requests: 30, windowMs: 60_000 });

/**
 * The asks one source is given in a window on the route a server proves its identity on, which no cloud binding sets: more than the other routes' 30,
 * as a household or a carrier's shared address is one source and each of its phones asks before every connection and renewal. The windows are fixed
 * on the minute, so one source can make up to twice this in a few seconds across a window's edge, as on the other routes with theirs.
 */
export const PROOF_REQUESTS = 120;

/**
 * The sources one route counts at once in a window. Past it the source counted first in the window is dropped, which gives an asker nothing it doesn't
 * already hold: to push one source out it must bring this many new ones into the window, each with an allowance of its own.
 */
export const SOURCES_HELD = 10_000;

/**
 * The header the source is read from. The server's front door writes the connection's own address into it on every request it sends the edge, over
 * whatever a client sent (`apps/selfhost/src/caddyfile.ts`), as Cloudflare does in the cloud; the edge listens on loopback alone, behind that door.
 */
export const SOURCE_HEADER = "cf-connecting-ip";

/** What every value that is not one IP address counts as: the front door writes one on every request, so none of these came through it. */
const NOT_AN_ADDRESS = "other";

const IPV4 = /^(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(?:\.(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
/** The sixth group of an IPv4-mapped address (RFC 4291, 2.5.5.2), after five of zeros: the IPv4 address is the last two. */
const MAPPED_IPV4_GROUP = 0xffff;
/** The longest spelling of one IPv6 address, its IPv4 tail written out. */
const IPV6_LONGEST = 45;

/**
 * What a source is counted by: an IPv4 address as it is, an IPv4-mapped one as its IPv4 address, an IPv6 one by its /64 (one customer holds a whole /64,
 * and each address in it is free), and anything else as one source. Each key is short, so `SOURCES_HELD` bounds what a count holds.
 */
export function sourceOf(value: string | null): string {
  const text = (value ?? "").trim();
  if (IPV4.test(text)) {
    return text;
  }
  if (!text.includes(":") || text.includes("%") || text.length > IPV6_LONGEST) {
    return NOT_AN_ADDRESS;
  }
  let canonical: string;
  try {
    canonical = new URL(`http://[${text}]/`).hostname.slice(1, -1);
  } catch {
    return NOT_AN_ADDRESS;
  }
  // The URL parser writes every IPv6 address compressed and in lower case, an IPv4 tail as two hex groups: eight groups once `::` is filled in.
  const [head = "", tail = ""] = canonical.split("::");
  const front = head === "" ? [] : head.split(":");
  const back = tail === "" ? [] : tail.split(":");
  const groups = canonical.includes("::") ? [...front, ...Array.from({ length: 8 - front.length - back.length }, () => "0"), ...back] : front;
  const values = groups.map((group) => Number.parseInt(group, 16));
  if (values.slice(0, 5).every((group) => group === 0) && values[5] === MAPPED_IPV4_GROUP) {
    const [high = 0, low = 0] = values.slice(6);
    return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`;
  }
  return `${groups.slice(0, 4).join(":")}::/64`;
}

/** One route's counts in the window that began at `start`, by source, in the order each source was first counted in it. */
interface Window {
  readonly start: number;
  readonly counts: Map<string, number>;
}

export interface AddressLimitsOptions {
  /** The requests one source is given on a route in a window. */
  readonly requests: number;
  readonly windowMs: number;
  /** The sources one route counts at once. */
  readonly sources: number;
  /** The requests one source is given on the proof's route in a window; `requests` where none is said. */
  readonly proofRequests?: number;
}

/** Counts in fixed windows aligned to the epoch, per route: each window's counts go whole when the next begins, so none is kept past its own. */
export class AddressLimits implements SourceLimits {
  readonly #options: AddressLimitsOptions;
  readonly #routes = new Map<CountedRoute, Window>();

  constructor(options: AddressLimitsOptions = { ...SOURCE_LIMIT, sources: SOURCES_HELD, proofRequests: PROOF_REQUESTS }) {
    this.#options = options;
  }

  admit(route: CountedRoute, request: Request, now: number): boolean {
    const { counts } = this.#window(route, now);
    const source = sourceOf(request.headers.get(SOURCE_HEADER));
    const count = counts.get(source) ?? 0;
    if (count >= this.#given(route)) {
      return false;
    }
    if (count === 0 && counts.size >= this.#options.sources) {
      // A Map iterates in insertion order: its first key is the source first counted in this window.
      const first = counts.keys().next();
      if (first.done !== true) {
        counts.delete(first.value);
      }
    }
    counts.set(source, count + 1);
    return true;
  }

  waitMs(route: CountedRoute, now: number): number {
    // A clock that stepped back leaves the count in a window that ends more than a window from now: the wait said is that window at most.
    return Math.min(this.#options.windowMs, Math.max(0, this.#window(route, now).start + this.#options.windowMs - now));
  }

  /** How many sources `route` counts now. */
  held(route: CountedRoute, now: number): number {
    return this.#window(route, now).counts.size;
  }

  #given(route: CountedRoute): number {
    return route === "proof" ? (this.#options.proofRequests ?? this.#options.requests) : this.#options.requests;
  }

  // Only forward: a clock that steps back stays in the window it had reached, so no count is forgotten early.
  #window(route: CountedRoute, now: number): Window {
    const start = Math.floor(now / this.#options.windowMs) * this.#options.windowMs;
    const held = this.#routes.get(route);
    if (held !== undefined && held.start >= start) {
      return held;
    }
    const fresh: Window = { start, counts: new Map() };
    this.#routes.set(route, fresh);
    return fresh;
  }
}

// The one count of a standalone server's edge process: an address or a /64 and a number per source, nothing of any person and no key. Shared on purpose,
// as every request the process serves must meet the same count; the cloud's isolates hold it empty and never ask it.
// biome-ignore lint/plugin: the process's one count, shared on purpose (above).
const SERVER_LIMITS = new AddressLimits();

/** The count a standalone server's edge keeps: one for its process, as workerd runs the Worker and every object of it in one isolate. */
export function serverLimits(): SourceLimits {
  return SERVER_LIMITS;
}
