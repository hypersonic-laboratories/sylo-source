// Paying for Sylo on the web through Stripe: the routes outside the backend API spec's `/v1/` table, like sign-in, because Stripe's webhook can't sign a
// request proof and Checkout needs no intent. Every route but the webhook and `/billing/done` takes the person's backend token. Plus and Pro are sold only
// here; the plan itself is written by the backend from Stripe's state alone (docs/specs/backend-api/v1.md, "Billing").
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
} as const;

/** The most bytes a request to a `/billing` route holds, the webhook aside. */
export const BILLING_BODY_LIMIT = 1024;
/** The most bytes Stripe's webhook body holds. */
export const BILLING_WEBHOOK_LIMIT = 512 * 1024;

/** What can be bought: Plus or Pro, monthly. The client names an offer from this closed list and never a price. */
export const BILLING_OFFERS = ["plus_month", "pro_month"] as const;
export type BillingOffer = (typeof BILLING_OFFERS)[number];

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

/** `scheme`, optional and read only for `return: "app"`: the asking build's own URL scheme, which a build whose scheme is `DEFAULT_APP_SCHEME` leaves out. */
const returnScheme = z.string().regex(APP_SCHEME).exactOptional();
export const checkoutBodySchema = z.strictObject({ offer: z.enum(BILLING_OFFERS), return: z.enum(BILLING_RETURNS), scheme: returnScheme });
/** `switch`, optional: the offer the person asked to move their subscription to, so the portal opens on Stripe's page that confirms that change. */
export const portalBodySchema = z.strictObject({ return: z.enum(BILLING_RETURNS), scheme: returnScheme, switch: z.enum(BILLING_OFFERS).exactOptional() });
/** A code as the person typed it; the backend upper-cases it and checks it against `CREATOR_CODE`. */
export const codeBodySchema = z.strictObject({ code: z.string().min(1).max(40) });
export const testCardBodySchema = z.strictObject({ kind: z.enum(["saved", "declines", "end_now"]) });

const price = z.strictObject({ amount: time, currency: z.string().regex(/^[a-z]{3}$/) });

/** The subscription as Stripe last reported it. `past_due` keeps the plan while Stripe retries the payment. */
export const subscriptionSummarySchema = z.strictObject({
  status: z.enum(["active", "past_due"]),
  /** When the paid period ends: the next renewal, or the end of the plan once `cancelAtPeriodEnd`. Null when Stripe gave none. */
  periodEnd: time.nullable(),
  cancelAtPeriodEnd: z.boolean(),
});

/** `GET /billing`: closed, or the account's billing. An amount is in the currency's smallest unit (cents) as Stripe holds it; null when it could not be read. */
export const billingStateSchema = z.union([
  z.strictObject({ open: z.literal(false) }),
  z.strictObject({
    open: z.literal(true),
    plan: z.enum(ACCOUNT_PLANS),
    offers: z.strictObject({ plus_month: price.nullable(), pro_month: price.nullable() }),
    subscription: subscriptionSummarySchema.nullable(),
    /** The creator code held, as text; `applies` is false once the account has paid, which locks it. */
    code: z.strictObject({ code: z.string().regex(CREATOR_CODE), applies: z.boolean() }).nullable(),
  }),
]);
export type BillingState = z.infer<typeof billingStateSchema>;

/** `POST /billing/checkout` and `POST /billing/portal`: Stripe's page, to open as it is. */
export const billingUrlSchema = z.strictObject({ url: z.string().max(2048) });
export const billingCodeSchema = z.strictObject({ code: z.string().regex(CREATOR_CODE) });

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
} as const;

export type BillingErrorCode = keyof typeof billingErrorStatuses;
