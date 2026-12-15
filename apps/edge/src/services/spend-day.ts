// The account's spend ceiling on a standalone server, which sells no plans and gives no Sparks: one ceiling over each account's paid work in a UTC day, set by
// the server's own configuration (`SPEND_DAY_USD`, read by `standalone.ts` alone), enforced where every paid call already asks (`account-spend.ts`).
import type { Ceiling } from "@sylo/loop/extract";
import type { PlanId } from "../sparks.ts";
import type { PlanSource } from "./services.ts";

/** Each account's dollars a day when `SPEND_DAY_USD` is unset. */
export const DEFAULT_SPEND_DAY_USD = 20;
/** Paid calls a dollar of the ceiling allows, the ratio the paid plans' and Max's days hold (`ACCOUNT_SPEND.paid`, `MAX_PLAN_DAY`). */
export const SPEND_DAY_CALLS_PER_USD = 1000;
/** The value that removes the ceiling: the person's own key then pays for whatever their Sylo does. */
export const NO_SPEND_DAY = "off";

const DOLLARS = /^[0-9]+(?:\.[0-9]+)?$/u;

/** A day with no ceiling: only the exact word `off` reads as it. */
const UNLIMITED: Ceiling = Object.freeze({ usd: Number.POSITIVE_INFINITY, calls: Number.POSITIVE_INFINITY });

/** The day a value reads as, and whether the value could not be read: then the day is the default's, and the server warns of it. */
export interface SpendDayRead {
  readonly day: Ceiling;
  readonly unreadable: boolean;
}

/**
 * `SPEND_DAY_USD` as read, a closed set: unset (absent, null as workerd binds an unset variable, or empty), `DEFAULT_SPEND_DAY_USD`; a positive number of
 * dollars in plain decimals (`5`, `7.5`), with its calls at `SPEND_DAY_CALLS_PER_USD`; exactly `off`, no ceiling. Anything else is the default, marked
 * unreadable.
 */
export function readSpendDay(value: string | null | undefined): SpendDayRead {
  if (value === undefined || value === null || value === "") {
    return { day: dayOf(DEFAULT_SPEND_DAY_USD), unreadable: false };
  }
  if (value === NO_SPEND_DAY) {
    return { day: UNLIMITED, unreadable: false };
  }
  const usd = Number(value);
  const readable = DOLLARS.test(value) && Number.isFinite(usd) && usd > 0;
  return readable ? { day: dayOf(usd), unreadable: false } : { day: dayOf(DEFAULT_SPEND_DAY_USD), unreadable: true };
}

/** The ceiling a standalone server holds each account to. */
export function spendDayOf(value: string | null | undefined): Ceiling {
  return readSpendDay(value).day;
}

/**
 * The plan a place with a configured day says each account is on: `max`, as the client protocol names a plan in every meter (rule 579), over a week that never
 * runs out, so the day is the one limit. Known, so nothing waits on a read of it.
 */
export const CONFIGURED_PLAN: { readonly id: PlanId; readonly sparksPerWeek: number; readonly known: true } = Object.freeze({
  id: "max",
  sparksPerWeek: Number.MAX_SAFE_INTEGER,
  known: true,
});

/** What a plan says to the account's ledger (`AccountSpendHost`): the day's ceiling, and the plan with its week. */
export interface PlanSaid {
  readonly ceiling: () => Ceiling;
  readonly plan: () => { readonly id: PlanId; readonly sparksPerWeek: number; readonly known?: boolean };
}

/**
 * The day and the plan the account's ledger reads where this Sylo runs: a configured day's where the place sets one, and then `own`, the place's lookup, is
 * never read, so no plan is asked of a backend and `ADMIN_ACCOUNTS` moves nothing; else `own`, and the relay's where the plan is the relay's to say.
 */
export function planSaidBy(source: PlanSource, own: PlanSaid): PlanSaid & { readonly relayPlan: boolean } {
  if (typeof source === "object") {
    return { ceiling: () => source.day, plan: () => CONFIGURED_PLAN, relayPlan: false };
  }
  return { ceiling: own.ceiling, plan: own.plan, relayPlan: source === "relay" };
}

// Rounded, so float dust (0.29 * 1000) never takes a call off; never below one call for a ceiling above nothing.
function dayOf(usd: number): Ceiling {
  return { usd, calls: Math.max(1, Math.round(usd * SPEND_DAY_CALLS_PER_USD)) };
}
