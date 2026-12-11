// The words and rules the Plan screen draws billing with, kept apart from the screen so they are tested as plain functions.
import { i18n } from "@lingui/core";
import { t } from "@lingui/core/macro";
import type { OpenBilling } from "./use-billing.ts";

/** "Dec 10": the day a paid period ends, in the person's own time zone and the language on screen. */
export function periodDay(ms: number): string {
  return i18n.date(ms, { month: "short", day: "numeric" });
}

/**
 * The line under a paid plan: "Plus, renews Dec 10", "Plus until Dec 10" (cancelled at the period's end), or what to do when the last payment failed.
 * Undefined for a plan with no subscription (Free, and Max, which the team's own accounts are on).
 */
export function statusLine(state: OpenBilling): string | undefined {
  const sub = state.subscription;
  if (sub === null || (state.plan !== "plus" && state.plan !== "pro")) {
    return undefined;
  }
  if (sub.status === "past_due") {
    return t`Your last payment didn’t go through. Update your card in Manage plan.`;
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

/** Whether the person can buy: billing is open and they are on Free with nothing subscribed (a paid plan is changed in the portal). */
export function canBuy(state: OpenBilling): boolean {
  return state.plan === "free" && state.subscription === null;
}

/** Whether the person has a subscription to manage in Stripe's portal. */
export function canManage(state: OpenBilling): boolean {
  return state.subscription !== null;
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
  const money = (cents: number): string =>
    i18n.number(cents / 100, {
      style: "currency",
      currency: price.currency.toUpperCase(),
      minimumFractionDigits: cents % 100 === 0 ? 0 : 2,
      maximumFractionDigits: 2,
    });
  return { first: money(price.amount - Math.round(price.amount / 2)), after: money(price.amount) };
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

/** Whether the person is on Plus and can move up to Pro, which Stripe's portal does (it prorates the switch). */
export function canSwitchToPro(state: OpenBilling): boolean {
  return state.plan === "plus" && state.subscription !== null;
}

/** Whether a typed code is worth sending: the backend upper-cases it and takes 3 to 20 letters and digits. */
export function looksLikeCode(text: string): boolean {
  return /^[A-Z0-9]{3,20}$/.test(text.trim().toUpperCase());
}
