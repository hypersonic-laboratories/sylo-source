// What Plan & Sparks shows of billing, decided in one place from the platform, the build (RELEASE.store), what the backend's `GET /billing` says is open
// and held, and on the iPhone what the App Store said. The screen draws what this answers and decides nothing of it itself.
import { type OpenBillingState, type SubscriptionSource, sourceOf, sourcesOf } from "@sylo/protocol/api/billing";
import type { StoreRead } from "./apple/apple-billing.ts";
import type { StoreProduct } from "./purchases/types.ts";
import type { Billing } from "./use-billing.ts";

/** The platform the screen draws for: the desktop app's window is the web. */
export type SurfaceOs = "ios" | "android" | "web";

/** What a build may sell and link to: RELEASE.store. */
export interface StoreFlags {
  readonly build: boolean;
  readonly webLink: boolean;
}

export type PlanTier = OpenBillingState["plan"];

/** The iPhone's read of the App Store as the screen opens: still asking, or what it said. */
export type StoreSide = { readonly kind: "loading" } | ({ readonly kind: "read" } & StoreRead);

export interface SurfaceInput {
  readonly os: SurfaceOs;
  readonly store: StoreFlags;
  readonly billing: Billing;
  /** The newest read of `GET /billing` got no answer, and nothing open was shown before it. */
  readonly unread: boolean;
  /** The plan your Sylo says the person is on, for where billing is closed; undefined while it is asked for. */
  readonly tier: PlanTier | undefined;
  /** What the App Store said; read on the iPhone only, where Apple's path is open. */
  readonly apple: StoreSide;
  /** The install is pinned to a person's server (core/server/pinned.ts), which has no plans. */
  readonly pinned?: boolean;
}

/** A card's button: Apple's purchase sheet, Pro through Apple's upgrade, Stripe's Checkout, or Stripe's portal on the switch to Pro. */
export type CardButton = "subscribe" | "switch-apple" | "get" | "switch-portal";

export interface SurfaceCard {
  readonly tier: PlanTier;
  readonly yours: boolean;
  /** "shown": its price (the App Store's, Stripe's, the sample's or "Not for sale"); "none": no price (Free on the iPhone); "unavailable": none could be read. */
  readonly price: "shown" | "none" | "unavailable";
  readonly button: CardButton | undefined;
  /** "Plus opens when Sylo launches." under it. */
  readonly soon: boolean;
}

/** Where the cards' plans and prices come from: the App Store's products, Stripe's amounts, or the typed sample. */
export type CardSource = "apple" | "web" | "sample";

/** The "Your plan" group, for a person with a subscription. */
export interface YourPlan {
  /** Manage plan, opening Stripe's portal. */
  readonly managePortal: boolean;
  /** Manage plan, opening Apple's subscriptions sheet. */
  readonly manageApple: boolean;
  /** "Bought on the web": a fact, with no way to it from here. */
  readonly boughtOnWeb: boolean;
  /** "Bought on your iPhone", and the way to Apple's subscriptions page in the browser. */
  readonly boughtOnIphone: boolean;
  /** The person pays in two places, on the web and through Apple. */
  readonly twice: boolean;
}

/** A quiet line about the plans: the App Store being asked, its failure (with Try again), not sold here, the Apple account taken, or no backend. */
export type SurfaceLine = "loading" | "failed" | "not-sold" | "taken" | "offline";

export interface PlanSurface {
  readonly yourPlan: YourPlan | undefined;
  readonly cards: { readonly from: CardSource; readonly list: readonly SurfaceCard[] } | undefined;
  readonly line: SurfaceLine | undefined;
  /** Restore purchases, with the Terms of Use and the Privacy Policy. */
  readonly restore: boolean;
  /** The iPhone's rows that buy a plan on the web: a build with the link, web billing open, the US storefront, a Free person with nothing held. */
  readonly webRows: boolean;
  /** The creator-code row. */
  readonly code: boolean;
}

const NOTHING: PlanSurface = { yourPlan: undefined, cards: undefined, line: undefined, restore: false, webRows: false, code: false };

interface Held {
  readonly any: boolean;
  /** The source of the subscription that holds the plan. */
  readonly source: SubscriptionSource | undefined;
  readonly stripe: boolean;
  readonly apple: boolean;
  readonly twice: boolean;
}

function heldBy(open: OpenBillingState | undefined): Held {
  const sub = open?.subscription ?? null;
  if (sub === null) {
    return { any: false, source: undefined, stripe: false, apple: false, twice: false };
  }
  const source = sourceOf(sub);
  const also = sub.alsoLive ?? null;
  const twice = also !== null && also !== source;
  return { any: true, source, stripe: source === "stripe" || also === "stripe", apple: source === "apple" || also === "apple", twice };
}

/** "Your plan": Stripe's portal where this build reaches it, else "Bought on the web"; Apple's sheet on the iPhone, else "Bought on your iPhone". */
function yourPlanOf(held: Held, portal: boolean, onIphone: boolean): YourPlan | undefined {
  if (!held.any) {
    return undefined;
  }
  return {
    managePortal: held.stripe && portal,
    manageApple: held.apple && onIphone,
    boughtOnWeb: held.stripe && !portal,
    boughtOnIphone: held.apple && !onIphone,
    twice: held.twice,
  };
}

/** Free, with no subscription from either source: the one person a plan is sold to. */
function buyer(open: OpenBillingState): boolean {
  return open.plan === "free" && open.subscription === null;
}

/** A Plus subscriber of this one source alone, who may move up to Pro the way they bought Plus. */
function movesUp(open: OpenBillingState, held: Held, source: SubscriptionSource): boolean {
  return open.plan === "plus" && held.source === source && !held.twice;
}

function card(tier: PlanTier, yours: PlanTier | undefined, fields: Partial<Omit<SurfaceCard, "tier" | "yours">> = {}): SurfaceCard {
  return { tier, yours: tier === yours, price: "shown", button: undefined, soon: false, ...fields };
}

/** Max is listed only for the people on it, as it is not for sale. */
function withMax(list: SurfaceCard[], yours: PlanTier | undefined): readonly SurfaceCard[] {
  return yours === "max" ? [...list, card("max", yours)] : list;
}

/**
 * What Plan & Sparks shows of billing. The hero, the meter, where the Sparks went and Storage are shown in every state; this says the rest.
 * An iPhone sells only through Apple, in every build; an Android store build sells nothing in the app and lists plans only with the web link;
 * the web, the desktop app and Android builds that are not for a store sell through Stripe where it is open.
 */
export function planSurface(input: SurfaceInput): PlanSurface {
  // a person's own server has no plans: no cards, no plan of theirs, no sample, on every platform
  if (input.pinned === true) {
    return NOTHING;
  }
  const open = input.billing.kind === "open" ? input.billing.state : undefined;
  const yours = open?.plan ?? input.tier;
  if (input.os === "ios") {
    return iphone(input, open, yours);
  }
  if (input.os === "android" && input.store.build) {
    return androidStore(input.store, open, yours);
  }
  return elsewhere(open, yours);
}

/** Plus's and Pro's cards, each with its price where one was read: bought by a buyer, Pro moved up to by that source's own Plus. */
function paidCards(
  yours: PlanTier | undefined,
  priced: (tier: "plus" | "pro") => boolean,
  way: { buys: boolean; up: boolean; buy: CardButton; move: CardButton },
) {
  const price = (tier: "plus" | "pro") => (priced(tier) ? "shown" : "unavailable");
  const button = (tier: "plus" | "pro"): CardButton | undefined => {
    if (!priced(tier)) {
      return undefined;
    }
    if (way.buys) {
      return way.buy;
    }
    return tier === "pro" && way.up ? way.move : undefined;
  };
  return [card("plus", yours, { price: price("plus"), button: button("plus") }), card("pro", yours, { price: price("pro"), button: button("pro") })];
}

/** No price of the App Store's to show yet: Free alone (and Max for those on it), so every price on the iPhone's screen is the App Store's. */
function unpriced(yours: PlanTier | undefined): NonNullable<PlanSurface["cards"]> {
  return { from: "apple", list: withMax([card("free", yours, { price: "none" })], yours) };
}

function iphone(input: SurfaceInput, open: OpenBillingState | undefined, yours: PlanTier | undefined): PlanSurface {
  if (open === undefined) {
    return input.unread ? { ...NOTHING, line: "offline" } : NOTHING;
  }
  const sources = sourcesOf(open);
  const held = heldBy(open);
  const side = input.apple;
  const usa = side.kind === "read" && side.storefront === "USA";
  const portal = input.store.webLink && sources.web && usa;
  // an Apple subscription is managed in Apple's own sheet, which needs no backend
  const yourPlan = yourPlanOf(held, portal, true);
  if (!sources.apple) {
    return { ...NOTHING, yourPlan };
  }
  const base = { ...NOTHING, yourPlan, restore: true };
  if (side.kind === "loading") {
    return { ...base, cards: unpriced(yours), line: "loading" };
  }
  if (side.products.kind !== "loaded") {
    return { ...base, cards: unpriced(yours), line: side.products.kind === "failed" ? "failed" : "not-sold" };
  }
  return appleSold(open, held, yours, side.held, side.products.products, { base, webLinked: portal });
}

/** The App Store's plans as it sells them here, by what this iPhone's Apple account already pays for. */
function appleSold(
  open: OpenBillingState,
  held: Held,
  yours: PlanTier | undefined,
  apple: StoreRead["held"],
  products: readonly StoreProduct[],
  { base, webLinked }: { readonly base: PlanSurface; readonly webLinked: boolean },
): PlanSurface {
  // what this Apple account pays for couldn't be read: nothing is sold to a buyer until it is, as when the products couldn't be
  if (buyer(open) && apple === "unknown") {
    return { ...base, cards: unpriced(yours), line: "failed" };
  }
  const sold = new Set(products.map((product) => product.tier));
  // Subscribe only where the Apple account pays for nothing of ours; Switch to Pro only where it pays for this account's Plus, which Apple then upgrades
  const buys = buyer(open) && apple === "nothing";
  const way = { buys, up: movesUp(open, held, "apple") && apple === "own", buy: "subscribe", move: "switch-apple" } as const;
  // a row names the web's own price, so a plan Stripe couldn't price has none, and with neither there is no group
  const webPriced = open.offers.plus_month !== null || open.offers.pro_month !== null;
  return {
    ...base,
    cards: { from: "apple", list: withMax([card("free", yours, { price: "none" }), ...paidCards(yours, (tier) => sold.has(tier), way)], yours) },
    line: buyer(open) && apple === "taken" ? "taken" : undefined,
    webRows: webLinked && buys && webPriced,
  };
}

/** Stripe's cards, as the web has them: Get on Plus and Pro for a buyer, Switch to Pro through the portal for Stripe's Plus. */
function webCards(open: OpenBillingState, held: Held, yours: PlanTier | undefined): { readonly from: "web"; readonly list: readonly SurfaceCard[] } {
  const priced = (tier: "plus" | "pro") => (tier === "plus" ? open.offers.plus_month : open.offers.pro_month) !== null;
  const way = { buys: buyer(open), up: movesUp(open, held, "stripe"), buy: "get", move: "switch-portal" } as const;
  return { from: "web", list: withMax([card("free", yours), ...paidCards(yours, priced, way)], yours) };
}

function androidStore(store: StoreFlags, open: OpenBillingState | undefined, yours: PlanTier | undefined): PlanSurface {
  const held = heldBy(open);
  const web = open !== undefined && store.webLink && sourcesOf(open).web;
  const yourPlan = yourPlanOf(held, web, false);
  // no web link, or web billing not open: the person's own plan and the Sparks, and no list of plans to buy nowhere
  if (open === undefined || !web) {
    return { ...NOTHING, yourPlan };
  }
  return { ...NOTHING, yourPlan, cards: webCards(open, held, yours) };
}

function elsewhere(open: OpenBillingState | undefined, yours: PlanTier | undefined): PlanSurface {
  const held = heldBy(open);
  const web = open !== undefined && sourcesOf(open).web;
  const yourPlan = yourPlanOf(held, web, false);
  if (open === undefined || !web) {
    // the typed sample, as before billing: Plus says when it opens, unless the person already pays through Apple
    const extra = yours === "pro" || yours === "max" ? [card(yours, yours, { price: yours === "pro" ? "none" : "shown" })] : [];
    const list = [card("free", yours), card("plus", yours, { soon: yours !== "plus" && !held.apple }), ...extra];
    return { ...NOTHING, yourPlan, cards: { from: "sample", list } };
  }
  return { ...NOTHING, yourPlan, cards: webCards(open, held, yours), code: buyer(open) };
}

/** Whether Plan & Sparks lists plans in this build at all: an Android store build without the web link has the meter and the usage alone. */
export function plansListed(os: SurfaceOs, store: StoreFlags): boolean {
  return !(os === "android" && store.build && !store.webLink);
}

/** A live Apple subscription that renews: deleting the account doesn't cancel it, so the delete card says so. */
export function appleKeepsCharging(billing: Billing): boolean {
  const sub = billing.kind === "open" ? billing.state.subscription : null;
  if (sub === null) {
    return false;
  }
  return (sourceOf(sub) === "apple" && !sub.cancelAtPeriodEnd) || sub.alsoLive === "apple";
}

/** The platform a surface is drawn for, from react-native's `Platform.OS`: anything that isn't a phone is the web. */
export function surfaceOs(platform: string): SurfaceOs {
  return platform === "ios" || platform === "android" ? platform : "web";
}

/** Apple's own page of the subscriptions an Apple account pays for, opened in the browser away from the iPhone. */
export const APPLE_SUBSCRIPTIONS = "https://apps.apple.com/account/subscriptions";
