// Paying for Sylo: the routes outside the backend API spec's `/v1/` table, like sign-in, because Stripe's webhook can't sign a request proof and Checkout
// needs no intent. Every route but the webhook and `/billing/done` takes the person's backend token. Plus and Pro are sold on the web through Stripe and in
// the iPhone app through Apple; the backend writes the plan from both providers' own answers alone (docs/specs/backend-api/v1.md, "Billing").
// Apple's in-app purchase routes, and the answer's members for them, are named here too: where Apple's path is closed its routes answer 404, and Apple's
// notifications, like Stripe's webhook, take no token.
import * as z from "zod";
import { ACCOUNT_PLANS } from "./rules.ts";

export const billingPaths = {
  /** The plan, the offers, the subscription and the code held. Where billing is closed the backend answers 404 or `{ open: false }`. */
  state: "/billing",
  checkout: "/billing/checkout",
  portal: "/billing/portal",
  /** `POST` holds a creator code on the account; `DELETE` drops it. */
  code: "/billing/code",
  /** Stripe's webhook, signed with Stripe's own `Stripe-Signature`. */
  webhook: "/billing/stripe",
  /**
   * Where Stripe sends the person back to after Checkout or the portal, for an app: a fixed redirect into the phone app, or for the desktop app a fixed
   * page that sends them back to it. It takes nothing from the request but values from closed lists.
   */
  done: "/billing/done",
  /** Test mode only, for the acceptance harness: puts a test card on the account's customer, or ends its subscription. */
  testCard: "/billing/test-card",
  /** Apple's path: the account's `appAccountToken`, asked for before StoreKit's purchase sheet opens. */
  appleBegin: "/billing/apple/begin",
  /** Apple's path: a transaction StoreKit signed, as the phone got it after a purchase, a restore or an update. */
  appleTransaction: "/billing/apple/transaction",
  /** Apple's server notifications, version 2, signed by Apple. */
  appleNotifications: "/billing/apple/notifications",
} as const;

/** The most bytes a request to a `/billing` route holds, the webhook and Apple's transaction and notification routes aside. */
export const BILLING_BODY_LIMIT = 1024;
/** The most bytes Stripe's webhook body holds. */
export const BILLING_WEBHOOK_LIMIT = 512 * 1024;
/** The most bytes `POST /billing/apple/transaction` holds: StoreKit's signed transaction carries its certificate chain, several kilobytes. */
export const APPLE_TRANSACTION_LIMIT = 16 * 1024;
/** The most bytes Apple's notification body holds. */
export const APPLE_NOTIFICATION_LIMIT = 64 * 1024;

// Apple signs a compact JWS: a header, a payload and an ES256 signature of 64 bytes (86 characters), each base64url. The header carries three
// certificates, about 4,400 characters once encoded, so 8192 leaves room for a longer chain; each route bounds its own payload, within its body's limit.
/** `signed` of `POST /billing/apple/transaction`: a header of 1 to 8192 characters, a payload of 1 to 6144, then the signature. */
export const APPLE_TRANSACTION_JWS = /^[A-Za-z0-9_-]{1,8192}\.[A-Za-z0-9_-]{1,6144}\.[A-Za-z0-9_-]{86}$/;
/** `signedPayload` of Apple's notification: a header of 1 to 8192 characters, a payload of 1 to 49152, then the signature. */
export const APPLE_NOTIFICATION_JWS = /^[A-Za-z0-9_-]{1,8192}\.[A-Za-z0-9_-]{1,49152}\.[A-Za-z0-9_-]{86}$/;

/** What can be bought: Plus or Pro, monthly. The client names an offer from this closed list and never a price. */
export const BILLING_OFFERS = ["plus_month", "pro_month"] as const;
export type BillingOffer = (typeof BILLING_OFFERS)[number];

/** An Apple product id is the app's bundle id, a dot and its offer's suffix: the app builds its ids and the backend checks them from this one list. */
export const APPLE_PRODUCT_SUFFIXES = { plus_month: "plus.monthly", pro_month: "pro.monthly" } as const satisfies Record<BillingOffer, string>;

/**
 * Where Stripe's page sends the person back: the web app's Plan screen, the app by its own scheme, or, for the desktop app, which opens Stripe's page in
 * the person's own browser, the backend's page that says to go back to it.
 */
export const BILLING_RETURNS = ["web", "app", "desktop"] as const;
export type BillingReturn = (typeof BILLING_RETURNS)[number];

/** A creator's code: upper-case letters and digits. */
export const CREATOR_CODE = /^[A-Z0-9]{3,20}$/;

/** The path the app is opened at after Checkout or the portal, under its own scheme, with `checkout` saying how Stripe's page was left. */
export const BILLING_APP_PATH = "settings/plan";
/** The query member that says how Stripe's page was left, on the way back and in the app's path. */
export const CHECKOUT_PARAM = "checkout";
/** How Stripe's page was left: paid, or the portal closed (`done`), or Checkout's back arrow (`cancelled`). */
export const CHECKOUT_ENDS = ["done", "cancelled"] as const;
export type CheckoutEnd = (typeof CHECKOUT_ENDS)[number];
/** The query member of the backend's return that names the desktop app (`desktop`), which gets a page in place of the redirect. */
export const BILLING_TO_PARAM = "to";

/** The scheme the app is opened by when a request names none: `sylo`, which every build had before a staging build had its own, and production's has. */
export const DEFAULT_APP_SCHEME = "sylo";
/** A build's URL scheme as a request names it: `sylo`, or `sylo-` and a label (`sylo-staging`). Only a scheme the deployment lists is ever used. */
export const APP_SCHEME = /^sylo(?:-[a-z][a-z0-9]{0,23})?$/;
/** The query member the backend's own return page reads the scheme from. */
export const BILLING_SCHEME_PARAM = "scheme";

const time = z.int().min(0).max(Number.MAX_SAFE_INTEGER);
/** An `appAccountToken` as the backend makes it: a random UUID, in lower case. */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// The bodies the backend reads are strict: a member the route's table doesn't list is refused (backend API spec, rule 5). The answers a client reads
// are not: a member it doesn't name is dropped (rule 7), so a member a later backend adds closes no client.

/** `scheme`, optional and read only for `return: "app"`: the asking build's own URL scheme, which a build whose scheme is `DEFAULT_APP_SCHEME` leaves out. */
const returnScheme = z.string().regex(APP_SCHEME).exactOptional();
export const checkoutBodySchema = z.strictObject({ offer: z.enum(BILLING_OFFERS), return: z.enum(BILLING_RETURNS), scheme: returnScheme });
/** `switch`, optional: the offer the person asked to move their subscription to, so the portal opens on Stripe's page that confirms that change. */
export const portalBodySchema = z.strictObject({ return: z.enum(BILLING_RETURNS), scheme: returnScheme, switch: z.enum(BILLING_OFFERS).exactOptional() });
/** A code as the person typed it; the backend upper-cases it and checks it against `CREATOR_CODE`. */
export const codeBodySchema = z.strictObject({ code: z.string().min(1).max(40) });
export const testCardBodySchema = z.strictObject({ kind: z.enum(["saved", "declines", "end_now"]) });
/** `POST /billing/apple/begin`: the offer is for the backend's log alone, since StoreKit, not the backend, decides what is bought. */
export const appleBeginBodySchema = z.strictObject({ offer: z.enum(BILLING_OFFERS) });
/** `POST /billing/apple/transaction`: StoreKit's `jwsRepresentation`, untouched. A 200 answers `GET /billing`'s body after the sync. */
export const appleTransactionBodySchema = z.strictObject({ signed: z.string().regex(APPLE_TRANSACTION_JWS) });

const price = z.object({ amount: time, currency: z.string().regex(/^[a-z]{3}$/) });

/** Who holds a subscription's plan: Stripe, bought on the web, or Apple, bought in the iPhone app. */
export const SUBSCRIPTION_SOURCES = ["stripe", "apple"] as const;
export type SubscriptionSource = (typeof SUBSCRIPTION_SOURCES)[number];

/**
 * The subscription that holds the plan, as its source last reported it. `past_due` keeps the plan while Stripe retries the payment, or in Apple's grace
 * period. A backend without Apple's path leaves out `source`, `renewsAs` and `alsoLive`: read `source` through `sourceOf`, and the other two as null.
 */
export const subscriptionSummarySchema = z.object({
  status: z.enum(["active", "past_due"]),
  /** When the paid period ends: the next renewal, or the end of the plan once `cancelAtPeriodEnd`. Null when Stripe gave none. */
  periodEnd: time.nullable(),
  /** The plan ends at `periodEnd` instead of renewing: cancelled at Stripe, or auto-renew turned off at Apple. */
  cancelAtPeriodEnd: z.boolean(),
  source: z.enum(SUBSCRIPTION_SOURCES).exactOptional(),
  /** The offer an Apple subscription renews as when a downgrade is waiting; null for Stripe's. */
  renewsAs: z.enum(BILLING_OFFERS).nullable().exactOptional(),
  /** The other source when it is live too: the person pays in two places. */
  alsoLive: z.enum(SUBSCRIPTION_SOURCES).nullable().exactOptional(),
});
export type SubscriptionSummary = z.infer<typeof subscriptionSummarySchema>;

/** Which ways to buy are open on the deployment: Stripe's on the web, Apple's in the iPhone app. */
export const billingSourcesSchema = z.object({ web: z.boolean(), apple: z.boolean() });
export type BillingSources = z.infer<typeof billingSourcesSchema>;

/** `GET /billing`: closed, or the account's billing. An amount is in the currency's smallest unit (cents) as Stripe holds it; null when it could not be read. */
export const billingStateSchema = z.union([
  z.object({ open: z.literal(false) }),
  z.object({
    open: z.literal(true),
    plan: z.enum(ACCOUNT_PLANS),
    offers: z.object({ plus_month: price.nullable(), pro_month: price.nullable() }),
    subscription: subscriptionSummarySchema.nullable(),
    /** The creator code held, as text; `applies` is false once the account has paid, which locks it. */
    code: z.object({ code: z.string().regex(CREATOR_CODE), applies: z.boolean() }).nullable(),
    /** Left out by a backend that sells on the web alone: read it through `sourcesOf`. */
    sources: billingSourcesSchema.exactOptional(),
    /** This account's `appAccountToken` wherever Apple's path is open; null or left out elsewhere. */
    apple: z
      .object({ token: z.string().regex(UUID) })
      .nullable()
      .exactOptional(),
  }),
]);
export type BillingState = z.infer<typeof billingStateSchema>;
export type OpenBillingState = Extract<BillingState, { open: true }>;

/** Which ways to buy are open, as an open answer says; an answer without `sources` is from a backend that sells on the web alone. */
export function sourcesOf(state: OpenBillingState): BillingSources {
  return state.sources ?? { web: true, apple: false };
}

/** Which source holds a subscription's plan; one without `source` is from a backend without Apple's path, so it is Stripe's. */
export function sourceOf(subscription: SubscriptionSummary): SubscriptionSource {
  return subscription.source ?? "stripe";
}

/** `POST /billing/checkout` and `POST /billing/portal`: Stripe's page, to open as it is. */
export const billingUrlSchema = z.object({ url: z.string().max(2048) });
export const billingCodeSchema = z.object({ code: z.string().regex(CREATOR_CODE) });
/** `POST /billing/apple/begin`: this account's `appAccountToken`, the same on every call and in `GET /billing`'s `apple.token`. */
export const appleBeginSchema = z.object({ token: z.string().regex(UUID) });

/** Each refusal's HTTP status: the answer's body is `{ error: <code> }`. */
export const billingErrorStatuses = {
  unauthenticated: 401,
  malformed: 400,
  invalid_request: 400,
  too_large: 413,
  not_found: 404,
  forbidden: 403,
  not_open: 503,
  already_subscribed: 409,
  account_deleting: 409,
  no_customer: 409,
  code_invalid: 422,
  code_used: 409,
  rate_limited: 429,
  unavailable: 502,
  bad_signature: 400,
  /** The Apple subscription is bound to another account, or, not yet bound, the transaction's token names another account. */
  apple_other_account: 409,
  /** Apple's signed transaction fails its checks: the signature or chain, the app, the product, the kind of purchase or its owner. */
  apple_unverified: 422,
  /** A transaction from an Apple environment this deployment does not take for this account, such as a test purchase. */
  apple_environment: 422,
} as const;

export type BillingErrorCode = keyof typeof billingErrorStatuses;

/**
 * The refusals of `POST /billing/apple/transaction` after which the phone finishes the transaction anyway, so StoreKit stops handing it over, as it does
 * after a 200. After anything else (another code or status, or no answer) it keeps the transaction and posts it again.
 */
export const APPLE_FINAL_REFUSALS = [
  "apple_other_account",
  "apple_unverified",
  "apple_environment",
  "malformed",
  "invalid_request",
  "too_large",
] as const satisfies readonly BillingErrorCode[];
