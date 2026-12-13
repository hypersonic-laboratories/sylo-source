// The backend's billing routes, as the app calls them (packages/protocol/src/api/billing.ts): the plan and offers, a Checkout or portal page to open, and
// a creator code to hold. Every call takes the person's backend token, as the sign-in client does; a token, a Stripe URL or a code never appears in an
// error or a log. Where billing is closed the backend answers 404, and `state` says `{ open: false }` for that, so a closed screen is the screen as it was.
import { t } from "@lingui/core/macro";
import {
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

interface Schema<T> {
  safeParse(value: unknown): { readonly success: true; readonly data: T } | { readonly success: false };
}

export type FetchFn = (url: string, init: RequestInit) => Promise<Response>;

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
  async state(backendToken: string): Promise<BillingResult<BillingState>> {
    const result = await this.#request("GET", billingPaths.state, undefined, billingStateSchema, backendToken);
    if (!result.ok && result.problem === "not_found") {
      return { ok: true, value: { open: false } };
    }
    return result;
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

  async #request<T>(method: "GET" | "POST" | "DELETE", path: string, body: unknown, schema: Schema<T>, bearer: string): Promise<BillingResult<T>> {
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
      return { ok: false, problem: "network" };
    }
    const json: unknown = await response.json().catch(() => undefined);
    if (response.status !== 200) {
      return { ok: false, problem: errorCode(json) ?? (response.status === 404 ? "not_found" : "unexpected") };
    }
    const parsed = schema.safeParse(json);
    return parsed.success ? { ok: true, value: parsed.data } : { ok: false, problem: "unexpected" };
  }
}

const ANY: Schema<unknown> = { safeParse: (data) => ({ success: true, data }) };

function errorCode(json: unknown): BillingErrorCode | undefined {
  const code = typeof json === "object" && json !== null ? Reflect.get(json, "error") : undefined;
  return typeof code === "string" && Object.hasOwn(billingErrorStatuses, code) ? (code as BillingErrorCode) : undefined;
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
