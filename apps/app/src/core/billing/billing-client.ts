// The backend's billing routes, as the app calls them (packages/protocol/src/api/billing.ts): the plan and offers, Stripe's pages, a creator code, and
// Apple's routes for the iPhone. Every call takes the person's backend token; a token, a Stripe URL, a code or a signed transaction never appears in an
// error or a log. Where billing is closed the backend answers 404, and `state` says `{ open: false }` for that, so a closed screen is the screen as it was.
import { t } from "@lingui/core/macro";
import {
  APPLE_FINAL_REFUSALS,
  appleBeginSchema,
  type BillingErrorCode,
  type BillingOffer,
  type BillingReturn,
  type BillingState,
  billingCodeSchema,
  billingErrorStatuses,
  billingPaths,
  billingStateSchema,
  billingUrlSchema,
} from "@sylo/protocol/api/billing";

const REQUEST_TIMEOUT_MS = 15_000;

/** Why a call didn't give what it asked for: the backend's own code, or that it couldn't be reached or answered something else. */
export type BillingProblem = BillingErrorCode | "network" | "unexpected";

export type BillingResult<T> = { readonly ok: true; readonly value: T } | { readonly ok: false; readonly problem: BillingProblem };

/** A refusal of a posted transaction that no later post of it changes: the phone finishes the transaction, as it does after a 200. */
export type AppleRefusal = (typeof APPLE_FINAL_REFUSALS)[number];

/**
 * A posted transaction's answer, in rule 222's three outcomes; nothing else decides finishing. Accepted: a 200, with `GET /billing`'s body when it reads
 * as one. Refused for good: a code of APPLE_FINAL_REFUSALS at its own status. Try again: anything else, no answer and a code this build doesn't know too.
 */
export type AppleOutcome =
  | { readonly kind: "accepted"; readonly state: BillingState | undefined }
  | { readonly kind: "refused"; readonly code: AppleRefusal }
  | { readonly kind: "retry"; readonly problem: BillingProblem };

interface Schema<T> {
  safeParse(value: unknown): { readonly success: true; readonly data: T } | { readonly success: false };
}

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

/** `GET /billing`'s query that has the backend ask Apple again whatever its last answer's age (rule 177): sent once as Apple's manage sheet closes. */
const APPLE_FRESH = "apple=fresh";

/** Where Stripe's page sends the person back to: the web app's own Plan screen, the app by its scheme, or the desktop app's page at the backend. */
export type { BillingReturn };

/** The scheme a request names: only for the app's return, and only a build's own that is not the app's, so the app's own builds ask as they always did. */
function schemeFor(to: BillingReturn, scheme: string | undefined): { readonly scheme?: string } {
  return to === "app" && scheme !== undefined ? { scheme } : {};
}

export class BillingClient {
  readonly #origin: string;
  readonly #fetch: FetchFn;

  constructor(origin: string, fetchFn: FetchFn = (url, init) => fetch(url, init)) {
    this.#origin = origin;
    this.#fetch = fetchFn;
  }

  /** The plan, the offers, the subscription and the code held; `{ open: false }` where billing is closed (a 404 too). Reading it syncs the plan with Stripe. */
  state(backendToken: string): Promise<BillingResult<BillingState>> {
    return this.#state(billingPaths.state, backendToken);
  }

  /** The state as `state` reads it, once the backend has asked Apple again: for the moment Apple's manage sheet closes, when a change is fresh there. */
  stateFromApple(backendToken: string): Promise<BillingResult<BillingState>> {
    return this.#state(`${billingPaths.state}?${APPLE_FRESH}`, backendToken);
  }

  /** Stripe's Checkout page for an offer, to open as it is. `scheme` is this build's own where it is not the app's (`namedScheme`), for an `app` return. */
  async checkout(backendToken: string, offer: BillingOffer, to: BillingReturn, scheme?: string): Promise<BillingResult<string>> {
    const result = await this.#request("POST", billingPaths.checkout, { offer, return: to, ...schemeFor(to, scheme) }, billingUrlSchema, backendToken);
    return result.ok ? { ok: true, value: result.value.url } : result;
  }

  /**
   * Stripe's customer portal (the card, the invoices, switching plans, cancelling), to open as it is. With `switchTo`, it opens on Stripe's page that
   * confirms the move to that offer, where Stripe makes one.
   */
  async portal(backendToken: string, to: BillingReturn, scheme?: string, switchTo?: BillingOffer): Promise<BillingResult<string>> {
    const body = { return: to, ...schemeFor(to, scheme), ...(switchTo === undefined ? {} : { switch: switchTo }) };
    const result = await this.#request("POST", billingPaths.portal, body, billingUrlSchema, backendToken);
    return result.ok ? { ok: true, value: result.value.url } : result;
  }

  /** Holds a creator code on the account; the code as the backend keeps it (upper case). */
  async holdCode(backendToken: string, code: string): Promise<BillingResult<string>> {
    const result = await this.#request("POST", billingPaths.code, { code: code.trim() }, billingCodeSchema, backendToken);
    return result.ok ? { ok: true, value: result.value.code } : result;
  }

  /** Drops the code the account holds. */
  async dropCode(backendToken: string): Promise<BillingResult<true>> {
    const result = await this.#request("DELETE", billingPaths.code, undefined, ANY, backendToken);
    return result.ok ? { ok: true, value: true } : result;
  }

  /** This account's app account token, asked for before Apple's purchase sheet opens; `offer` is only for the backend's log. */
  async appleBegin(backendToken: string, offer: BillingOffer): Promise<BillingResult<string>> {
    const result = await this.#request("POST", billingPaths.appleBegin, { offer }, appleBeginSchema, backendToken);
    return result.ok ? { ok: true, value: result.value.token } : result;
  }

  /** Posts a transaction StoreKit signed, untouched, and sorts the answer into its outcome: the one place that says whether it may be finished. */
  async appleTransaction(backendToken: string, signed: string): Promise<AppleOutcome> {
    const answer = await this.#send("POST", billingPaths.appleTransaction, { signed }, backendToken);
    if (answer === undefined) {
      return { kind: "retry", problem: "network" };
    }
    if (answer.status === 200) {
      const parsed = billingStateSchema.safeParse(answer.json);
      return { kind: "accepted", state: parsed.success ? parsed.data : undefined };
    }
    const code = errorCode(answer.json);
    if (code !== undefined && isFinalRefusal(code) && billingErrorStatuses[code] === answer.status) {
      return { kind: "refused", code };
    }
    return { kind: "retry", problem: problemOf(answer.status, code) };
  }

  async #state(path: string, bearer: string): Promise<BillingResult<BillingState>> {
    const result = await this.#request("GET", path, undefined, billingStateSchema, bearer);
    if (!result.ok && result.problem === "not_found") {
      return { ok: true, value: { open: false } };
    }
    return result;
  }

  async #request<T>(method: "GET" | "POST" | "DELETE", path: string, body: unknown, schema: Schema<T>, bearer: string): Promise<BillingResult<T>> {
    const answer = await this.#send(method, path, body, bearer);
    if (answer === undefined) {
      return { ok: false, problem: "network" };
    }
    if (answer.status !== 200) {
      return { ok: false, problem: problemOf(answer.status, errorCode(answer.json)) };
    }
    const parsed = schema.safeParse(answer.json);
    return parsed.success ? { ok: true, value: parsed.data } : { ok: false, problem: "unexpected" };
  }

  /** The answer's status and body (undefined where it isn't JSON), or undefined when no answer came. */
  async #send(method: "GET" | "POST" | "DELETE", path: string, body: unknown, bearer: string): Promise<{ status: number; json: unknown } | undefined> {
    let response: Response;
    try {
      response = await this.#fetch(`${this.#origin}${path}`, {
        method,
        headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), authorization: `Bearer ${bearer}` },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        // the backend answers its own paths: on the web a redirect is refused rather than followed, so the token never goes to another
        // address (on a device the platform's own fetch owns redirects, and carries no authorization across hosts)
        redirect: "error",
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch {
      return undefined;
    }
    const json: unknown = await response.json().catch(() => undefined);
    return { status: response.status, json };
  }
}

const ANY: Schema<unknown> = { safeParse: (data) => ({ success: true, data }) };

function errorCode(json: unknown): BillingErrorCode | undefined {
  const code = typeof json === "object" && json !== null ? Reflect.get(json, "error") : undefined;
  return typeof code === "string" && Object.hasOwn(billingErrorStatuses, code) ? (code as BillingErrorCode) : undefined;
}

function problemOf(status: number, code: BillingErrorCode | undefined): BillingProblem {
  return code ?? (status === 404 ? "not_found" : "unexpected");
}

const FINAL: ReadonlySet<string> = new Set(APPLE_FINAL_REFUSALS);

function isFinalRefusal(code: BillingErrorCode): code is AppleRefusal {
  return FINAL.has(code);
}

/** What a person reads when a billing call fails: plain and specific, with no codes. */
export function billingProblemLine(problem: BillingProblem): string {
  switch (problem) {
    case "code_invalid":
      return t`That code isn’t one we know. Check it and try again.`;
    case "code_used":
      return t`That code can’t be used on this account, because a plan was already paid for.`;
    case "already_subscribed":
      return t`You’re already on a paid plan. Use Manage plan to change it.`;
    case "rate_limited":
      return t`Too many tries. Wait a little and try again.`;
    case "network":
      return t`Couldn’t reach Sylo. Check your connection and try again.`;
    case "not_open":
    case "not_found":
      return t`Plans aren’t open for buying yet.`;
    default:
      return t`Something went wrong on our side. Try again in a moment.`;
  }
}
