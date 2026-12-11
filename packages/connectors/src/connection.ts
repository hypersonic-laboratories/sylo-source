// A connection's calls to its provider's API (connectors spec, rule 24; commands spec, rule 46). A handler gets one of these for one call: it
// attaches the access token itself, only to the provider's `api` origins, follows no redirect, keeps to the caps of a handler's fetch, and renews
// the token when it is about to expire or the provider answers 401. The tokens live in its private fields and nowhere a handler can reach.
import type { PermissionLevel, ProviderData } from "./definition.ts";

/** A token this close to its expiry is renewed before a call (rule 24). */
export const RENEW_BEFORE_MS = 60_000;
/** The caps of a handler's own fetch (packages/cli's FETCH_LIMITS): the most body bytes read, and the most time one call takes. */
export const CALL_LIMITS = Object.freeze({ maxBytes: 2 * 1024 * 1024, timeoutMs: 20_000, uploadTimeoutMs: 90_000 });

const METHOD = /^(?:GET|HEAD|POST|PUT|PATCH|DELETE)$/;

/** A request for the provider's API, as a handler writes it: never with a token of its own. */
export interface ProviderRequest {
  readonly method: string;
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  /** Text, or bytes for an upload. */
  readonly body?: string | Uint8Array;
}

/** The provider's answer as it came, its body cut at the cap: outside content, which the handler makes a result of its own words from. */
export interface ProviderResponse {
  readonly status: number;
  /** Lowercase names. */
  readonly headers: Readonly<Record<string, string>>;
  readonly text: string;
  readonly truncated: boolean;
}

/** The platform's fetch, narrowed to what a call uses; whoever builds a connection hands in its own. */
export type ApiFetch = (
  url: string,
  init: {
    readonly method: string;
    readonly headers: Readonly<Record<string, string>>;
    readonly body?: string | Uint8Array;
    readonly redirect: "manual";
    readonly signal: AbortSignal;
  },
) => Promise<ApiResponse>;

export interface ApiResponse {
  readonly status: number;
  readonly headers: { forEach(callback: (value: string, name: string) => void): void };
  readonly body: ByteStream | null;
}

export interface ByteStream {
  getReader(): {
    read(): Promise<{ readonly done: false; readonly value: Uint8Array } | { readonly done: true; readonly value?: undefined }>;
    cancel(reason?: unknown): Promise<void>;
  };
}

/** One set of a connection's tokens: its generation (rule 12), the access token and when it expires. */
export interface AccessTokens {
  readonly generation: number;
  readonly access: string;
  readonly accessExpires: number;
}

/** What renewing gave: the new tokens, or `not_connected` for a connection that lapsed and `unavailable` for anything else (rules 25 and 26). */
export type Renewed = { readonly ok: true; readonly tokens: AccessTokens } | { readonly ok: false; readonly code: "not_connected" | "unavailable" };

/** What a connection needs from where it runs: fetch, a clock, and renewing its tokens, which runs at most once at a time per connection. */
export interface ConnectionHost {
  readonly fetch: ApiFetch;
  readonly now: () => number;
  /** Renews the tokens of generation `from`, or hands back newer ones another call renewed meanwhile. */
  renew(from: number): Promise<Renewed>;
}

/**
 * Why a call didn't reach the provider, in the commands spec's codes; never with anything of the request, the answer or a token.
 * `limit_reached` is a cap of ours or of the backend's service, which refused the request before it left.
 */
export type CallFailureCode = "internal_error" | "not_connected" | "unavailable" | "limit_reached";

/** Which of our own caps refused a `limit_reached` request: the person's minute or day of calls, or the account's day of paid work. */
export type CallLimit = "minute" | "day" | "account";

export class CallFailure extends Error {
  readonly code: CallFailureCode;
  /**
   * Whether the request certainly never reached the provider: the connection refused it, or its token couldn't be renewed before it went or
   * after a 401. A request that failed on its way may have reached it, which a call that takes no idempotency key must say (commands spec,
   * rule 40).
   */
  readonly unsent: boolean;
  /** For a `limit_reached` that one of our own caps made, which one; none for the provider's or Composio's own refusal. */
  readonly limit: CallLimit | undefined;

  constructor(code: CallFailureCode, options?: ErrorOptions & { readonly unsent?: boolean; readonly limit?: CallLimit }) {
    super(`the provider call failed: ${code}`, options);
    this.name = "CallFailure";
    this.code = code;
    this.unsent = options?.unsent === true;
    this.limit = options?.limit;
  }
}

/** One of the person's connections as a handler sees it: what it is, and a way to call its provider. */
export interface ConnectionView {
  readonly id: string;
  readonly provider: string;
  readonly label: string;
  readonly level: PermissionLevel;
  /** The classes its calls may be of (rule 88): allowed by its permissions and covered by its grant. Absent, those at or below `level`. */
  readonly allow?: readonly PermissionLevel[];
}

export class ProviderConnection implements ConnectionView {
  readonly id: string;
  readonly provider: string;
  readonly label: string;
  readonly level: PermissionLevel;
  readonly #definition: ProviderData;
  readonly #host: ConnectionHost;
  #tokens: AccessTokens;

  constructor(view: ConnectionView, definition: ProviderData, tokens: AccessTokens, host: ConnectionHost) {
    this.id = view.id;
    this.provider = view.provider;
    this.label = view.label;
    this.level = view.level;
    this.#definition = definition;
    this.#tokens = tokens;
    this.#host = host;
    Object.freeze(this);
  }

  /**
   * Sends `request` with the access token, renewing it first when it expires within a minute, and once more after a 401 (rule 24). A request
   * for anywhere but an `api` origin, or carrying its own `Authorization`, is a handler's bug: `internal_error`, and nothing is sent.
   */
  async call(request: ProviderRequest, signal: AbortSignal): Promise<ProviderResponse> {
    if (!this.#isAllowed(request)) {
      throw new CallFailure("internal_error", { unsent: true });
    }
    signal.throwIfAborted();
    if (this.#canRenew && this.#tokens.accessExpires - this.#host.now() < RENEW_BEFORE_MS) {
      await this.#renew();
    }
    const first = await this.#send(request, signal);
    if (first.status !== 401 || !this.#canRenew) {
      return first;
    }
    await this.#renew();
    return this.#send(request, signal);
  }

  get #canRenew(): boolean {
    return this.#definition.refresh !== "none";
  }

  #isAllowed(request: ProviderRequest): boolean {
    const headers = Object.keys(request.headers ?? {});
    return (
      METHOD.test(request.method) &&
      this.#definition.api.some((origin) => request.url.startsWith(`${origin}/`)) &&
      !headers.some((name) => name.toLowerCase() === "authorization")
    );
  }

  async #renew(): Promise<void> {
    const renewed = await this.#host.renew(this.#tokens.generation);
    if (!renewed.ok) {
      throw new CallFailure(renewed.code, { unsent: true });
    }
    this.#tokens = renewed.tokens;
  }

  async #send(request: ProviderRequest, signal: AbortSignal): Promise<ProviderResponse> {
    // A body of bytes is an upload of up to tens of megabytes, which needs longer than a handler's own fetch.
    const timeout = AbortSignal.timeout(request.body instanceof Uint8Array ? CALL_LIMITS.uploadTimeoutMs : CALL_LIMITS.timeoutMs);
    const combined = AbortSignal.any([signal, timeout]);
    let response: ApiResponse;
    try {
      response = await this.#host.fetch(request.url, {
        method: request.method,
        headers: { ...request.headers, authorization: `Bearer ${this.#tokens.access}` },
        ...(request.body === undefined ? {} : { body: request.body }),
        // A redirect's answer goes back as it is: following it could take the token somewhere else.
        redirect: "manual",
        signal: combined,
      });
    } catch (error) {
      signal.throwIfAborted();
      throw new CallFailure("unavailable", { cause: error });
    }
    const headers: Record<string, string> = {};
    response.headers.forEach((value, name) => {
      headers[name.toLowerCase()] = value;
    });
    try {
      const { bytes, truncated } = await readCapped(response.body, CALL_LIMITS.maxBytes);
      return { status: response.status, headers, text: new TextDecoder().decode(bytes), truncated };
    } catch (error) {
      signal.throwIfAborted();
      throw new CallFailure("unavailable", { cause: error });
    }
  }
}

/** Reads `body` to at most `maxBytes`, cancelling the rest: whether more came is `truncated`. */
export async function readCapped(body: ByteStream | null, maxBytes: number): Promise<{ readonly bytes: Uint8Array; readonly truncated: boolean }> {
  if (body === null) {
    return { bytes: new Uint8Array(), truncated: false };
  }
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const read = await reader.read();
    if (read.done) {
      break;
    }
    chunks.push(read.value);
    length += read.value.length;
    if (length > maxBytes) {
      await reader.cancel().catch(() => undefined);
      break;
    }
  }
  const bytes = new Uint8Array(Math.min(length, maxBytes));
  let offset = 0;
  for (const chunk of chunks) {
    const part = chunk.subarray(0, Math.max(0, bytes.length - offset));
    bytes.set(part, offset);
    offset += part.length;
  }
  return { bytes, truncated: length > maxBytes };
}
