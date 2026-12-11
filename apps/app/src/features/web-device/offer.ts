// Whether this browser is offered "let this computer sign in for you" (DESIGN-3 section 4.3). The offer is for a computer the person means to keep
// using: a login that lasts (a "My computer" grant; a shared computer's lasts 12 hours at most), a platform authenticator that verifies the person,
// and a browser that does not say it has no PRF. Where any of that fails, nothing at all is shown.
import type { KeyState } from "./key-frame.ts";

/** A shared computer's login lasts at most this long; a "My computer" one lasts longer. */
export const SHARED_GRANT_MS = 12 * 60 * 60 * 1000;

export interface OfferFacts {
  /** This is the web build. */
  readonly web: boolean;
  /** When the companion login ends (ms epoch), or undefined with no login. */
  readonly companionExp: number | undefined;
  readonly now: number;
  /** `isUserVerifyingPlatformAuthenticatorAvailable()` said yes. */
  readonly platformAuthenticator: boolean;
  /** `getClientCapabilities()["extension:prf"]`: false is a no; undefined (the browser cannot say) counts as maybe, and the key page then refuses `no_prf`. */
  readonly prf: boolean | undefined;
  /** What the key page said it is; undefined before it answers. */
  readonly keyState: KeyState | undefined;
}

/** True only when every condition holds; a pure function of the facts. */
export function offerJoin(facts: OfferFacts): boolean {
  return (
    facts.web &&
    facts.companionExp !== undefined &&
    facts.companionExp - facts.now > SHARED_GRANT_MS &&
    facts.platformAuthenticator &&
    facts.prf !== false &&
    facts.keyState === "empty"
  );
}

/** What this browser says of its authenticators. */
export interface PlatformFacts {
  readonly platformAuthenticator: boolean;
  readonly prf: boolean | undefined;
}

interface CredentialsApi {
  isUserVerifyingPlatformAuthenticatorAvailable?: () => Promise<boolean>;
  getClientCapabilities?: () => Promise<Record<string, boolean>>;
}

/** Asks the browser; any failure to ask is a no for the authenticator and "maybe" for the PRF. */
export async function readPlatformFacts(api: CredentialsApi | undefined = browserCredentials()): Promise<PlatformFacts> {
  if (api === undefined) {
    return { platformAuthenticator: false, prf: undefined };
  }
  const platformAuthenticator = await api.isUserVerifyingPlatformAuthenticatorAvailable?.().catch(() => false);
  const prf = await api.getClientCapabilities?.().then(
    (capabilities) => (typeof capabilities["extension:prf"] === "boolean" ? capabilities["extension:prf"] : undefined),
    () => undefined,
  );
  return { platformAuthenticator: platformAuthenticator === true, prf };
}

function browserCredentials(): CredentialsApi | undefined {
  return typeof PublicKeyCredential === "undefined" ? undefined : (PublicKeyCredential as unknown as CredentialsApi);
}
