// The billing client bound to the signed-in session: each call reads the backend token when it is made, so a renewed session is never held stale here.
import type { BillingOffer, BillingState } from "@sylo/protocol/api/billing";
import type { SessionTokenSource } from "../auth/session-tokens.ts";
import { namedScheme, ownApplicationId } from "../config/build-identity.ts";
import type { AppleOutcome, BillingClient, BillingResult, BillingReturn } from "./billing-client.ts";

export interface BillingApi {
  state(): Promise<BillingResult<BillingState>>;
  /** `GET /billing?apple=fresh`: the state once the backend has asked Apple again, read once as Apple's manage sheet closes. */
  stateFromApple(): Promise<BillingResult<BillingState>>;
  checkout(offer: BillingOffer, to: BillingReturn): Promise<BillingResult<string>>;
  /** `switchTo` names the offer a switch button asked for; without it the portal opens on its front page. */
  portal(to: BillingReturn, switchTo?: BillingOffer): Promise<BillingResult<string>>;
  holdCode(code: string): Promise<BillingResult<string>>;
  dropCode(): Promise<BillingResult<true>>;
  /** This account's app account token, for Apple's purchase sheet. */
  appleBegin(offer: BillingOffer): Promise<BillingResult<string>>;
  /** A transaction StoreKit signed, posted untouched; a session that gives no token is a try again. */
  appleTransaction(signed: string): Promise<AppleOutcome>;
}

/** What a press on the Plan screen opens: Checkout for an offer, the portal's front page to manage the plan, or the portal on the switch up to Pro. */
export type StripeDoor = BillingOffer | "portal" | "switch";

/** Stripe's page for a press. The one switch a button offers is Plus to Pro, so `switch` names Pro. */
export function stripePage(api: Pick<BillingApi, "checkout" | "portal">, door: StripeDoor, to: BillingReturn): Promise<BillingResult<string>> {
  if (door === "portal") {
    return api.portal(to);
  }
  return door === "switch" ? api.portal(to, "pro_month") : api.checkout(door, to);
}

/**
 * The session billing is asked with: a device's sign-in, or in a browser that logged in through a phone or the desktop app its companion login, whose
 * backend token reaches billing as a device's does (backend API spec, rule 177). Undefined where neither is there.
 */
export function billingSessions<T>(page: {
  readonly isCompanion: boolean;
  readonly signedIn: T | undefined;
  readonly companion: T | undefined;
}): T | undefined {
  return page.isCompanion ? page.companion : page.signedIn;
}

/** Undefined where no session reaches a backend (signed out, a browser whose companion login isn't kept, the sample build). */
export function billingApi(sessions: Pick<SessionTokenSource, "backendToken"> | undefined, client: BillingClient | undefined): BillingApi | undefined {
  if (sessions === undefined || client === undefined) {
    return undefined;
  }
  const backendToken = async (): Promise<string | undefined> => {
    try {
      return await sessions.backendToken();
    } catch {
      return undefined;
    }
  };
  const withToken = async <T>(call: (token: string) => Promise<BillingResult<T>>): Promise<BillingResult<T>> => {
    const token = await backendToken();
    return token === undefined ? { ok: false, problem: "network" } : call(token);
  };
  return {
    state: () => withToken((token) => client.state(token)),
    stateFromApple: () => withToken((token) => client.stateFromApple(token)),
    checkout: (offer, to) => withToken((token) => client.checkout(token, offer, to, namedScheme(ownApplicationId()))),
    portal: (to, switchTo) => withToken((token) => client.portal(token, to, namedScheme(ownApplicationId()), switchTo)),
    holdCode: (code) => withToken((token) => client.holdCode(token, code)),
    dropCode: () => withToken((token) => client.dropCode(token)),
    appleBegin: (offer) => withToken((token) => client.appleBegin(token, offer)),
    appleTransaction: async (signed) => {
      const token = await backendToken();
      return token === undefined ? { kind: "retry", problem: "network" } : client.appleTransaction(token, signed);
    },
  };
}
