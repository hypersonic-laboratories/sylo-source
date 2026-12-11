// The billing client bound to the signed-in session: each call reads the backend token when it is made, so a renewed session is never held stale here.
import type { BillingOffer, BillingState } from "@sylo/protocol/api/billing";
import type { SessionTokenSource } from "../auth/session-tokens.ts";
import { namedScheme, ownApplicationId } from "../config/build-identity.ts";
import type { BillingClient, BillingResult, BillingReturn } from "./billing-client.ts";

export interface BillingApi {
  state(): Promise<BillingResult<BillingState>>;
  checkout(offer: BillingOffer, to: BillingReturn): Promise<BillingResult<string>>;
  portal(to: BillingReturn): Promise<BillingResult<string>>;
  holdCode(code: string): Promise<BillingResult<string>>;
  dropCode(): Promise<BillingResult<true>>;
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
  const withToken = async <T>(call: (token: string) => Promise<BillingResult<T>>): Promise<BillingResult<T>> => {
    let token: string;
    try {
      token = await sessions.backendToken();
    } catch {
      return { ok: false, problem: "network" };
    }
    return call(token);
  };
  return {
    state: () => withToken((token) => client.state(token)),
    checkout: (offer, to) => withToken((token) => client.checkout(token, offer, to, namedScheme(ownApplicationId()))),
    portal: (to) => withToken((token) => client.portal(token, to, namedScheme(ownApplicationId()))),
    holdCode: (code) => withToken((token) => client.holdCode(token, code)),
    dropCode: () => withToken((token) => client.dropCode(token)),
  };
}
