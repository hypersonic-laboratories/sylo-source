// Plan & Sparks' billing as a table: for each platform and build, each plan and where it was bought, and on the iPhone each answer of the App Store,
// what the screen shows. Each case names what it draws; the sweeps at the end hold what no input may give.
import type { OpenBillingState, SubscriptionSummary } from "@sylo/protocol/api/billing";
import { describe, expect, it } from "vitest";
import { appleKeepsCharging, type PlanSurface, planSurface, plansListed, type StoreSide, type SurfaceInput, surfaceOs } from "./plan-surface.ts";
import { fakeProduct } from "./purchases/fake.ts";
import type { Billing } from "./use-billing.ts";

const PLUS = fakeProduct("com.example.sylo.plus.monthly", "plus");
const PRO = fakeProduct("com.example.sylo.pro.monthly", "pro");
const OFFERS = { plus_month: { amount: 1999, currency: "usd" }, pro_month: { amount: 9999, currency: "usd" } };
const TOKEN = "00000000-0000-4000-8000-000000000001";

const sub = (fields: Partial<SubscriptionSummary> = {}): SubscriptionSummary => ({
  status: "active",
  periodEnd: 1,
  cancelAtPeriodEnd: false,
  source: "stripe",
  renewsAs: null,
  alsoLive: null,
  ...fields,
});
const state = (fields: Partial<OpenBillingState> = {}): OpenBillingState => ({
  open: true,
  plan: "free",
  offers: OFFERS,
  subscription: null,
  code: null,
  sources: { web: true, apple: true },
  apple: { token: TOKEN },
  ...fields,
});
const open = (fields: Partial<OpenBillingState> = {}): Billing => ({ kind: "open", state: state(fields) });
const CLOSED: Billing = { kind: "closed" };
const LOADING: StoreSide = { kind: "loading" };
const read = (fields: Partial<Extract<StoreSide, { kind: "read" }>> = {}): StoreSide => ({
  kind: "read",
  storefront: "USA",
  products: { kind: "loaded", products: [PLUS, PRO] },
  held: "nothing",
  ...fields,
});

const APPLE_PLUS = { plan: "plus", subscription: sub({ source: "apple" }) } as const;
const APPLE_PRO = { plan: "pro", subscription: sub({ source: "apple" }) } as const;
const STRIPE_PLUS = { plan: "plus", subscription: sub() } as const;
const STRIPE_PRO = { plan: "pro", subscription: sub() } as const;
const TWICE = { plan: "plus", subscription: sub({ alsoLive: "apple" }) } as const;

const IPHONE = { os: "ios", store: { build: true, webLink: false } } as const;
const ANDROID_STORE = { os: "android", store: { build: true, webLink: false } } as const;
const ANDROID_LINK = { os: "android", store: { build: true, webLink: true } } as const;

function surface(fields: Partial<SurfaceInput>): PlanSurface {
  return planSurface({ os: "web", store: { build: false, webLink: false }, billing: CLOSED, unread: false, tier: undefined, apple: LOADING, ...fields });
}

/** The cards in one line each: tier, price, button, and whether it is the person's ("free:none", "plus:shown:subscribe", "max:shown:-:yours"). */
function cards(drawn: PlanSurface): string[] | undefined {
  return drawn.cards?.list.map((each) =>
    [each.tier, each.price, each.button ?? "-", each.yours ? "yours" : "", each.soon ? "soon" : ""].join(":").replace(/(:-)?:+$/u, ""),
  );
}

const NOTHING: PlanSurface = { yourPlan: undefined, cards: undefined, line: undefined, restore: false, webRows: false, code: false };
const PLAN = { managePortal: false, manageApple: false, boughtOnWeb: false, boughtOnIphone: false, twice: false };

describe("the iPhone, which sells only through Apple, in every build", () => {
  it("shows nothing of billing while it is closed, and says when the backend wasn't reached", () => {
    expect(surface({ ...IPHONE, billing: CLOSED })).toEqual(NOTHING);
    expect(surface({ ...IPHONE, billing: CLOSED, unread: true })).toEqual({ ...NOTHING, line: "offline" });
  });

  it("shows nothing to buy where Apple's path is closed, and a web subscription as bought on the web", () => {
    expect(surface({ ...IPHONE, billing: open({ sources: { web: true, apple: false } }) })).toEqual(NOTHING);
    const web = surface({ ...IPHONE, billing: open({ ...STRIPE_PLUS, sources: { web: true, apple: false } }) });
    expect(web).toEqual({ ...NOTHING, yourPlan: { ...PLAN, boughtOnWeb: true } });
  });

  it("asks the App Store first: Free alone with no price, the loading line, Restore and the legal links", () => {
    const drawn = surface({ ...IPHONE, billing: open(), tier: "free", apple: LOADING });
    expect(cards(drawn)).toEqual(["free:none:-:yours"]);
    expect(drawn).toMatchObject({ line: "loading", restore: true, code: false, webRows: false });
  });

  it("says the App Store didn't answer, with Restore still there", () => {
    const drawn = surface({ ...IPHONE, billing: open(), apple: read({ products: { kind: "failed", error: "network" } }) });
    expect(cards(drawn)).toEqual(["free:none:-:yours"]);
    expect(drawn).toMatchObject({ line: "failed", restore: true });
  });

  it("says the plans aren't sold in this App Store country when none came back", () => {
    const drawn = surface({ ...IPHONE, billing: open(), apple: read({ products: { kind: "none" } }) });
    expect(cards(drawn)).toEqual(["free:none:-:yours"]);
    expect(drawn.line).toBe("not-sold");
  });

  it("sells Plus and Pro to a Free person with nothing held, at the App Store's prices, with Restore and no code row", () => {
    const drawn = surface({ ...IPHONE, billing: open(), apple: read() });
    expect(cards(drawn)).toEqual(["free:none:-:yours", "plus:shown:subscribe", "pro:shown:subscribe"]);
    expect(drawn).toMatchObject({ yourPlan: undefined, line: undefined, restore: true, code: false, webRows: false });
  });

  it("leaves the web's rows to a build with the link, on the US storefront alone", () => {
    const link = { os: "ios", store: { build: true, webLink: true } } as const;
    expect(surface({ ...link, billing: open(), apple: read() }).webRows).toBe(true);
    expect(surface({ ...link, billing: open(), apple: read({ storefront: "FRA" }) }).webRows).toBe(false);
    expect(surface({ ...link, billing: open(), apple: read({ storefront: undefined }) }).webRows).toBe(false);
    expect(surface({ ...link, billing: open({ sources: { web: false, apple: true } }), apple: read() }).webRows).toBe(false);
    for (const held of ["own", "taken", "unknown"] as const) {
      expect(surface({ ...link, billing: open(), apple: read({ held }) }).webRows, held).toBe(false);
    }
  });

  it("offers no Subscribe when this Apple account pays for another Sylo account, or for one whose post got no answer, and says to restore", () => {
    const drawn = surface({ ...IPHONE, billing: open(), apple: read({ held: "taken" }) });
    expect(cards(drawn)).toEqual(["free:none:-:yours", "plus:shown", "pro:shown"]);
    expect(drawn).toMatchObject({ line: "taken", restore: true });
  });

  it("sells nothing while what this Apple account pays for couldn't be read: the App Store's failure, with Try again and Restore", () => {
    const drawn = surface({ ...IPHONE, billing: open(), apple: read({ held: "unknown" }) });
    expect(cards(drawn)).toEqual(["free:none:-:yours"]);
    expect(drawn).toMatchObject({ line: "failed", restore: true, webRows: false });
  });

  it("offers no Subscribe while this account's own Apple subscription is on its way to the backend", () => {
    const drawn = surface({ ...IPHONE, billing: open(), apple: read({ held: "own" }) });
    expect(cards(drawn)).toEqual(["free:none:-:yours", "plus:shown", "pro:shown"]);
    expect(drawn).toMatchObject({ line: undefined, restore: true });
  });

  it("draws one product of two, and the other as not available, with no button", () => {
    const drawn = surface({ ...IPHONE, billing: open(), apple: read({ products: { kind: "loaded", products: [PLUS] } }) });
    expect(cards(drawn)).toEqual(["free:none:-:yours", "plus:shown:subscribe", "pro:unavailable"]);
  });

  it("gives Apple's Plus its Manage plan in Apple's sheet and Switch to Pro, renewing, ending or in Apple's grace period, when this Apple account pays for it", () => {
    for (const subscription of [sub({ source: "apple" }), sub({ source: "apple", cancelAtPeriodEnd: true }), sub({ source: "apple", status: "past_due" })]) {
      const drawn = surface({ ...IPHONE, billing: open({ plan: "plus", subscription }), apple: read({ held: "own" }) });
      expect(drawn.yourPlan).toEqual({ ...PLAN, manageApple: true });
      expect(cards(drawn)).toEqual(["free:none", "plus:shown:-:yours", "pro:shown:switch-apple"]);
      expect(drawn.restore).toBe(true);
    }
  });

  it("gives Apple's Plus only Manage plan where this iPhone's Apple account isn't known to pay for it, so a tap never buys a second subscription", () => {
    for (const held of ["nothing", "taken", "unknown"] as const) {
      const drawn = surface({ ...IPHONE, billing: open(APPLE_PLUS), apple: read({ held }) });
      expect(drawn.yourPlan, held).toEqual({ ...PLAN, manageApple: true });
      expect(cards(drawn), held).toEqual(["free:none", "plus:shown:-:yours", "pro:shown"]);
      expect(drawn.line, held).toBeUndefined();
    }
  });

  it("gives Apple's Pro no button on any card", () => {
    const drawn = surface({ ...IPHONE, billing: open(APPLE_PRO), apple: read() });
    expect(drawn.yourPlan).toEqual({ ...PLAN, manageApple: true });
    expect(cards(drawn)).toEqual(["free:none", "plus:shown", "pro:shown:-:yours"]);
  });

  it("shows a web subscription as bought on the web, the cards without buttons, and no way to the web billing", () => {
    for (const held of [STRIPE_PLUS, STRIPE_PRO]) {
      const drawn = surface({ ...IPHONE, billing: open(held), apple: read() });
      expect(drawn.yourPlan).toEqual({ ...PLAN, boughtOnWeb: true });
      expect(cards(drawn)?.some((line) => /subscribe|switch|get/u.test(line))).toBe(false);
      expect(drawn).toMatchObject({ restore: true, webRows: false });
    }
  });

  it("opens Stripe's portal from the iPhone only in a build with the link, on the US storefront", () => {
    const link = { os: "ios", store: { build: true, webLink: true } } as const;
    expect(surface({ ...link, billing: open(STRIPE_PLUS), apple: read() }).yourPlan).toEqual({ ...PLAN, managePortal: true });
    expect(surface({ ...link, billing: open(STRIPE_PLUS), apple: read({ storefront: "FRA" }) }).yourPlan).toEqual({ ...PLAN, boughtOnWeb: true });
  });

  it("lists Max, not for sale, for the people on it, with no buttons", () => {
    const drawn = surface({ ...IPHONE, billing: open({ plan: "max" }), apple: read() });
    expect(cards(drawn)).toEqual(["free:none", "plus:shown", "pro:shown", "max:shown:-:yours"]);
    expect(surface({ ...IPHONE, billing: open({ plan: "max" }), apple: LOADING }).cards?.list.map((each) => each.tier)).toEqual(["free", "max"]);
  });

  it("says the person pays in two places, with Apple's sheet and the web's fact, and sells nothing", () => {
    const drawn = surface({ ...IPHONE, billing: open(TWICE), apple: read() });
    expect(drawn.yourPlan).toEqual({ ...PLAN, manageApple: true, boughtOnWeb: true, twice: true });
    expect(cards(drawn)).toEqual(["free:none", "plus:shown:-:yours", "pro:shown"]);
  });

  it("manages an Apple subscription in Apple's sheet even where Apple's path has closed", () => {
    expect(surface({ ...IPHONE, billing: open({ ...APPLE_PLUS, sources: { web: false, apple: false } }) })).toEqual({
      ...NOTHING,
      yourPlan: { ...PLAN, manageApple: true },
    });
  });
});

describe("an Android store build", () => {
  it("without the web link shows the person's own plan and no list of plans", () => {
    expect(surface({ ...ANDROID_STORE, billing: open(), tier: "free" })).toEqual(NOTHING);
    expect(surface({ ...ANDROID_STORE, billing: CLOSED, tier: "plus" })).toEqual(NOTHING);
    expect(surface({ ...ANDROID_STORE, billing: open(APPLE_PLUS) })).toEqual({ ...NOTHING, yourPlan: { ...PLAN, boughtOnIphone: true } });
    expect(surface({ ...ANDROID_STORE, billing: open(STRIPE_PLUS) })).toEqual({ ...NOTHING, yourPlan: { ...PLAN, boughtOnWeb: true } });
  });

  it("with the link and web billing open sells through Stripe: Get for Free, the portal and Switch to Pro for Stripe's Plus", () => {
    expect(cards(surface({ ...ANDROID_LINK, billing: open() }))).toEqual(["free:shown:-:yours", "plus:shown:get", "pro:shown:get"]);
    const plus = surface({ ...ANDROID_LINK, billing: open(STRIPE_PLUS) });
    expect(plus.yourPlan).toEqual({ ...PLAN, managePortal: true });
    expect(cards(plus)).toEqual(["free:shown", "plus:shown:-:yours", "pro:shown:switch-portal"]);
    const pro = surface({ ...ANDROID_LINK, billing: open(STRIPE_PRO) });
    expect(cards(pro)).toEqual(["free:shown", "plus:shown", "pro:shown:-:yours"]);
  });

  it("with the link shows Apple's plan as bought on the iPhone, the cards without buttons, and Max for those on it", () => {
    const apple = surface({ ...ANDROID_LINK, billing: open(APPLE_PLUS) });
    expect(apple.yourPlan).toEqual({ ...PLAN, boughtOnIphone: true });
    expect(cards(apple)).toEqual(["free:shown", "plus:shown:-:yours", "pro:shown"]);
    expect(cards(surface({ ...ANDROID_LINK, billing: open({ plan: "max" }) }))).toEqual(["free:shown", "plus:shown", "pro:shown", "max:shown:-:yours"]);
  });

  it("with the link but web billing closed is as without it", () => {
    expect(surface({ ...ANDROID_LINK, billing: CLOSED })).toEqual(NOTHING);
    expect(surface({ ...ANDROID_LINK, billing: open({ sources: { web: false, apple: true } }) })).toEqual(NOTHING);
    expect(surface({ ...ANDROID_LINK, billing: open({ ...APPLE_PLUS, sources: { web: false, apple: true } }) })).toEqual({
      ...NOTHING,
      yourPlan: { ...PLAN, boughtOnIphone: true },
    });
  });

  it("says the person pays in two places", () => {
    expect(surface({ ...ANDROID_STORE, billing: open(TWICE) }).yourPlan).toEqual({ ...PLAN, boughtOnWeb: true, boughtOnIphone: true, twice: true });
  });
});

describe("the web, the desktop app, and Android builds that are not for a store", () => {
  const each = [
    { os: "web", store: { build: false, webLink: false } },
    { os: "android", store: { build: false, webLink: false } },
  ] as const;

  it("shows the sample with Plus saying when it opens while billing is closed or web billing isn't open", () => {
    for (const place of each) {
      expect(cards(surface({ ...place, billing: CLOSED }))).toEqual(["free:shown", "plus:shown:-::soon"]);
      expect(cards(surface({ ...place, billing: CLOSED, tier: "free" }))).toEqual(["free:shown:-:yours", "plus:shown:-::soon"]);
      expect(cards(surface({ ...place, billing: CLOSED, tier: "max" }))).toEqual(["free:shown", "plus:shown:-::soon", "max:shown:-:yours"]);
      expect(cards(surface({ ...place, billing: open({ sources: { web: false, apple: true } }) }))).toEqual(["free:shown:-:yours", "plus:shown:-::soon"]);
    }
  });

  it("shows Apple's plan as bought on the iPhone over the sample, without saying Plus opens later", () => {
    const drawn = surface({ os: "web", billing: open({ ...APPLE_PLUS, sources: { web: false, apple: true } }) });
    expect(drawn.yourPlan).toEqual({ ...PLAN, boughtOnIphone: true });
    expect(cards(drawn)).toEqual(["free:shown", "plus:shown:-:yours"]);
  });

  it("sells through Stripe with the code row to a Free person, as before", () => {
    for (const place of each) {
      const drawn = surface({ ...place, billing: open() });
      expect(cards(drawn)).toEqual(["free:shown:-:yours", "plus:shown:get", "pro:shown:get"]);
      expect(drawn).toMatchObject({ code: true, restore: false, yourPlan: undefined });
    }
  });

  it("manages Stripe's plan in the portal, with Switch to Pro for Plus", () => {
    const plus = surface({ os: "web", billing: open(STRIPE_PLUS) });
    expect(plus.yourPlan).toEqual({ ...PLAN, managePortal: true });
    expect(cards(plus)).toEqual(["free:shown", "plus:shown:-:yours", "pro:shown:switch-portal"]);
    expect(plus.code).toBe(false);
  });

  it("shows Apple's plan as bought on the iPhone, the cards without buttons and no code row", () => {
    const drawn = surface({ os: "web", billing: open(APPLE_PLUS) });
    expect(drawn.yourPlan).toEqual({ ...PLAN, boughtOnIphone: true });
    expect(cards(drawn)).toEqual(["free:shown", "plus:shown:-:yours", "pro:shown"]);
    expect(drawn.code).toBe(false);
  });

  it("lists Max for the people on it with no buttons, and a price Stripe couldn't give as not available", () => {
    expect(cards(surface({ os: "web", billing: open({ plan: "max" }) }))).toEqual(["free:shown", "plus:shown", "pro:shown", "max:shown:-:yours"]);
    const missing = surface({ os: "web", billing: open({ offers: { plus_month: null, pro_month: OFFERS.pro_month } }) });
    expect(cards(missing)).toEqual(["free:shown:-:yours", "plus:unavailable", "pro:shown:get"]);
  });

  it("says the person pays in two places, with the portal and the way to Apple's page", () => {
    expect(surface({ os: "web", billing: open(TWICE) }).yourPlan).toEqual({ ...PLAN, managePortal: true, boughtOnIphone: true, twice: true });
  });
});

describe("what no input gives", () => {
  const Plans = ["free", "plus", "pro", "max"] as const;
  const Held = [null, sub(), sub({ source: "apple" }), sub({ alsoLive: "apple" }), sub({ source: "apple", alsoLive: "stripe", status: "past_due" })];
  const Sources = [
    { web: true, apple: true },
    { web: true, apple: false },
    { web: false, apple: true },
    { web: false, apple: false },
  ];
  const Sides: StoreSide[] = [
    LOADING,
    read(),
    read({ held: "own" }),
    read({ held: "taken" }),
    read({ held: "unknown" }),
    read({ storefront: "FRA" }),
    read({ products: { kind: "none" } }),
    read({ products: { kind: "failed", error: "unknown" } }),
  ];
  const billings: Billing[] = [
    CLOSED,
    ...Plans.flatMap((plan) =>
      Held.flatMap((subscription) => Sources.map((sources) => open({ plan, subscription, sources, code: { code: "JANE", applies: true } }))),
    ),
  ];
  const all = (place: Pick<SurfaceInput, "os" | "store">): PlanSurface[] =>
    billings.flatMap((billing) => Sides.flatMap((apple) => [true, false].map((unread) => surface({ ...place, billing, apple, unread }))));

  it("on the iPhone: no code row, no Stripe button, no cards but the App Store's, and no way to the web billing without the link", () => {
    const drawn = all(IPHONE);
    expect(drawn.length).toBeGreaterThan(900);
    expect(drawn.filter((each) => each.code)).toEqual([]);
    expect(drawn.filter((each) => each.cards !== undefined && each.cards.from !== "apple")).toEqual([]);
    expect(drawn.filter((each) => each.cards?.list.some((one) => one.button === "get" || one.button === "switch-portal" || one.soon))).toEqual([]);
    expect(drawn.filter((each) => each.webRows || each.yourPlan?.managePortal === true)).toEqual([]);
    // the only price on an iPhone's Free card is none, so every price drawn is the App Store's
    expect(drawn.filter((each) => each.cards?.list.some((one) => one.tier === "free" && one.price !== "none"))).toEqual([]);
  });

  it("on the iPhone: Subscribe only where the Apple account pays for nothing of ours, and Switch to Pro only where it pays for this account's", () => {
    const drawn = billings.flatMap((billing) =>
      Sides.flatMap((apple) => [true, false].map((unread) => ({ apple, drawn: surface({ ...IPHONE, billing, apple, unread }) }))),
    );
    const held = (apple: StoreSide) => (apple.kind === "read" ? apple.held : "loading");
    const button = (kind: string) => (each: (typeof drawn)[number]) => each.drawn.cards?.list.some((one) => one.button === kind) === true;
    expect([...new Set(drawn.filter(button("subscribe")).map((each) => held(each.apple)))]).toEqual(["nothing"]);
    expect([...new Set(drawn.filter(button("switch-apple")).map((each) => held(each.apple)))]).toEqual(["own"]);
  });

  it("in an Android store build: no code row, nothing of Apple's, and no list of plans without the link", () => {
    const store = all(ANDROID_STORE);
    expect(store.filter((each) => each.cards !== undefined || each.code || each.restore || each.webRows)).toEqual([]);
    const link = all(ANDROID_LINK);
    expect(link.filter((each) => each.code || each.restore || each.webRows)).toEqual([]);
    expect(link.filter((each) => each.cards?.list.some((one) => one.button === "subscribe" || one.button === "switch-apple"))).toEqual([]);
  });

  it("on the web, the desktop app and other Android builds: nothing of Apple's to buy or restore", () => {
    const drawn = [...all({ os: "web", store: { build: false, webLink: false } }), ...all({ os: "android", store: { build: false, webLink: false } })];
    expect(drawn.filter((each) => each.restore || each.webRows || each.line !== undefined)).toEqual([]);
    expect(drawn.filter((each) => each.yourPlan?.manageApple === true)).toEqual([]);
    expect(drawn.filter((each) => each.cards?.list.some((one) => one.button === "subscribe" || one.button === "switch-apple"))).toEqual([]);
  });

  it("anywhere: a button only on a priced card, and Pro bought or moved up to only by a person with no other plan in the way", () => {
    const places = [IPHONE, ANDROID_STORE, ANDROID_LINK, { os: "web", store: { build: false, webLink: false } }] as const;
    const drawn = places.flatMap((place) => all(place));
    expect(drawn.filter((each) => each.cards?.list.some((one) => one.button !== undefined && one.price !== "shown"))).toEqual([]);
    expect(
      drawn.filter((each) => each.cards?.list.some((one) => one.button !== undefined && (one.yours || one.tier === "free" || one.tier === "max"))),
    ).toEqual([]);
    expect(drawn.filter((each) => each.yourPlan?.twice === true && each.cards?.list.some((one) => one.button !== undefined))).toEqual([]);
  });
});

describe("a build with the web link, on both phones", () => {
  const IphoneLink = { os: "ios", store: { build: true, webLink: true } } as const;
  const Holders = [
    ["free", { plan: "free", subscription: null }],
    ["web plus", STRIPE_PLUS],
    ["web pro", STRIPE_PRO],
    ["apple plus", APPLE_PLUS],
    ["apple pro", APPLE_PRO],
    ["twice", TWICE],
    ["max", { plan: "max", subscription: null }],
  ] as const;
  const Storefronts = [
    ["us", "USA"],
    ["another", "FRA"],
    ["none", undefined],
  ] as const;

  /** Every person, storefront, and web billing open or closed, on the iPhone with the link: "free us open" and what it draws. */
  const everyone = Holders.flatMap(([who, held]) =>
    Storefronts.flatMap(([where, storefront]) =>
      [true, false].map((web) => ({
        name: `${who} ${where} ${web ? "open" : "closed"}`,
        apple: who.startsWith("apple") || who === "twice",
        drawn: surface({ ...IphoneLink, billing: open({ ...held, sources: { web, apple: true } }), apple: read({ storefront }) }),
      })),
    ),
  );

  it("draws the iPhone's rows only for a Free person with nothing held, on the US storefront, with web billing open and a price to name", () => {
    expect(everyone.filter((each) => each.drawn.webRows).map((each) => each.name)).toEqual(["free us open"]);
    // nor while this Apple account pays for a Sylo plan, its own on its way to the backend among them, or what it pays for couldn't be read
    for (const held of ["own", "taken", "unknown"] as const) {
      expect(surface({ ...IphoneLink, billing: open(), apple: read({ held }) }).webRows, held).toBe(false);
    }
    expect(surface({ ...IphoneLink, billing: open(), apple: LOADING }).webRows).toBe(false);
    expect(surface({ ...IphoneLink, billing: open({ offers: { plus_month: null, pro_month: null } }), apple: read() }).webRows).toBe(false);
    expect(surface({ ...IphoneLink, billing: open({ offers: { plus_month: null, pro_month: OFFERS.pro_month } }), apple: read() }).webRows).toBe(true);
  });

  it("keeps the App Store's Subscribe beside the iPhone's rows, and the rows add nothing else", () => {
    const drawn = surface({ ...IphoneLink, billing: open(), apple: read() });
    expect(cards(drawn)).toEqual(["free:none:-:yours", "plus:shown:subscribe", "pro:shown:subscribe"]);
    expect(drawn).toMatchObject({ webRows: true, restore: true, code: false, yourPlan: undefined });
  });

  it("opens Stripe's portal for a web plan on the iPhone only on the US storefront with web billing open, and Apple's sheet for Apple's", () => {
    expect(everyone.filter((each) => each.drawn.yourPlan?.managePortal === true).map((each) => each.name)).toEqual([
      "web plus us open",
      "web pro us open",
      "twice us open",
    ]);
    expect(everyone.filter((each) => (each.drawn.yourPlan?.manageApple === true) !== each.apple).map((each) => each.name)).toEqual([]);
  });

  it("sells through Stripe on Android whatever the storefront: Get for Free, the portal and Switch to Pro for the web's Plus, nothing for Apple's or Max", () => {
    const drawn = Holders.map(([who, held]) => ({ who, drawn: surface({ ...ANDROID_LINK, billing: open(held), apple: read({ storefront: "FRA" }) }) }));
    expect(drawn.filter((each) => each.drawn.webRows || each.drawn.code || each.drawn.restore).map((each) => each.who)).toEqual([]);
    expect(drawn.map((each) => [each.who, each.drawn.yourPlan?.managePortal === true, ...(cards(each.drawn) ?? [])])).toEqual([
      ["free", false, "free:shown:-:yours", "plus:shown:get", "pro:shown:get"],
      ["web plus", true, "free:shown", "plus:shown:-:yours", "pro:shown:switch-portal"],
      ["web pro", true, "free:shown", "plus:shown", "pro:shown:-:yours"],
      ["apple plus", false, "free:shown", "plus:shown:-:yours", "pro:shown"],
      ["apple pro", false, "free:shown", "plus:shown", "pro:shown:-:yours"],
      ["twice", true, "free:shown", "plus:shown:-:yours", "pro:shown"],
      ["max", false, "free:shown", "plus:shown", "pro:shown", "max:shown:-:yours"],
    ]);
  });

  it("is as without the link on either phone while web billing is closed", () => {
    for (const [who, held] of Holders) {
      const closed = open({ ...held, sources: { web: false, apple: true } });
      expect(surface({ ...ANDROID_LINK, billing: closed }), who).toEqual(surface({ ...ANDROID_STORE, billing: closed }));
      expect(surface({ ...IphoneLink, billing: closed, apple: read() }), who).toEqual(surface({ ...IPHONE, billing: closed, apple: read() }));
    }
  });
});

describe("the plan card's way in, and the delete card's line", () => {
  it("opens the plans everywhere but an Android store build without the web link", () => {
    expect(plansListed("android", { build: true, webLink: false })).toBe(false);
    expect(plansListed("android", { build: true, webLink: true })).toBe(true);
    expect(plansListed("android", { build: false, webLink: false })).toBe(true);
    expect(plansListed("ios", { build: true, webLink: false })).toBe(true);
    expect(plansListed("web", { build: false, webLink: false })).toBe(true);
  });

  it("reads the platform: the desktop app's window is the web", () => {
    expect([surfaceOs("ios"), surfaceOs("android"), surfaceOs("web"), surfaceOs("macos"), surfaceOs("windows")]).toEqual([
      "ios",
      "android",
      "web",
      "web",
      "web",
    ]);
  });

  it("warns of Apple's charges for an Apple plan that renews, or one live beside a web plan, and for nothing else", () => {
    expect(appleKeepsCharging(open(APPLE_PLUS))).toBe(true);
    expect(appleKeepsCharging(open({ plan: "plus", subscription: sub({ source: "apple", status: "past_due" }) }))).toBe(true);
    expect(appleKeepsCharging(open(TWICE))).toBe(true);
    expect(appleKeepsCharging(open({ plan: "plus", subscription: sub({ source: "apple", cancelAtPeriodEnd: true }) }))).toBe(false);
    expect(appleKeepsCharging(open(STRIPE_PLUS))).toBe(false);
    expect(appleKeepsCharging(open())).toBe(false);
    expect(appleKeepsCharging(CLOSED)).toBe(false);
  });
});
