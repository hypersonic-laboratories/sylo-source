// The fetch a handler gets: public http and https addresses only, redirects followed by hand and checked at every hop, and caps on time and
// bytes. It runs without DNS, so it can't see where a public name resolves to; `hostProblem` says what that leaves to the platform's network.
import { type HostProblem, hostProblem } from "./address.ts";
import type { ModelError } from "./output.ts";

/** The platform's `fetch`, narrowed to what the guard uses, so this package needs neither runtime's types. */
export type PlatformFetch = (url: string, init: PlatformRequest) => Promise<PlatformResponse>;

export interface PlatformRequest {
  readonly method: "GET" | "POST";
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  readonly redirect: "manual";
  readonly signal: AbortSignal;
}

export interface PlatformResponse {
  readonly status: number;
  readonly headers: { get(name: string): string | null };
  readonly body: ByteStream | null;
}

export interface ByteStream {
  getReader(): ByteReader;
  cancel(reason?: unknown): Promise<void>;
}

export interface ByteReader {
  read(): Promise<{ readonly done: false; readonly value: Uint8Array } | { readonly done: true; readonly value?: undefined }>;
  cancel(reason?: unknown): Promise<void>;
}

export interface FetchOptions {
  /** The run's signal: when it aborts, the fetch rejects with its reason, never with a `FetchError`. */
  readonly signal: AbortSignal;
  /** The `accept` header; none is sent without it. */
  readonly accept?: string;
  /** Read at most this many bytes of the body, never more than the guard's own limit. */
  readonly maxBytes?: number;
  /**
   * Asked of every address before it is requested, the first and each redirect's (`hop` 0 for the address asked for, n for the nth redirect),
   * after the guard's own checks have passed it. False refuses the fetch as `host_not_allowed` at that hop, so a caller with stricter rules than
   * "any public address" holds every hop to them and not only the first.
   */
  readonly vet?: (address: string, hop: number) => boolean;
  /**
   * Stop reading once the body holds this text (letters of either case), the chunk that completed it included: a caller that wants a page's head
   * reads no further than its end. The result is then `truncated`, as with the byte cap.
   */
  readonly stopAfter?: string;
  /** A POST with this body and these headers (an app's own request, listed origin only); a redirect of a POST is refused, not followed as a GET. Absent: a plain GET. */
  readonly post?: { readonly body?: string; readonly headers: Readonly<Record<string, string>>; readonly method?: "GET" | "POST" };
}

export interface FetchResult {
  /** The address that answered, after redirects, as the URL parser writes it. */
  readonly url: string;
  readonly status: number;
  readonly contentType: string | undefined;
  readonly body: Uint8Array;
  /** The body was longer than the byte limit, and `body` holds only its start. */
  readonly truncated: boolean;
  /** The headers of the response that answered: a reader asks them of the site's own answer, such as a challenge its bot protection marks. */
  readonly headers?: { get(name: string): string | null };
}

/** Whether a URL's hostname is a public name or address, by the guard's own rule: what a stored picture address is held to before anything fetches it. */
export function publicHost(hostname: string): boolean {
  return hostProblem(hostname) === undefined;
}

export type GuardedFetch = (url: string, options: FetchOptions) => Promise<FetchResult>;

export interface FetchLimits {
  /** The most body bytes one fetch reads. */
  readonly maxBytes: number;
  /** The most time one fetch takes, redirects and body included. */
  readonly timeoutMs: number;
  readonly maxRedirects: number;
}

export const FETCH_LIMITS: FetchLimits = Object.freeze({ maxBytes: 2 * 1024 * 1024, timeoutMs: 20_000, maxRedirects: 5 });

/**
 * Sent on every request, each redirect included: it names Sylo and the page that says what it fetches and how to reach us, and stays the same so
 * a site can recognise it. Crawlers' `Mozilla/5.0 (compatible; ...)` form, which claims to be no browser.
 */
export const USER_AGENT = "Mozilla/5.0 (compatible; Sylo/1.0; +https://sylo.im/fetcher)";

export interface GuardedFetchParts {
  readonly fetch: PlatformFetch;
  /** A signal that aborts after `ms`: the platform's `AbortSignal.timeout`, or a test's own. */
  readonly timeout: (ms: number) => AbortSignal;
  readonly limits?: FetchLimits;
}

export const FETCH_ERROR_CODES = [
  "invalid_url",
  "scheme_not_allowed",
  "credentials_in_url",
  "host_not_allowed",
  "address_not_allowed",
  "invalid_redirect",
  "too_many_redirects",
  "timeout",
  "network",
] as const;
export type FetchErrorCode = (typeof FETCH_ERROR_CODES)[number];

/** A fetch the guard refused or that failed. Its message holds only the code: never the address, which may be the person's data. */
export class FetchError extends Error {
  readonly code: FetchErrorCode;
  /** 0 for the address asked for, n for the nth redirect. */
  readonly hop: number;

  constructor(code: FetchErrorCode, options: { readonly hop: number; readonly cause?: unknown }) {
    super(`fetch failed: ${code}`, Object.hasOwn(options, "cause") ? { cause: options.cause } : undefined);
    this.name = "FetchError";
    this.code = code;
    this.hop = options.hop;
  }
}

const REDIRECT_STATUSES: readonly number[] = [301, 302, 303, 307, 308];

function requestOf(headers: Readonly<Record<string, string>>, signal: AbortSignal, post: FetchOptions["post"]): PlatformRequest {
  if (post === undefined) {
    return { method: "GET", headers, redirect: "manual", signal };
  }
  return { method: post.method ?? "POST", headers, redirect: "manual", signal, ...(post.body === undefined ? {} : { body: post.body }) };
}

function headersOf(options: FetchOptions): Record<string, string> {
  return { "user-agent": USER_AGENT, ...(options.accept === undefined ? {} : { accept: options.accept }), ...options.post?.headers };
}

/** A redirect is followed up to the limit; a POST's is refused, as following it as a GET would send the app's request somewhere it did not name. */
function mayFollow(hop: number, most: number, post: FetchOptions["post"]): void {
  if (post !== undefined) {
    throw new FetchError("invalid_redirect", { hop: hop + 1 });
  }
  if (hop === most) {
    throw new FetchError("too_many_redirects", { hop: hop + 1 });
  }
}

export function guardedFetch(parts: GuardedFetchParts): GuardedFetch {
  const limits = parts.limits ?? FETCH_LIMITS;
  return async (url, options) => {
    const signal = AbortSignal.any([options.signal, parts.timeout(limits.timeoutMs)]);
    const maxBytes = Math.min(options.maxBytes ?? limits.maxBytes, limits.maxBytes);
    const headers = headersOf(options);
    let target = checkTarget(url, undefined, 0, options.vet);
    for (let hop = 0; ; hop++) {
      const href = target.href;
      const request = requestOf(headers, signal, options.post);
      const response = await step(() => untilAborted(parts.fetch(href, request), signal), options.signal, signal, hop);
      const location = REDIRECT_STATUSES.includes(response.status) ? response.headers.get("location") : null;
      if (location === null) {
        const { body, truncated } = await step(() => readCapped(response.body, maxBytes, signal, options.stopAfter), options.signal, signal, hop);
        return {
          url: href,
          status: response.status,
          contentType: response.headers.get("content-type") ?? undefined,
          body,
          truncated,
          headers: response.headers,
        };
      }
      discard(response.body);
      mayFollow(hop, limits.maxRedirects, options.post);
      target = checkTarget(location, href, hop + 1, options.vet);
    }
  };
}

/** What the model sees for a fetch error: fixed words only, since the address may be injected text or the person's data. */
export function fetchModelError(error: FetchError): ModelError {
  const redirected = error.hop > 0;
  switch (error.code) {
    case "invalid_url":
      return { code: "invalid_flag_value", message: "That isn't a web address.", hint: "Give the whole address, starting with https://." };
    case "scheme_not_allowed":
    case "credentials_in_url":
    case "host_not_allowed":
    case "address_not_allowed":
      return redirected
        ? { code: "not_allowed", message: "The page redirected to an address that can't be fetched." }
        : { code: "not_allowed", message: refusal(error.code) };
    case "invalid_redirect":
      return { code: "unavailable", message: "The page redirected to an address that isn't valid." };
    case "too_many_redirects":
      return { code: "limit_reached", message: "The page redirected too many times." };
    case "timeout":
      return { code: "unavailable", message: "The site didn't answer in time." };
    case "network":
      return { code: "unavailable", message: "The site couldn't be reached." };
  }
}

function refusal(code: "scheme_not_allowed" | "credentials_in_url" | HostProblem): string {
  switch (code) {
    case "scheme_not_allowed":
      return "Only http and https addresses can be fetched.";
    case "credentials_in_url":
      return "Addresses with a user name or password can't be fetched.";
    case "host_not_allowed":
    case "address_not_allowed":
      return "Only public web addresses can be fetched.";
  }
}

// Every hop is parsed and checked the same way, and the parser's own writing of it is what gets fetched, so the check and the request agree.
function checkTarget(url: string, base: string | undefined, hop: number, vet: FetchOptions["vet"]): URL {
  let target: URL;
  try {
    target = new URL(url, base);
  } catch (error) {
    throw new FetchError(hop === 0 ? "invalid_url" : "invalid_redirect", { hop, cause: error });
  }
  if (target.protocol !== "http:" && target.protocol !== "https:") {
    throw new FetchError("scheme_not_allowed", { hop });
  }
  if (target.username !== "" || target.password !== "") {
    throw new FetchError("credentials_in_url", { hop });
  }
  const problem = hostProblem(target.hostname);
  if (problem !== undefined) {
    throw new FetchError(problem, { hop });
  }
  if (vet !== undefined && !vet(target.href, hop)) {
    throw new FetchError("host_not_allowed", { hop });
  }
  return target;
}

// Runs one network step. A stopped run rejects as the run's own abort; anything else becomes a timeout or a network failure.
async function step<T>(work: () => Promise<T>, caller: AbortSignal, signal: AbortSignal, hop: number): Promise<T> {
  try {
    return await work();
  } catch (error) {
    if (caller.aborted) {
      throw error;
    }
    throw new FetchError(signal.aborted ? "timeout" : "network", { hop, cause: error });
  }
}

// Settles with `work`, or rejects as soon as `signal` aborts, so a platform call that ignores its signal can't outlive the time cap.
function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    if (signal.aborted) {
      abort();
    }
    signal.addEventListener("abort", abort, { once: true });
    work.then(
      (value) => {
        signal.removeEventListener("abort", abort);
        resolve(value);
      },
      (error: unknown) => {
        signal.removeEventListener("abort", abort);
        reject(error);
      },
    );
  });
}

/** Whether the marker, a lower-case text, has now been read: it is looked for across chunk edges too, in the bytes taken as Latin-1. */
function markerReader(marker: string | undefined): (chunk: Uint8Array) => boolean {
  const stop = marker?.toLowerCase() ?? "";
  const latin1 = new TextDecoder("latin1");
  let carry = "";
  return (chunk) => {
    if (stop === "") {
      return false;
    }
    const seen = carry + latin1.decode(chunk).toLowerCase();
    carry = stop.length > 1 ? seen.slice(-(stop.length - 1)) : "";
    return seen.includes(stop);
  };
}

async function readCapped(
  stream: ByteStream | null,
  maxBytes: number,
  signal: AbortSignal,
  stopAfter?: string,
): Promise<{ body: Uint8Array; truncated: boolean }> {
  if (stream === null) {
    return { body: new Uint8Array(0), truncated: false };
  }
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  const markedBy = markerReader(stopAfter);
  let size = 0;
  try {
    for (;;) {
      const next = await untilAborted(reader.read(), signal);
      if (next.done) {
        return { body: concat(chunks, size), truncated: false };
      }
      const room = maxBytes - size;
      if (next.value.byteLength > room) {
        chunks.push(next.value.subarray(0, room));
        return { body: concat(chunks, maxBytes), truncated: true };
      }
      chunks.push(next.value);
      size += next.value.byteLength;
      if (markedBy(next.value)) {
        return { body: concat(chunks, size), truncated: true };
      }
    }
  } finally {
    // Stops the download past the cap, on a timeout and when the run stops; after a whole body it does nothing.
    reader.cancel().catch(ignore);
  }
}

function discard(stream: ByteStream | null): void {
  stream?.cancel().catch(ignore);
}

function concat(chunks: readonly Uint8Array[], size: number): Uint8Array {
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

function ignore(): void {
  // A body that can't be cancelled is already closed or failed: either way nothing more arrives.
}
