/**
 * Plan & Sparks: the plan you're on and this week's Sparks.
 * Sparks are the work Sylo does for you, counted ("usage unit, weekly reset"). On a signed-in build the
 * numbers are your Sylo's own, asked for when a screen shows them (`./sparks-live.ts`, client protocol rules
 * 576 to 583), and the storage the same way (`usage`, rule 780: ../library/sync.ts); in the sample-data build they're a fixed sample, and the screens
 * that show them say so.
 *
 *   const plan = usePlan();                 // { tier, name, sparks: { used, limit, refillsAt }, storage }
 *   sparksLeft(plan) · usedPercent(plan)     // 244.8M · 2
 *   amount(250e6)                            // "250M"  (amounts carry a no-break space before "Sparks")
 *   refillLine(plan, now)                    // "Your weekly Sparks refill tomorrow."
 *
 * Plans and prices are the site's (sylo.im pricing), Free and Plus here (Self-host doesn't touch Sparks): Free $0 (250M Sparks a
 * week, 5 GB) · Plus $20 a month (1.25B Sparks a week, 25 GB). The week refills on Sunday at
 * midnight, local time, in this sample (the day and time zone are the plan's open question).
 */

import { t } from "@lingui/core/macro";
import type { StorageOverage } from "@sylo/protocol/client/files";
import { useMemo } from "react";
import { create } from "zustand";
import { MOCK } from "@/api";
import { renewsLine, storePrice } from "@/core/billing/plan-lines";
import type { CardSource, SurfaceCard } from "@/core/billing/plan-surface";
import type { StoreProduct } from "@/core/billing/purchases/types";
import { clock, clockNow, DAY, date, dayDiff, dayWords, startOfDay, weekday as weekdayLong } from "@/features/things/time";
import { i18n } from "@/i18n";
import { dayOnly, dayWithWeekday, timeOfDay, weekdayName } from "@/i18n/format";
import { useStorage } from "../../core/files/storage";
import { amount } from "./amount";

export { amount } from "./amount";

export type PlanTier = "free" | "plus" | "pro" | "max";

export type Plan = {
  tier: PlanTier;
  name: string;
  /** limit null = unlimited. `refillsAt` is the exact instant when `exact`, else a day (the sample's). */
  sparks: { used: number; limit: number | null; refillsAt: number; exact?: boolean };
  storage: { used: number; limit: number | null };
};

export type PlanOffer = { tier: PlanTier; name: string; price: string; sparks: string; storage: string; line: string };

/** What each plan gives (the site's pricing, in sentence case and without its marketing adjectives). Getters, so each line reads the language when a screen draws it. */
export const PLANS: readonly PlanOffer[] = [
  {
    tier: "free",
    get name() {
      return planName("free");
    },
    price: "$0",
    get sparks() {
      return t`250M Sparks a week`;
    },
    storage: "5 GB",
    get line() {
      return t`Your Sylo in the cloud, there whenever you need it.`;
    },
  },
  {
    tier: "plus",
    get name() {
      return planName("plus");
    },
    get price() {
      return t`$20 a month`;
    },
    get sparks() {
      return t`1.25B Sparks a week`;
    },
    storage: "25 GB",
    get line() {
      return t`Everything in Free, with five times the room for heavier weeks.`;
    },
  },
];

/** The Pro plan, listed where it is sold: through Stripe where web billing is open, through Apple on the iPhone. */
const PRO_OFFER: PlanOffer = {
  tier: "pro",
  get name() {
    return planName("pro");
  },
  price: "",
  get sparks() {
    return t`5B Sparks a week`;
  },
  storage: "100 GB",
  get line() {
    return t`Everything in Plus, with four times the room for the heaviest weeks.`;
  },
};

/** Stripe's amount as a price a month: "$19.99 a month", "$20 a month"; undefined when Stripe's amount could not be read. */
export function monthlyPrice(price: { readonly amount: number; readonly currency: string } | null): string | undefined {
  if (price === null) return undefined;
  const whole = price.amount % 100 === 0;
  const text = i18n.number(price.amount / 100, {
    style: "currency",
    currency: price.currency.toUpperCase(),
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: 2,
  });
  return t`${text} a month`;
}

/**
 * The plans the list shows where billing is open: Free, Plus and Pro, with Plus's and Pro's prices as Stripe holds them (an empty price where Stripe
 * could not be read: the card says so and offers no buying). A plan that is not for sale, Max, is added for the people on it.
 */
export function plansForSale(
  plan: Plan | undefined,
  offers: { readonly plus_month: Parameters<typeof monthlyPrice>[0]; readonly pro_month: Parameters<typeof monthlyPrice>[0] },
): readonly PlanOffer[] {
  const base = plan === undefined || plan.tier === "pro" ? PLANS : plansShown(plan);
  const priced = base.map((offer) => (offer.tier === "plus" ? { ...offer, price: monthlyPrice(offers.plus_month) ?? "" } : offer));
  const pro: PlanOffer = { ...PRO_OFFER, price: monthlyPrice(offers.pro_month) ?? "" };
  const at = priced.findIndex((offer) => offer.tier === "plus");
  return at < 0 ? [...priced, pro] : [...priced.slice(0, at + 1), pro, ...priced.slice(at + 1)];
}

/** What a plan that is not for sale (Max) gives in storage, as Free's 5 GB and Plus's 25 GB are written. */
const MAX_STORAGE = "100 GB";

/**
 * The plans the Plans list shows: Free and Plus, and, for a person on a plan that is not for sale (Max, which the team's own accounts are on), that plan
 * too, marked as theirs, so the screen never shows a plan they are not on as "Your plan".
 */
export function plansShown(plan: Plan): readonly PlanOffer[] {
  if (PLANS.some((offer) => offer.tier === plan.tier)) {
    return PLANS;
  }
  const limit = plan.sparks.limit;
  const amountOfLimit = limit === null ? "" : amount(limit);
  return [
    ...PLANS,
    {
      tier: plan.tier,
      name: plan.name,
      price: t`Not for sale`,
      sparks: limit === null ? t`Unlimited Sparks` : t`${amountOfLimit} Sparks a week`,
      storage: MAX_STORAGE,
      line: t`For the people building Sylo.`,
    },
  ];
}

/** A plan card's words, as Plan & Sparks draws a card core/billing/plan-surface.ts chose: no price on the iPhone's Free, and `renews` under the App Store's price. */
export type CardWords = { name: string; price: string | undefined; renews: string | undefined; sparks: string; storage: string; line: string };

/** What a card's prices are read from: the App Store's products on the iPhone, Stripe's amounts elsewhere. */
export type CardPrices = {
  readonly products: readonly StoreProduct[];
  readonly offers: Parameters<typeof plansForSale>[1] | undefined;
};

/** Max, which is not for sale, in the words of the plan your Sylo read (its own limit), or with no Sparks figure before it has said. */
function notForSale(plan: Plan | undefined): PlanOffer {
  const known = plan?.tier === "max" ? plansShown(plan).find((each) => each.tier === "max") : undefined;
  return known ?? { tier: "max", name: planName("max"), price: t`Not for sale`, sparks: "", storage: MAX_STORAGE, line: t`For the people building Sylo.` };
}

export function cardWords(card: SurfaceCard, from: CardSource, plan: Plan | undefined, prices: CardPrices): CardWords {
  const base = card.tier === "free" ? PLANS[0] : card.tier === "plus" ? PLANS[1] : card.tier === "pro" ? PRO_OFFER : notForSale(plan);
  const sold = card.tier === "plus" || card.tier === "pro" ? card.tier : undefined;
  const product = from === "apple" && sold !== undefined ? prices.products.find((each) => each.tier === sold) : undefined;
  const offered = from === "web" && sold !== undefined ? monthlyPrice(prices.offers?.[sold === "plus" ? "plus_month" : "pro_month"] ?? null) : undefined;
  const price =
    card.price === "none"
      ? undefined
      : card.price === "unavailable"
        ? t`Not available right now`
        : product !== undefined
          ? storePrice(product)
          : (offered ?? base?.price);
  return {
    name: product?.name ?? base?.name ?? planName(card.tier),
    price,
    renews: product === undefined || card.price !== "shown" ? undefined : renewsLine(product),
    sparks: base?.sparks ?? "",
    storage: base?.storage ?? "",
    line: base?.line ?? "",
  };
}

/** Sunday 00:00 after `now` (local): when this sample's week refills. */
export function nextRefill(now: number): number {
  const d = new Date(startOfDay(now));
  const toSunday = (7 - d.getDay()) % 7 || 7;
  return startOfDay(now) + toSunday * DAY;
}

function samplePlan(now: number, used = 5.2e6): Plan {
  return { tier: "free", name: "Free", sparks: { used, limit: 250e6, refillsAt: nextRefill(now) }, storage: { used: 1.2e9, limit: 5e9 } };
}

/** The plan's name as a person reads it. */
const PLAN_NAMES: Record<PlanTier, string> = { free: "Free", plus: "Plus", pro: "Pro", max: "Max" };

/** What your Sylo said of the week (client protocol, rule 577), as the plan card draws it. Storage isn't part of it: it keeps what it had. */
export type SparksReading = { plan: "free" | "plus" | "pro" | "max"; used: number; limit: number; renews: number };

type PlanStore = {
  plan: Plan;
  /** Whether the numbers are your Sylo's own, read just now or before, rather than the sample's. */
  live: boolean;
  /** Your Sylo's own reading of the week replaces the sample. */
  setLive: (reading: SparksReading) => void;
  /** Spend some Sparks (the sample's stand-in for `usage.changed`). */
  spend: (n: number) => void;
  /** Dev: a week nearly spent, or spent. */
  setUsed: (used: number) => void;
  /** Sign-out: the next person's plan is unread until their own Sylo says it, never the last person's. */
  reset: () => void;
};

export const usePlanStore = create<PlanStore>()((set) => ({
  plan: samplePlan(clockNow()),
  live: false,
  setLive: (reading) =>
    set((s) => ({
      live: true,
      plan: {
        ...s.plan,
        tier: reading.plan,
        name: PLAN_NAMES[reading.plan],
        sparks: { used: reading.used, limit: reading.limit, refillsAt: reading.renews, exact: true },
      },
    })),
  spend: (n) => set((s) => ({ plan: { ...s.plan, sparks: { ...s.plan.sparks, used: Math.min(s.plan.sparks.limit ?? Infinity, s.plan.sparks.used + n) } } })),
  setUsed: (used) => set((s) => ({ plan: { ...s.plan, sparks: { ...s.plan.sparks, used } } })),
  reset: () => set({ plan: samplePlan(clockNow()), live: false }),
}));

/**
 * The plan your Sylo said you're on, with the storage it last said (`usage`, client protocol rule 780) in place of the sample's once it was read.
 * Undefined in a signed-in build until your Sylo has answered: a plan nobody has read is not Free, so a screen says it is still asking (offline, or
 * the connection still opening) and never draws the sample's plan as yours. The sample-data build always has its sample.
 */
export function usePlan(): Plan | undefined {
  const plan = usePlanStore((s) => s.plan);
  const live = usePlanStore((s) => s.live);
  const usage = useStorage((s) => s.usage);
  return useMemo(() => planShown(plan, live, usage), [plan, live, usage]);
}

/** `usePlan`'s answer from the store and the storage read: nothing for a signed-in build that hasn't heard from your Sylo. */
export function planShown(plan: Plan, live: boolean, usage: { readonly used: number; readonly limit: number | null } | undefined): Plan | undefined {
  if (!live && !MOCK) return undefined;
  return usage ? { ...plan, storage: { used: usage.used, limit: usage.limit } } : plan;
}

/**
 * What is stored and the limit, as your Sylo last said (rule 780), else the sample's. Before a reading a signed-in build holds the sample's number:
 * `useStorageKnown` (features/library/sync.ts) says whether there is a real one, and a screen draws no bar without it.
 */
export function usePlanStorage(): Plan["storage"] {
  const sample = usePlanStore((s) => s.plan.storage);
  const usage = useStorage((s) => s.usage);
  return useMemo(() => (usage ? { used: usage.used, limit: usage.limit } : sample), [sample, usage]);
}

/** What your Sylo last said is kept past the plan (rule 780): the bytes, a month's cost in Sparks, the balance and whether saves wait; undefined while the plan holds everything. */
export function usePlanOverage(): StorageOverage | undefined {
  return useStorage((s) => s.usage?.overage);
}

/** Bytes, the storage way: "1.2 GB", "18 MB", "1 KB" (a no-break space); a little used never reads as nothing. */
export function bytes(n: number): string {
  if (n >= 1e9) return `${(Math.round((n / 1e9) * 10) / 10).toString()} GB`;
  if (n >= 1e6 || n <= 0) return `${Math.round(n / 1e6)} MB`;
  return `${Math.max(1, Math.round(n / 1e3))} KB`;
}

export function sparksLeft(p: Plan): number | null {
  return p.sparks.limit === null ? null : Math.max(0, p.sparks.limit - p.sparks.used);
}

/** Whole percent used, never "0%" while anything is used (and never 100% before it's all used). */
export function usedPercent(p: Plan): number {
  if (p.sparks.limit === null || p.sparks.limit === 0) return 0;
  const r = p.sparks.used / p.sparks.limit;
  if (r <= 0) return 0;
  if (r >= 1) return 100;
  return Math.min(99, Math.max(1, Math.round(r * 100)));
}

/** A plan's name in the language on screen (`Plan.name` is the English one the plan data carries). */
export function planName(tier: PlanTier): string {
  switch (tier) {
    case "free":
      return t`Free`;
    case "plus":
      return t`Plus`;
    case "pro":
      return t`Pro`;
    case "max":
      return t`Max`;
  }
}

/** When they refill, in the design's date words: "tomorrow", "on Sun, Oct 11"; at the exact time when it is known: "tomorrow at 3 PM". Korean reads through Intl. */
export function refillWhen(p: Plan, now: number): string {
  const at = p.sparks.refillsAt;
  if (p.sparks.exact === true) {
    const diff = dayDiff(now, at);
    const time = timeOfDay(at, () => clock(at));
    if (diff === 0) return t`at ${time}`;
    if (diff === 1) return t`tomorrow at ${time}`;
    if (diff > 1 && diff < 7) {
      const weekday = weekdayName(at, () => weekdayLong(at));
      return t`on ${weekday} at ${time}`;
    }
    const day = dayOnly(at, () => dayWords(at, now)).replace(/ /g, "\u00A0");
    return t`on ${day}`;
  }
  const days = Math.round((startOfDay(at) - startOfDay(now)) / DAY);
  if (days <= 0) return t`today`;
  if (days === 1) return t`tomorrow`;
  // no-break spaces inside the date: a line may break before "on", never inside "Sun, Oct 11"
  const day = dayWithWeekday(at, () => date(at, now)).replace(/ /g, "\u00A0");
  return t`on ${day}`;
}

/** From this percent used, the refill line says what's left in words ("About 10% … left"). */
export const LOW_AT = 90;

/** The plan card's line: plain while there's room; the designed words near the end, and at it. */
export function refillLine(p: Plan, now: number): string {
  const when = refillWhen(p, now);
  const pct = usedPercent(p);
  if (pct >= 100) return t`This week’s Sparks are used up. They refill ${when}.`;
  if (pct >= LOW_AT) {
    const left = 100 - pct;
    return t`About ${left}% of this week’s Sparks left. They refill ${when}.`;
  }
  return t`Your weekly Sparks refill ${when}.`;
}
