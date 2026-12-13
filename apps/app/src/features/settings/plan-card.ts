/**
 * The plan card at the top of Settings, in words: what a screen reader says for it and where a tap on it goes (./SparksMeter.tsx draws it).
 * The card is one way in, to Plan & Sparks, which holds the plan, the week's Sparks, where they went and the plans: no rows under it lead to the same places again.
 *
 *   planCardLabel(plan, now)   // "Free plan, 28% used, refills on Mon, Nov 24."
 *   planCardHint(true)         // "Opens your plan"   (an Android store build without the web link lists no plans: "Opens this week’s Sparks")
 */

import { t } from "@lingui/core/macro";
import { type Plan, planName, refillWhen, usedPercent } from "./sparks";

/** Where the card goes: Plan & Sparks, on every build (an Android store build's may have the meter and the usage alone, without the plans). */
export const PLAN_CARD_TARGET = "/settings/plan";

/** What the card is, read as one: the plan, how much of the week is used and when it refills; `asking` while the plan is still being asked for. */
export function planCardLabel(plan: Plan | undefined, now: number, asking: string): string {
  if (plan === undefined) return asking;
  const word = planName(plan.tier);
  if (plan.sparks.limit === null) return t`${word} plan, unlimited with your own keys.`;
  const pct = usedPercent(plan);
  const when = refillWhen(plan, now);
  return t`${word} plan, ${pct}% used, refills ${when}.`;
}

/** What a tap on the card does. */
export function planCardHint(plansShown: boolean): string {
  return plansShown ? t`Opens your plan` : t`Opens this week’s Sparks`;
}
