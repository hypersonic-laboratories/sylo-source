// The open edition: sign-in codes counted by the open send limits, pairing by the spec's own limiter at its numbers, and nothing else of its own: no
// routes, so every `/billing` path is a 404; no customer to end and no renewal to stop; no note of use; no hourly job; no variable to read, and
// another edition's refused.
import { OPEN_SEND_LIMITS, OpenSendCounts, type OpenSendLimits } from "./auth/open-send-limits.ts";
import type { EditionVariables } from "./config.ts";
import type { Edition } from "./edition.ts";
import { PAIRING_LIMITS, PairingCounts, type PairingLimits } from "./v1/limits.ts";

/** The limits a test may raise, to send many: the edition's own where none is given. */
export interface OpenLimits {
  readonly codeSends?: OpenSendLimits | undefined;
  readonly pairing?: PairingLimits | undefined;
}

// Another edition's variables. Where one is set the deployment is that edition's, started on this entry by mistake, and ignoring it would serve
// without what it was set for: so the start is refused, naming it, for serving and for `migrate` alike.
const FOREIGN: readonly string[] = Object.freeze([
  "APPLE_IAP_APP_ID",
  "APPLE_IAP_BUNDLE_ID",
  "APPLE_IAP_ISSUER_ID",
  "APPLE_IAP_KEY",
  "APPLE_IAP_KEY_ID",
  "BILLING_RETURN_SCHEMES",
  "COUNTS_ANALYTICS_TOKEN",
  "COUNTS_EVENTS_DATASET",
  "COUNTS_VIEWS_DATASET",
  "STRIPE_SECRET_KEY",
  "STRIPE_TAX",
  "STRIPE_WEBHOOK_SECRETS",
]);

const variables: EditionVariables<object> = Object.freeze({ fields: {}, trailingFields: {}, foreign: FOREIGN, read: () => ({}) });

export function openEdition(limits: OpenLimits = {}): Edition {
  const edition: Edition = {
    name: "open",
    // A deployment that never set SYLO_EDITION, as a self-hosted one may not, starts it as it always did.
    naming: "optional",
    codeSends: () => new OpenSendCounts(limits.codeSends ?? OPEN_SEND_LIMITS),
    pairing: () => new PairingCounts(limits.pairing ?? PAIRING_LIMITS),
    noteActive: () => Promise.resolve(),
    routes: () => undefined,
    // A purge then holds an account that has a customer (`deletion.billing_off`) rather than forget a customer something may still charge.
    endCustomer: () => "closed",
    endRenewal: () => "closed",
    variables,
    hourly: () => [],
    startup: () => ({ billing: "off", stripe: "off", apple_billing: "off", counts_pull: "off" }),
  };
  return Object.freeze(edition);
}
