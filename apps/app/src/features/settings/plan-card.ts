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
export function planCardLabel(plan: Plan | undefined, now: number, asking: string, pinned = false): string {
  if (plan === undefined) return asking;
  if (pinned) {
    return pinnedCardLabel(plan, now);
  }
  const word = planName(plan.tier);
  if (plan.sparks.limit === null) return t`${word} plan, unlimited with your own keys.`;
  const pct = usedPercent(plan);
  const when = refillWhen(plan, now);
  return t`${word} plan, ${pct}% used, refills ${when}.`;
}

/** What a week with no limit is called: the person's own server's on a pinned install, and their own keys' otherwise. */
export function noLimitWords(pinned: boolean): { readonly title: string; readonly line: string } {
  return pinned
    ? { title: t`No limit on your server`, line: t`No limit on your server.` }
    : { title: t`Unlimited with your own keys`, line: t`Unlimited with your own keys.` };
}

/**
 * The Plan screen's storage line: what is used of the plan's room, with its bar; on a pinned install only what is used, with no bar, as the
 * storage screen says it (its server has no plans, and answers its room as the largest exact number a frame carries).
 */
export function storageWords(usedBytes: string, limitBytes: string, pinned: boolean): { readonly line: string; readonly label: string; readonly bar: boolean } {
  // the names are the messages' placeholders, and so their ids in the catalogs: they stay the Plan screen's own (`usedBytes`, `limitBytes`)
  if (pinned) return { line: t`${usedBytes} used`, label: t`Storage: ${usedBytes} used`, bar: false };
  return limitBytes
    ? { line: t`${usedBytes} of ${limitBytes}`, label: t`Storage: ${usedBytes} of ${limitBytes}`, bar: true }
    : { line: t`${usedBytes} of your own disk`, label: t`Storage: ${usedBytes} of unlimited`, bar: true };
}

/** The card's words on a pinned install: the week, never a plan's name. */
function pinnedCardLabel(plan: Plan, now: number): string {
  if (plan.sparks.limit === null) return t`This week, no limit on your server.`;
  const pct = usedPercent(plan);
  const when = refillWhen(plan, now);
  return t`This week, ${pct}% used, refills ${when}.`;
}

/** What a tap on the card does. */
export function planCardHint(plansShown: boolean): string {
  return plansShown ? t`Opens your plan` : t`Opens this week’s Sparks`;
}
