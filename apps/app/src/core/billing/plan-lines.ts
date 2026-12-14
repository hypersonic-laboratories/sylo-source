// The words and rules the Plan screen draws billing with, kept apart from the screen so they are tested as plain functions.
import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import { type SubscriptionSource, sourceOf } from "@sylo/protocol/api/billing";
import type { ManageResult, RestoreResult, SubscribeResult } from "./apple/apple-billing.ts";
import { type AppleRefusal, type BillingProblem, billingProblemLine } from "./billing-client.ts";
import type { StoreError, StoreProduct } from "./purchases/types.ts";
import type { OpenBilling } from "./use-billing.ts";

/** "Dec 10": the day a paid period ends, in the person's own time zone and the language on screen. */
export function periodDay(ms: number): string {
  return i18n.date(ms, { month: "short", day: "numeric" });
}

/** The ways this screen has to the subscription's own page: Stripe's portal, and Apple's sheet. */
export interface ManageWays {
  readonly portal: boolean;
  readonly apple: boolean;
}

/**
 * The line under a paid plan: "Plus, renews Dec 10", "Plus until Dec 10" (cancelled at the period's end), or what to do when the last payment failed,
 * where the screen has the way to it. Undefined for a plan with no subscription (Free, and Max, which the team's own accounts are on).
 */
export function statusLine(state: OpenBilling, ways: ManageWays = { portal: true, apple: false }): string | undefined {
  const sub = state.subscription;
  if (sub === null || (state.plan !== "plus" && state.plan !== "pro")) {
    return undefined;
  }
  if (sub.status === "past_due") {
    return pastDueLine(sourceOf(sub), ways);
  }
  const plus = state.plan === "plus";
  if (sub.periodEnd === null) {
    return plus ? t`Plus` : t`Pro`;
  }
  const day = periodDay(sub.periodEnd);
  if (sub.cancelAtPeriodEnd) {
    return plus ? t`Plus until ${day}` : t`Pro until ${day}`;
  }
  return plus ? t`Plus, renews ${day}` : t`Pro, renews ${day}`;
}

/** A failed payment, and where it is put right, where this screen has the way there. */
function pastDueLine(source: SubscriptionSource, ways: ManageWays): string {
  if (source === "apple") {
    return ways.apple ? APPLE_WORDS.pastDueHere : APPLE_WORDS.pastDueElsewhere;
  }
  return ways.portal ? t`Your last payment didn’t go through. Update your card in Manage plan.` : APPLE_WORDS.pastDueNoWay;
}

/** Whether the person can buy: billing is open and they are on Free with nothing subscribed (a paid plan is changed in the portal). */
export function canBuy(state: OpenBilling): boolean {
  return state.plan === "free" && state.subscription === null;
}

/** The held code's line, or undefined when none is held or it no longer applies (the account has paid). */
export function codeLine(state: OpenBilling): string | undefined {
  const held = state.code;
  if (held === null || !held.applies) {
    return undefined;
  }
  const code = held.code;
  return t`${code}: half off your first month of Plus`;
}

/**
 * What the Plus card shows while a held code still applies: the first month at half off, in Stripe's own rounding (a half cent goes up, as Checkout's
 * "-$10.00" on $19.99 does), then the full price. Undefined with no code to apply or no price Stripe could give.
 */
export function firstMonthOffer(state: OpenBilling): { readonly first: string; readonly after: string } | undefined {
  const price = state.offers.plus_month;
  const held = state.code;
  if (!canBuy(state) || held === null || !held.applies || price === null) {
    return undefined;
  }
  return { first: stripeMoney(price.amount - Math.round(price.amount / 2), price.currency), after: stripeMoney(price.amount, price.currency) };
}

/** An amount in Stripe's cents and currency, as the web's plan cards write it: "$19.99", "$20". */
function stripeMoney(cents: number, currency: string): string {
  return i18n.number(cents / 100, {
    style: "currency",
    currency: currency.toUpperCase(),
    minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
    maximumFractionDigits: 2,
  });
}

/** Stripe's amount as a price a month: "$19.99 a month", "$20 a month"; undefined when Stripe's amount could not be read. */
export function monthlyPrice(price: { readonly amount: number; readonly currency: string } | null): string | undefined {
  if (price === null) {
    return undefined;
  }
  const text = stripeMoney(price.amount, price.currency);
  return t`${text} a month`;
}

/** On a paid plan, the line saying the held code was used on the first month; undefined when no code was used (or none is held and locked). */
export function codeUsedLine(state: OpenBilling): string | undefined {
  const held = state.code;
  if (state.subscription === null || held === null || held.applies) {
    return undefined;
  }
  const code = held.code;
  return t`${code} took half off your first month.`;
}

/** What the Plan screen says on coming back from a Checkout the person left without paying (`?checkout=cancelled`); undefined for any other return. */
export function checkoutReturnLine(value: string | undefined): string | undefined {
  return value === "cancelled" ? t`Checkout was cancelled. You weren’t charged.` : undefined;
}

/** Whether a typed code is worth sending: the backend upper-cases it and takes 3 to 20 letters and digits. */
export function looksLikeCode(text: string): boolean {
  return /^[A-Z0-9]{3,20}$/.test(text.trim().toUpperCase());
}

/** What the screen says of buying through Apple, and of a plan bought there seen from elsewhere. Getters, so each reads the language when drawn. */
export const APPLE_WORDS = Object.freeze({
  get subscribe(): string {
    return t`Subscribe`;
  },
  subscribeTo(name: string): string {
    return t`Subscribe to ${name}`;
  },
  get subscribeHint(): string {
    return t`Opens the App Store to subscribe`;
  },
  get renewsMonth(): string {
    return t`Renews every month until you cancel.`;
  },
  get renewsYear(): string {
    return t`Renews every year until you cancel.`;
  },
  get switchHint(): string {
    return t`Opens the App Store, where you confirm the switch and see what it costs`;
  },
  get manageHint(): string {
    return t`Opens your App Store subscriptions, where you change or cancel your plan`;
  },
  get restore(): string {
    return t`Restore purchases`;
  },
  get restoreHint(): string {
    return t`Asks the App Store for a subscription on your Apple account`;
  },
  get restored(): string {
    return t`Your subscription is restored.`;
  },
  get restoreNothing(): string {
    return t`There’s no Sylo subscription on this Apple account.`;
  },
  get loading(): string {
    return t`Getting the plans from the App Store…`;
  },
  get productsFailed(): string {
    return t`The App Store didn’t answer.`;
  },
  get notSold(): string {
    return t`These plans aren’t sold in your App Store country yet.`;
  },
  get appleAccountTaken(): string {
    return t`This Apple account already pays for a Sylo plan. If it’s yours, tap Restore purchases.`;
  },
  get pending(): string {
    return t`Waiting for approval. Your plan starts as soon as it’s approved.`;
  },
  get saved(): string {
    return t`Your purchase went through. It’s added to your plan as soon as Sylo can be reached.`;
  },
  get notBought(): string {
    return t`Nothing was bought, so you weren’t charged.`;
  },
  get otherAccount(): string {
    return t`This subscription belongs to another Sylo account. Sign in to that account to use it.`;
  },
  get testPurchase(): string {
    return t`That was a test purchase, which this account can’t use.`;
  },
  get webPlanHeld(): string {
    return t`You already have a plan bought on the web.`;
  },
  get payingTwice(): string {
    return t`You’re paying twice, once on the web and once through Apple. Cancel one of them so you pay only once.`;
  },
  get deleting(): string {
    return t`Your account is being deleted, so nothing can be bought on it.`;
  },
  get storeNetwork(): string {
    return t`Couldn’t reach the App Store. Check your connection and try again.`;
  },
  get notAllowed(): string {
    return t`Purchases are turned off on this iPhone. They can be allowed in Screen Time.`;
  },
  get productUnavailable(): string {
    return t`This plan isn’t sold in your App Store country right now.`;
  },
  get unverified(): string {
    return t`The App Store couldn’t confirm this purchase. Try Restore purchases in a moment.`;
  },
  get storeUnknown(): string {
    return t`The App Store had a problem. Try again in a moment.`;
  },
  get pastDueHere(): string {
    return t`Apple couldn’t take your last payment. Update it in Manage plan.`;
  },
  get pastDueElsewhere(): string {
    return t`Apple couldn’t take your last payment. Update it on your iPhone.`;
  },
  /** A web subscription's failed payment where this screen has no way to Stripe's portal. */
  get pastDueNoWay(): string {
    return t`Your last payment didn’t go through.`;
  },
  get boughtOnIphone(): string {
    return t`Bought on your iPhone`;
  },
  get manageApple(): string {
    return t`Manage in your Apple account`;
  },
  get boughtOnWeb(): string {
    return t`Bought on the web`;
  },
  get offline(): string {
    return t`Couldn’t reach Sylo. Your plans show once you’re back online.`;
  },
});

/** The App Store's price for its period, the amount billed headlining the card: "$22.99 a month"; another period, the price alone. */
export function storePrice(product: Pick<StoreProduct, "price" | "period">): string {
  const text = product.price;
  if (product.period.count !== 1) {
    return text;
  }
  if (product.period.unit === "month") {
    return t`${text} a month`;
  }
  return product.period.unit === "year" ? t`${text} a year` : text;
}

/** How long a subscription runs, under its price, as Apple asks a plan to say; undefined for a period the products don't have. */
export function renewsLine(product: Pick<StoreProduct, "period">): string | undefined {
  if (product.period.count !== 1) {
    return undefined;
  }
  if (product.period.unit === "month") {
    return APPLE_WORDS.renewsMonth;
  }
  return product.period.unit === "year" ? APPLE_WORDS.renewsYear : undefined;
}

/** What a flow on the Plan screen ended with, as the person reads it: quiet words, or a problem. `waiting` stays until the plan arrives. */
export interface Said {
  readonly text: string;
  readonly tone: "quiet" | "problem";
  readonly waiting?: true;
}

const quiet = (text: string): Said => ({ text, tone: "quiet" });
const problem = (text: string): Said => ({ text, tone: "problem" });

/** The App Store's own error, in words; nothing for a sheet the person closed. */
export function storeErrorLine(error: StoreError): string | undefined {
  switch (error) {
    case "cancelled":
      return undefined;
    case "unavailable":
    case "network":
      return APPLE_WORDS.storeNetwork;
    case "not_allowed":
      return APPLE_WORDS.notAllowed;
    case "product_unavailable":
      return APPLE_WORDS.productUnavailable;
    case "unverified":
      return APPLE_WORDS.unverified;
    default:
      return APPLE_WORDS.storeUnknown;
  }
}

/** A posted transaction the backend refused for good, in words. */
export function refusalLine(code: AppleRefusal): string {
  switch (code) {
    case "apple_other_account":
      return APPLE_WORDS.otherAccount;
    case "apple_unverified":
      return APPLE_WORDS.unverified;
    case "apple_environment":
      return APPLE_WORDS.testPurchase;
    default:
      return billingProblemLine("unexpected");
  }
}

/** Why the backend wouldn't start a purchase, in words: on the iPhone a web plan has no Manage plan here, so it is said as a fact. */
export function beginProblemLine(why: BillingProblem): string {
  switch (why) {
    case "already_subscribed":
      return APPLE_WORDS.webPlanHeld;
    case "account_deleting":
      return APPLE_WORDS.deleting;
    default:
      return billingProblemLine(why);
  }
}

function storeProblem(error: StoreError): Said | undefined {
  const text = storeErrorLine(error);
  return text === undefined ? undefined : problem(text);
}

/** Subscribe's or Switch to Pro's end. Bought says nothing here: the plan shows itself in "Your plan". */
export function subscribeSaid(result: SubscribeResult): Said | undefined {
  switch (result.kind) {
    case "bought":
      return undefined;
    case "pending":
      return { text: APPLE_WORDS.pending, tone: "quiet", waiting: true };
    case "cancelled":
      return quiet(APPLE_WORDS.notBought);
    case "refused":
      return problem(refusalLine(result.code));
    case "later":
      return quiet(APPLE_WORDS.saved);
    case "failed":
      return storeProblem(result.error);
    default:
      return problem(beginProblemLine(result.problem));
  }
}

/** Restore purchases' end; nothing for Apple's sign-in closed by the person. */
export function restoreSaid(result: RestoreResult): Said | undefined {
  switch (result.kind) {
    case "restored":
      return quiet(APPLE_WORDS.restored);
    case "nothing":
      return quiet(APPLE_WORDS.restoreNothing);
    case "refused":
      return problem(refusalLine(result.code));
    case "later":
      return problem(billingProblemLine("network"));
    case "cancelled":
      return undefined;
    default:
      return storeProblem(result.error);
  }
}

/** The way back from Apple's manage sheet: nothing once the plan was read again, which shows itself. */
export function manageSaid(result: ManageResult): Said | undefined {
  switch (result.kind) {
    case "read":
      return undefined;
    case "unread":
      return problem(billingProblemLine(result.problem));
    default:
      return storeProblem(result.error);
  }
}
