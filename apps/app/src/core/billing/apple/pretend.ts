// Dev, on sample data only: the Plan screen's billing for previews and renders away from an iPhone. A scripted App Store (../purchases/fake.ts) and a
// pretend backend whose plan moves to what was bought, so the flows run end to end in a browser. PlanScreen requires this file under `__DEV__` alone,
// so a release bundle never carries it (features/settings/PlanScreen.render.test.ts pins that).
import type { BillingOffer, BillingState, OpenBillingState, SubscriptionSummary } from "@sylo/protocol/api/billing";
import type { BillingApi } from "../billing-api.ts";
import type { BillingResult } from "../billing-client.ts";
import { restoreSaid, type Said, subscribeSaid } from "../plan-lines.ts";
import type { StoreFlags, SurfaceOs } from "../plan-surface.ts";
import { FakePurchases, fakeProduct, fakeTransaction } from "../purchases/fake.ts";
import { storeProductIds, tierOf } from "../purchases/product-ids.ts";
import type { PurchaseResult, Purchases, StoreProduct, StoreResult, StoreTransaction } from "../purchases/types.ts";
import type { AppleDeps } from "./apple-billing.ts";
import { AppleInbox } from "./inbox.ts";

/** The address's dev words: `as`, `billing`, `web`, `products`, `storefront`, `appleid`, `next` and `said` (features/settings/devRoutes.ts lists them). */
export interface PretendWords {
  readonly as?: string;
  readonly billing?: string;
  readonly web?: string;
  readonly products?: string;
  readonly storefront?: string;
  readonly appleid?: string;
  readonly next?: string;
  readonly said?: string;
}

export interface PretendPlan {
  /** The platform and build drawn for (`as`); undefined: this one's own. */
  readonly os: SurfaceOs | undefined;
  readonly store: StoreFlags | undefined;
  /** The pretend backend; undefined without `billing`, so the screen is the sample as it always was. */
  readonly api: BillingApi | undefined;
  readonly deps: AppleDeps | undefined;
  /** A flow's line drawn from the start (`said`), to look at each one. */
  readonly said: Said | undefined;
}

const TOKEN = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
const DAY = 86_400_000;
const IDS = storeProductIds("com.example.sylo");
const OFFERS = { plus_month: { amount: 1999, currency: "usd" }, pro_month: { amount: 9999, currency: "usd" } } as const;

const PLATFORMS: Readonly<Record<string, { readonly os: SurfaceOs; readonly store: StoreFlags | undefined }>> = {
  ios: { os: "ios", store: undefined },
  android: { os: "android", store: { build: false, webLink: false } },
  "android-store": { os: "android", store: { build: true, webLink: false } },
  "android-link": { os: "android", store: { build: true, webLink: true } },
  web: { os: "web", store: { build: false, webLink: false } },
};

function subscription(fields: Partial<SubscriptionSummary>): SubscriptionSummary {
  return { status: "active", periodEnd: Date.now() + 30 * DAY, cancelAtPeriodEnd: false, source: "stripe", renewsAs: null, alsoLive: null, ...fields };
}

/** The account's billing for a `billing` word; undefined for a word it doesn't know. Every open state has both ways to buy open but where `web=closed`. */
function stateOf(word: string, web: boolean): BillingState | "offline" | undefined {
  const open = (fields: Partial<OpenBillingState>): OpenBillingState => ({
    open: true,
    plan: "free",
    offers: web ? OFFERS : { plus_month: null, pro_month: null },
    subscription: null,
    code: null,
    sources: { web, apple: true },
    apple: { token: TOKEN },
    ...fields,
  });
  const states: Readonly<Record<string, BillingState | "offline">> = {
    closed: { open: false },
    offline: "offline",
    free: open({}),
    "web-closed": { ...open({}), sources: { web: false, apple: true }, offers: { plus_month: null, pro_month: null } },
    code: open({ code: { code: "JANE", applies: true } }),
    plus: open({ plan: "plus", subscription: subscription({}) }),
    ending: open({ plan: "plus", subscription: subscription({ cancelAtPeriodEnd: true }) }),
    past_due: open({ plan: "plus", subscription: subscription({ status: "past_due" }) }),
    pro: open({ plan: "pro", subscription: subscription({}) }),
    max: open({ plan: "max" }),
    "apple-plus": open({ plan: "plus", subscription: subscription({ source: "apple" }) }),
    "apple-ending": open({ plan: "plus", subscription: subscription({ source: "apple", cancelAtPeriodEnd: true }) }),
    "apple-past_due": open({ plan: "plus", subscription: subscription({ source: "apple", status: "past_due" }) }),
    "apple-pro": open({ plan: "pro", subscription: subscription({ source: "apple" }) }),
    twice: open({ plan: "plus", subscription: subscription({ alsoLive: "apple" }) }),
  };
  return states[word];
}

function productsOf(word: string | undefined): FakePurchases["script"]["products"] {
  const [plus, pro] = IDS;
  const both: StoreProduct[] = plus === undefined || pro === undefined ? [] : [fakeProduct(plus, "plus"), fakeProduct(pro, "pro")];
  switch (word) {
    case "failed":
      return { ok: false, error: "network" };
    case "none":
      return { ok: true, value: [] };
    case "one":
      return { ok: true, value: both.slice(0, 1) };
    default:
      return { ok: true, value: both };
  }
}

/** The next purchase's end (`next`): Ask to Buy, Apple's sheet closed, or one of the App Store's errors; any other word buys. */
function nextOf(word: string | undefined): PurchaseResult[] {
  switch (word) {
    case "pending":
      return [{ kind: "pending" }];
    case "cancelled":
      return [{ kind: "cancelled" }];
    case "not_allowed":
    case "network":
    case "product_unavailable":
    case "unverified":
    case "unknown":
      return [{ kind: "failed", error: word }];
    default:
      return [];
  }
}

/** A flow's line to draw from the start (`said`), from the results the flows end with. */
function saidOf(word: string | undefined): Said | undefined {
  switch (word) {
    case "pending":
    case "cancelled":
    case "later":
      return subscribeSaid({ kind: word });
    case "other":
      return subscribeSaid({ kind: "refused", code: "apple_other_account" });
    case "test":
      return subscribeSaid({ kind: "refused", code: "apple_environment" });
    case "unverified":
    case "not_allowed":
    case "network":
    case "product_unavailable":
    case "unknown":
      return subscribeSaid({ kind: "failed", error: word });
    case "web-held":
      return subscribeSaid({ kind: "not-begun", problem: "already_subscribed" });
    case "deleting":
      return subscribeSaid({ kind: "not-begun", problem: "account_deleting" });
    case "restored":
      return restoreSaid({ kind: "restored", state: undefined });
    case "nothing":
      return restoreSaid({ kind: "nothing" });
    default:
      return undefined;
  }
}

const NEVER = new Promise<never>(() => undefined);

/** The sample build's App Store: the fake, which never answers its products under `products=loading`, and which notes each transaction it hands out. */
function store(fake: FakePurchases, loading: boolean, handed: Map<string, StoreTransaction>): Purchases {
  const note = async (read: Promise<StoreResult<readonly StoreTransaction[]>>): Promise<StoreResult<readonly StoreTransaction[]>> => {
    const answer = await read;
    for (const transaction of answer.ok ? answer.value : []) {
      handed.set(transaction.signed, transaction);
    }
    return answer;
  };
  return {
    available: () => fake.available(),
    products: (ids) => (loading ? NEVER : fake.products(ids)),
    purchase: async (id, accountToken) => {
      const bought = await fake.purchase(id, accountToken);
      if (bought.kind === "bought") {
        handed.set(bought.transaction.signed, bought.transaction);
      }
      return bought;
    },
    restore: (ids) => note(fake.restore(ids)),
    entitlements: (ids) => note(fake.entitlements(ids)),
    listen: (onTransaction) => fake.listen(onTransaction),
    finish: (id) => fake.finish(id),
    manage: () => note(fake.manage()),
    storefront: () => fake.storefront(),
  };
}

/** The pretend backend: it answers the chosen state, and a transaction of this account's moves its plan to what was bought, through Apple. */
function backend(start: BillingState | "offline", handed: Map<string, StoreTransaction>): BillingApi {
  let state = start;
  const read = (): Promise<BillingResult<BillingState>> =>
    Promise.resolve(state === "offline" ? { ok: false, problem: "network" } : { ok: true, value: state });
  const opened = (): OpenBillingState | undefined => (state !== "offline" && state.open ? state : undefined);
  return {
    state: read,
    stateFromApple: read,
    checkout: () => Promise.resolve({ ok: false, problem: "not_open" }),
    portal: () => Promise.resolve({ ok: false, problem: "not_open" }),
    holdCode: (code) => {
      const now = opened();
      if (now !== undefined) {
        state = { ...now, code: { code: code.trim().toUpperCase(), applies: true } };
      }
      return Promise.resolve({ ok: true, value: code.trim().toUpperCase() });
    },
    dropCode: () => {
      const now = opened();
      if (now !== undefined) {
        state = { ...now, code: null };
      }
      return Promise.resolve({ ok: true, value: true });
    },
    appleBegin: (_offer: BillingOffer) => {
      const now = opened();
      const stripe = now?.subscription !== null && now?.subscription !== undefined && now.subscription.source !== "apple";
      return Promise.resolve(stripe ? { ok: false, problem: "already_subscribed" } : { ok: true, value: TOKEN });
    },
    appleTransaction: (signed) => {
      const transaction = handed.get(signed);
      const tier = transaction === undefined ? undefined : tierOf(transaction.productId);
      const now = opened();
      if (transaction === undefined || tier === undefined || now === undefined) {
        return Promise.resolve({ kind: "refused", code: "apple_unverified" });
      }
      if (transaction.accountToken !== undefined && transaction.accountToken !== TOKEN) {
        return Promise.resolve({ kind: "refused", code: "apple_other_account" });
      }
      state = { ...now, plan: tier, subscription: subscription({ source: "apple" }) };
      return Promise.resolve({ kind: "accepted", state });
    },
  };
}

/** The sample states for the address's words; an inbox attached to the pretend backend carries what is bought, as the session owner's does. */
export function pretendPlan(words: PretendWords): PretendPlan {
  const platform = words.as === undefined ? undefined : PLATFORMS[words.as];
  const start = words.billing === undefined ? undefined : stateOf(words.billing, words.web !== "closed");
  const handed = new Map<string, StoreTransaction>();
  const [plus] = IDS;
  const taken = words.appleid === "taken" && plus !== undefined ? [fakeTransaction({ id: "900", productId: plus, accountToken: OTHER })] : [];
  const fake = new FakePurchases({
    products: productsOf(words.products),
    purchases: nextOf(words.next),
    entitlements: { ok: true, value: taken },
    storefront: words.storefront === "none" ? undefined : (words.storefront ?? "USA"),
  });
  const purchases = store(fake, words.products === "loading", handed);
  const api = start === undefined ? undefined : backend(start, handed);
  const inbox = new AppleInbox(purchases);
  if (api !== undefined) {
    inbox.attach(api);
  }
  return {
    os: platform?.os,
    store: platform?.store,
    api,
    deps: api === undefined ? undefined : { api, inbox, purchases, ids: IDS },
    said: saidOf(words.said),
  };
}
