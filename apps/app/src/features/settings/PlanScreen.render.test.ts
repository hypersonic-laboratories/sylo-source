/**
 * Plan & Sparks' billing, drawn by react-native-web with the app's own rows, groups, cards and buttons, for each state that draws differently: each one's
 * surface is core/billing/plan-surface.ts's answer to a billing state and, on the iPhone, to what the scripted App Store (core/billing/purchases/fake.ts)
 * said through the screen's own read of it. The iPhone is drawn here by naming its platform to the surface, as the sample build's `?as=ios` does.
 * Each flow's every end is drawn in its words. In a real browser (headless Chrome, Inter from the app's own files), at a phone's 390 pt and a desktop
 * window's 1280 pt (the settings column, 560), light and dark, at 1x and 2x text, and at a narrow 320 pt: nothing runs past its column and no word is cut.
 * Set SHEET=<folder> to leave a contact sheet per width, look and text size there. Needs a Chrome (ui/headlessChrome.ts); a machine with none says so.
 */
import type { OpenBillingState, SubscriptionSummary } from "@sylo/protocol/api/billing";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRegistry, View as WebView } from "react-native-web";
import { describe, expect, it, vi } from "vitest";

import { chrome, measure, node, REQUIRE, shoot } from "../../ui/headlessChrome.ts";

const scaling = vi.hoisted(() => ({ scale: 1, dark: false, width: 390 }));

vi.mock("@/i18n/updates", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("@/i18n/Provider", () => ({ useLanguageUpdates: () => undefined }));
vi.mock("expo-router", () => ({ router: { push: () => undefined }, useLocalSearchParams: () => ({}), useNavigation: () => ({ setParams: () => undefined }) }));
vi.mock("@/session/session", () => ({ useSession: () => undefined }));
vi.mock("@/state/onboarding", () => ({ useAgentName: () => "your Sylo" }));
vi.mock("@/features/library/sync", () => ({ useStorageKnown: () => false, useStorageRead: () => undefined }));
vi.mock("./SparksUsageScreen", () => ({ SparksUsageSection: () => null }));
vi.mock("./sparks-live", () => ({ refreshSparks: async () => undefined, useLiveSparks: () => undefined }));
vi.mock("@/fx", () => ({ RollingNumber: () => null }));
vi.mock("@/core/billing/open-stripe", () => ({ openStripe: async () => undefined, returnTarget: () => "web" }));
vi.mock("@/core/links/open-url", () => ({ openPage: async () => true, openSystem: async () => true }));
// a build with the web link (staging's): the screen takes the folder's entry through its gate, which Node reaches as a module, not a require
vi.mock("@/release", async (importOriginal) => {
  const real = await importOriginal<typeof import("@/release")>();
  return { ...real, RELEASE: { ...real.RELEASE, store: { build: true, webLink: true } } };
});
vi.mock("@/core/billing/web-link/gate", async () => {
  const entry = await import("../../core/billing/web-link/entry.ts");
  return { webLinkBuilt: true, webLinkFeature: () => entry };
});
vi.mock("react-native-safe-area-context", () => ({ useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }) }));
vi.mock("react-native", async () => {
  const web = await import("react-native-web");
  const { createElement: h } = await import("react");
  const scaled = (Base: React.ElementType) =>
    function Scaled({ style, maxFontSizeMultiplier, ...rest }: { style?: unknown; maxFontSizeMultiplier?: number }) {
      const sheet = (web as unknown as { StyleSheet: { flatten(style: unknown): object | undefined } }).StyleSheet;
      const flat = (sheet.flatten(style) ?? {}) as { fontSize?: number; lineHeight?: number };
      const k = maxFontSizeMultiplier ? Math.min(scaling.scale, maxFontSizeMultiplier) : scaling.scale;
      const next = { ...flat, fontSize: (flat.fontSize ?? 14) * k, ...(flat.lineHeight ? { lineHeight: flat.lineHeight * k } : {}) };
      return h(Base, { ...rest, style: next });
    };
  return { ...web, Text: scaled(web.Text), useWindowDimensions: () => ({ width: scaling.width, height: 844, scale: 1, fontScale: scaling.scale }) };
});
vi.mock("react-native-reanimated", async () => {
  const web = await import("react-native-web");
  const rn = await import("react-native");
  const curve = () => () => 0;
  return {
    default: { View: web.View, Text: rn.Text },
    useSharedValue: (value: number) => ({ get: () => value, set: () => {}, value }),
    useAnimatedStyle: () => ({}),
    withSpring: (value: number) => value,
    withTiming: (value: number) => value,
    withDelay: (_ms: number, value: number) => value,
    cubicBezier: curve,
    Easing: { bezier: curve, linear: () => 0 },
    ReduceMotion: { Never: "never", System: "system", Always: "always" },
    FadeIn: { duration: () => ({}) },
    FadeOut: { duration: () => ({}) },
  };
});
vi.mock("react-native-svg", () => ({}));
// the gradient painted as a browser paints one, so a button on it shows its words as on a device
vi.mock("expo-linear-gradient", async () => {
  const web = await import("react-native-web");
  const { createElement: h } = await import("react");
  return {
    LinearGradient: ({ colors, style, children }: { colors: readonly string[]; style?: unknown; children?: React.ReactNode }) =>
      h(web.View, { style: [style, { backgroundColor: colors[0], backgroundImage: `linear-gradient(90deg, ${colors.join(", ")})` }] }, children),
  };
});
vi.mock("expo-symbols", async () => {
  const web = await import("react-native-web");
  const { createElement: h } = await import("react");
  return { SymbolView: () => h(web.View, { style: { width: 22, height: 22, borderRadius: 11, backgroundColor: "#8a8a99" } }) };
});
vi.mock("../../../modules/sylo-clamp", () => ({ SyloClampText: null }));
vi.mock("../../design/haptics", () => ({ haptic: () => {} }));
vi.mock("../../design/useReducedMotion", () => ({ useReducedMotion: () => true, useReduceTransparency: () => false }));
vi.mock("../../design/theme", async () => {
  const { colors, elevation } = await import("../../design/tokens");
  return {
    useTheme: () => {
      const scheme = scaling.dark ? "dark" : "light";
      return {
        scheme,
        isDark: scaling.dark,
        colors: colors[scheme],
        elevation: Object.fromEntries(Object.entries(elevation).map(([k, v]) => [k, v[scheme]])),
        light: { glow: { cta: "", picked: "" }, signature: { colors: ["#000", "#fff"], locations: [0, 1] } },
        i: scaling.dark ? 1 : 0,
      };
    },
  };
});
// the barrel pulls in the picture registry, which only Metro resolves: the parts these rows use come from their own files
vi.mock("@/ui", async () => ({
  Text: (await import("../../ui/Text")).Text,
  Field: (await import("../../ui/Field")).Field,
  Button: (await import("../../ui/Button")).Button,
  PressableScale: (await import("../../ui/PressableScale")).PressableScale,
  Switch: () => null,
  FINE_POINTER: false,
  lastWordsTogether: (words: string) => words,
}));
vi.mock("@/core/device/secure-screen", () => ({ useSecureScreen: () => undefined }));
vi.mock("react-native-keyboard-controller", async () => ({ KeyboardAwareScrollView: (await import("react-native-web")).ScrollView }));
vi.mock("@/dev/useDevScroll", () => ({ useDevScroll: () => undefined }));
vi.mock("@/nav/frame", () => ({ usePageColumn: () => ({}) }));
vi.mock("@/nav/PageTop", () => ({ pageTopInset: () => 0, popOr: () => undefined }));
vi.mock("@/nav/settings-links", () => ({ firstPageNeedsClose: () => false }));
vi.mock("@/nav/TabTitle", () => ({ ScrollEdge: () => null }));
vi.mock("@/nav/useScrollEdge", () => ({ useScrollEdge: () => ({}), withEdgeSizes: (x: unknown) => x }));
vi.mock("@/ui/list-place/PlaceList", () => ({ PlaceList: () => null }));
vi.mock("./SettingsHeader", () => ({ headerButton: {}, SettingsHeader: () => null }));
vi.mock("./shell/context", () => ({ closeSettings: () => undefined, useSettingsShell: () => ({ wide: false }) }));
vi.mock("./shell/tabs", () => ({ TAB_ROUTES: [] }));

import { filePathOf } from "../../../test-support/file-path";
import { type AppleDeps, manage, readStore, restore, subscribe } from "../../core/billing/apple/apple-billing.ts";
import { AppleInbox } from "../../core/billing/apple/inbox.ts";
import type { BillingApi } from "../../core/billing/billing-api.ts";
import { manageSaid, restoreSaid, type Said, subscribeSaid } from "../../core/billing/plan-lines.ts";
import { planSurface, type StoreFlags, type StoreSide, type SurfaceOs } from "../../core/billing/plan-surface.ts";
import { FakePurchases, fakeProduct, fakeTransaction } from "../../core/billing/purchases/fake.ts";
import type { PurchaseResult, StoreProduct } from "../../core/billing/purchases/types.ts";
import type { Billing } from "../../core/billing/use-billing.ts";
import { PlanBilling, type PlanBillingProps } from "./PlanScreen.tsx";

const TOKEN = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
const IDS = ["com.example.sylo.plus.monthly", "com.example.sylo.pro.monthly"] as const;
const PRODUCTS: StoreProduct[] = [fakeProduct(IDS[0], "plus"), fakeProduct(IDS[1], "pro")];
const OFFERS = { plus_month: { amount: 1999, currency: "usd" }, pro_month: { amount: 9999, currency: "usd" } };
const DEC_10 = Date.UTC(2026, 11, 10, 12);

const sub = (fields: Partial<SubscriptionSummary> = {}): SubscriptionSummary => ({
  status: "active",
  periodEnd: DEC_10,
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

/** A backend that answers this state and accepts a transaction of this account's, as the pretend one does. */
function backend(now: OpenBillingState): Pick<BillingApi, "state" | "stateFromApple" | "appleBegin" | "appleTransaction"> {
  return {
    state: async () => ({ ok: true, value: now }),
    stateFromApple: async () => ({ ok: true, value: now }),
    appleBegin: async () => ({ ok: true, value: TOKEN }),
    appleTransaction: async () => ({ kind: "accepted", state: { ...now, plan: "plus", subscription: sub({ source: "apple" }) } }),
  };
}

function deps(now: OpenBillingState, store: FakePurchases): AppleDeps {
  const api = backend(now);
  const inbox = new AppleInbox(store);
  inbox.attach({ state: api.state, appleTransaction: api.appleTransaction });
  return { api, inbox, purchases: store, ids: IDS };
}

type Case = {
  name: string;
  os: SurfaceOs;
  store?: StoreFlags;
  billing: Billing;
  /** What the App Store says on the iPhone: its products, its storefront, what this Apple account holds; "loading": not yet. */
  app?: Partial<FakePurchases["script"]> | "loading";
  tier?: "free" | "plus" | "pro" | "max";
  unread?: boolean;
  said?: Said;
};

const IPHONE = { os: "ios" } as const;
const IPHONE_LINK = { os: "ios", store: { build: true, webLink: true } } as const;
const CASES: Case[] = [
  { name: "ios-loading", ...IPHONE, billing: { kind: "open", state: state() }, app: "loading" },
  { name: "ios-failed", ...IPHONE, billing: { kind: "open", state: state() }, app: { products: { ok: false, error: "network" } } },
  { name: "ios-not-sold", ...IPHONE, billing: { kind: "open", state: state() }, app: { products: { ok: true, value: [] } } },
  { name: "ios-free", ...IPHONE, billing: { kind: "open", state: state() }, app: {} },
  { name: "ios-one", ...IPHONE, billing: { kind: "open", state: state() }, app: { products: { ok: true, value: PRODUCTS.slice(0, 1) } } },
  {
    name: "ios-taken",
    ...IPHONE,
    billing: { kind: "open", state: state() },
    app: { entitlements: { ok: true, value: [fakeTransaction({ id: "9", productId: IDS[0], accountToken: OTHER })] } },
  },
  {
    name: "ios-store-unread",
    ...IPHONE,
    billing: { kind: "open", state: state() },
    app: { entitlements: { ok: false, error: "unverified" } },
  },
  {
    name: "ios-apple-plus",
    ...IPHONE,
    billing: { kind: "open", state: state({ plan: "plus", subscription: sub({ source: "apple" }) }) },
    app: { entitlements: { ok: true, value: [fakeTransaction({ id: "8", productId: IDS[0], accountToken: TOKEN })] } },
  },
  {
    name: "ios-apple-plus-elsewhere",
    ...IPHONE,
    billing: { kind: "open", state: state({ plan: "plus", subscription: sub({ source: "apple" }) }) },
    app: {},
  },
  {
    name: "ios-apple-past-due",
    ...IPHONE,
    billing: { kind: "open", state: state({ plan: "plus", subscription: sub({ source: "apple", status: "past_due" }) }) },
    app: {},
  },
  { name: "ios-apple-pro", ...IPHONE, billing: { kind: "open", state: state({ plan: "pro", subscription: sub({ source: "apple" }) }) }, app: {} },
  { name: "ios-web-plus", ...IPHONE, billing: { kind: "open", state: state({ plan: "plus", subscription: sub() }) }, app: {} },
  { name: "ios-twice", ...IPHONE, billing: { kind: "open", state: state({ plan: "plus", subscription: sub({ alsoLive: "apple" }) }) }, app: {} },
  { name: "ios-max", ...IPHONE, billing: { kind: "open", state: state({ plan: "max" }) }, app: {}, tier: "max" },
  { name: "ios-offline", ...IPHONE, billing: { kind: "closed" }, unread: true },
  { name: "ios-link-free", ...IPHONE_LINK, billing: { kind: "open", state: state() }, app: {} },
  { name: "ios-link-elsewhere", ...IPHONE_LINK, billing: { kind: "open", state: state() }, app: { storefront: "FRA" } },
  { name: "ios-link-web-plus", ...IPHONE_LINK, billing: { kind: "open", state: state({ plan: "plus", subscription: sub() }) }, app: {} },
  { name: "android-store-free", os: "android", store: { build: true, webLink: false }, billing: { kind: "open", state: state() } },
  {
    name: "android-store-apple",
    os: "android",
    store: { build: true, webLink: false },
    billing: { kind: "open", state: state({ plan: "plus", subscription: sub({ source: "apple" }) }) },
  },
  { name: "android-link-free", os: "android", store: { build: true, webLink: true }, billing: { kind: "open", state: state() } },
  {
    name: "android-link-plus",
    os: "android",
    store: { build: true, webLink: true },
    billing: { kind: "open", state: state({ plan: "plus", subscription: sub() }) },
  },
  { name: "web-closed", os: "web", billing: { kind: "closed" } },
  { name: "web-free", os: "web", billing: { kind: "open", state: state() } },
  { name: "web-apple-plus", os: "web", billing: { kind: "open", state: state({ plan: "plus", subscription: sub({ source: "apple" }) }) } },
  {
    name: "web-apple-closed",
    os: "web",
    billing: { kind: "open", state: state({ plan: "plus", subscription: sub({ source: "apple" }), sources: { web: false, apple: true } }) },
  },
  { name: "web-twice", os: "web", billing: { kind: "open", state: state({ plan: "plus", subscription: sub({ alsoLive: "apple" }) }) } },
];

const NOOP: PlanBillingProps["on"] = {
  goTo: () => undefined,
  buy: () => undefined,
  restore: () => undefined,
  manage: () => undefined,
  retry: () => undefined,
  holdCode: () => undefined,
  dropCode: () => undefined,
  type: () => undefined,
  toggleCode: () => undefined,
};

/** The props the screen hands its billing part for a case: the surface, and the products the App Store's read gave. */
async function propsOf(c: Case): Promise<PlanBillingProps> {
  const open = c.billing.kind === "open" ? c.billing.state : undefined;
  let side: StoreSide = { kind: "loading" };
  if (c.os === "ios" && open !== undefined && c.app !== undefined && c.app !== "loading") {
    const fake = new FakePurchases({ products: { ok: true, value: PRODUCTS }, ...c.app });
    side = { kind: "read", ...(await readStore(deps(open, fake), open)) };
  }
  const surface = planSurface({
    os: c.os,
    store: c.store ?? { build: c.os !== "web", webLink: false },
    billing: c.billing,
    unread: c.unread ?? false,
    tier: c.tier,
    apple: side,
  });
  const products = side.kind === "read" && side.products.kind === "loaded" ? side.products.products : [];
  const plan =
    c.tier === undefined ? undefined : { tier: c.tier, name: "Max", sparks: { used: 0, limit: 10e9, refillsAt: 0 }, storage: { used: 0, limit: null } };
  return {
    surface,
    open,
    plan,
    products,
    busy: undefined,
    problem: undefined,
    returned: undefined,
    said: c.said,
    typing: false,
    typed: "",
    codeProblem: undefined,
    on: NOOP,
  };
}

const drawn = async (c: Case): Promise<string> => renderToStaticMarkup(createElement(PlanBilling, await propsOf(c)));
const named = (name: string): Case => CASES.find((c) => c.name === name) as Case;
/** The words a person reads, tags and entities aside. */
const words = (html: string): string =>
  html
    .replace(/<[^>]+>/gu, " ")
    .replace(/&#x27;|&#39;/gu, "'")
    .replace(/&amp;/gu, "&")
    .replace(/\s+/gu, " ");

describe("Plan & Sparks' billing on the iPhone", () => {
  it("sells through Apple: the App Store's name and price, how long it renews, Subscribe, Restore purchases and the legal links", async () => {
    const page = words(await drawn(named("ios-free")));
    for (const shown of ["Plus", "Pro", "$22.99 a month", "$114.99 a month", "Renews every month until you cancel.", "Subscribe", "Restore purchases"]) {
      expect(page).toContain(shown);
    }
    expect(page).toContain("Terms of Use");
    expect(page).toContain("Privacy Policy");
    expect(page.match(/Subscribe/gu)).toHaveLength(2);
    for (const never of ["Have a code?", "Nothing is charged", "Get Plus", "Plus opens when Sylo launches", "$0", "$19.99", "Stripe"]) {
      expect(page).not.toContain(never);
    }
  });

  it("says it is asking the App Store, then that it didn't answer with Try again, or that the plans aren't sold here", async () => {
    const loading = words(await drawn(named("ios-loading")));
    expect(loading).toContain("Getting the plans from the App Store…");
    expect(loading).not.toMatch(/\$/u);
    expect(loading).toContain("Restore purchases");
    const failed = await drawn(named("ios-failed"));
    expect(words(failed)).toContain("The App Store didn’t answer.");
    expect(words(failed)).toContain("Try again");
    expect(failed).toContain('role="alert"');
    expect(words(await drawn(named("ios-not-sold")))).toContain("These plans aren’t sold in your App Store country yet.");
  });

  it("draws one product of two, and the other not available with no button", async () => {
    const page = words(await drawn(named("ios-one")));
    expect(page).toContain("$22.99 a month");
    expect(page).toContain("Not available right now");
    expect(page.match(/Subscribe/gu)).toHaveLength(1);
  });

  it("offers no Subscribe when the Apple account pays for another Sylo account, and points to Restore purchases", async () => {
    const page = words(await drawn(named("ios-taken")));
    expect(page).toContain("This Apple account already pays for a Sylo plan. If it’s yours, tap Restore purchases.");
    expect(page).not.toContain("Subscribe");
    expect(page).toContain("Restore purchases");
  });

  it("sells nothing while the App Store couldn't say what this Apple account pays for, with Try again and Restore purchases", async () => {
    const page = await drawn(named("ios-store-unread"));
    expect(words(page)).toContain("The App Store didn’t answer.");
    expect(words(page)).toContain("Try again");
    expect(words(page)).toContain("Restore purchases");
    expect(words(page)).not.toContain("Subscribe");
    expect(words(page)).not.toMatch(/\$/u);
    expect(page).toContain('role="alert"');
  });

  it("manages Apple's Plus in Apple's sheet, with Switch to Pro where this iPhone's Apple account pays for it, and says where a failed payment is put right", async () => {
    const plus = words(await drawn(named("ios-apple-plus")));
    expect(plus).toMatch(/Plus, renews Dec 1[01]/u);
    expect(plus).toContain("Manage plan");
    expect(plus).toContain("Switch to Pro");
    expect(plus).not.toContain("Subscribe");
    const elsewhere = words(await drawn(named("ios-apple-plus-elsewhere")));
    expect(elsewhere).toContain("Manage plan");
    expect(elsewhere).not.toContain("Switch to Pro");
    expect(words(await drawn(named("ios-apple-past-due")))).toContain("Apple couldn’t take your last payment. Update it in Manage plan.");
    const pro = words(await drawn(named("ios-apple-pro")));
    expect(pro).not.toContain("Switch to Pro");
    expect(pro).not.toContain("Subscribe");
  });

  it("shows a web plan as bought on the web, with no way to Stripe and nothing to buy", async () => {
    const page = words(await drawn(named("ios-web-plus")));
    expect(page).toContain("Bought on the web");
    expect(page).not.toContain("Manage plan");
    expect(page).not.toContain("Subscribe");
    expect(page).not.toContain("Switch to Pro");
  });

  it("says the person pays in two places", async () => {
    const page = words(await drawn(named("ios-twice")));
    expect(page).toContain("You’re paying twice, once on the web and once through Apple. Cancel one of them so you pay only once.");
    expect(page).toContain("Manage plan");
  });

  it("lists Max, not for sale, for the people on it, and says when the backend wasn't reached", async () => {
    expect(words(await drawn(named("ios-max")))).toContain("Not for sale");
    expect(words(await drawn(named("ios-offline")))).toContain("Couldn’t reach Sylo. Your plans show once you’re back online.");
  });
});

describe("the iPhone's way to the web billing, in a build with the link", () => {
  it("lists a row per plan with the web's own price, in its own group under Restore purchases and the legal links, and keeps Subscribe", async () => {
    const page = words(await drawn(named("ios-link-free")));
    for (const shown of ["On the web", "Plus on the web", "$19.99 a month at sylo.im", "Pro on the web", "$99.99 a month at sylo.im"]) {
      expect(page).toContain(shown);
    }
    expect(page.match(/Subscribe/gu)).toHaveLength(2);
    expect(page.indexOf("$22.99 a month")).toBeLessThan(page.indexOf("Restore purchases"));
    expect(page.indexOf("Privacy Policy")).toBeLessThan(page.indexOf("On the web"));
    for (const never of ["Have a code?", "Get Plus", "Get Pro", "Stripe", "Nothing is charged"]) {
      expect(page).not.toContain(never);
    }
  });

  it("draws the rows as links out, never as a button like Subscribe", async () => {
    const html = await drawn(named("ios-link-free"));
    const rows = html.slice(html.indexOf("On the web"));
    const count = (markup: string, role: string) => (markup.match(new RegExp(`role="${role}"`, "gu")) ?? []).length;
    expect(count(rows, "link")).toBe(2);
    expect(count(rows, "button")).toBe(0);
    expect(rows).not.toContain("linear-gradient");
    expect(html.slice(0, html.indexOf("On the web"))).toContain("linear-gradient");
  });

  it("shows no row off the US storefront, and nothing of the web's beyond a web plan's own Manage plan", async () => {
    expect(words(await drawn(named("ios-link-elsewhere")))).not.toMatch(/On the web|(Plus|Pro) on the web|sylo\.im/u);
    const plus = words(await drawn(named("ios-link-web-plus")));
    expect(plus).toContain("Manage plan");
    expect(plus).not.toMatch(/Bought on the web|On the web|sylo\.im|Subscribe/u);
  });

  it("is nowhere in a build without the link", async () => {
    for (const each of CASES.filter((c) => c.store?.webLink !== true)) {
      expect(words(await drawn(each)), each.name).not.toMatch(/On the web|(Plus|Pro) on the web|sylo\.im/u);
    }
  });
});

describe("Plan & Sparks' billing elsewhere", () => {
  it("lists no plans in an Android store build without the web link, and says where Apple's plan is managed", async () => {
    expect(words(await drawn(named("android-store-free"))).trim()).toBe("");
    const apple = words(await drawn(named("android-store-apple")));
    expect(apple).toContain("Bought on your iPhone");
    expect(apple).toContain("Manage in your Apple account");
    expect(apple).not.toContain("Plans");
  });

  it("sells through Stripe in an Android store build with the link, and switches Stripe's Plus in the portal", async () => {
    const free = words(await drawn(named("android-link-free")));
    expect(free).toContain("Get Plus");
    expect(free).toContain("$19.99 a month");
    expect(free).not.toContain("Have a code?");
    expect(free).not.toContain("Restore purchases");
    expect(words(await drawn(named("android-link-plus")))).toContain("Switch to Pro");
  });

  it("keeps the web as it was: the sample while closed, Stripe with the code row while open", async () => {
    const closed = words(await drawn(named("web-closed")));
    expect(closed).toContain("Plus opens when Sylo launches.");
    expect(closed).toContain("$20 a month");
    const open = words(await drawn(named("web-free")));
    expect(open).toContain("Get Plus");
    expect(open).toContain("Have a code?");
    expect(open).not.toContain("Restore purchases");
  });

  it("shows Apple's plan as bought on the iPhone, with the way to Apple's page and no buttons", async () => {
    for (const name of ["web-apple-plus", "web-apple-closed"]) {
      const page = words(await drawn(named(name)));
      expect(page).toContain("Bought on your iPhone");
      expect(page).toContain("Manage in your Apple account");
      expect(page).not.toMatch(/Get Plus|Get Pro|Switch to Pro|Have a code\?|Plus opens when/u);
    }
    expect(words(await drawn(named("web-twice")))).toContain("You’re paying twice");
  });
});

/** Each flow's ends, as the flows give them over the scripted App Store and a backend. */
async function flowEnds(): Promise<{ readonly end: string; readonly said: Said | undefined }[]> {
  const free = state();
  const buy = async (next: PurchaseResult) => {
    const fake = new FakePurchases({ products: { ok: true, value: PRODUCTS }, purchases: [next] });
    return subscribeSaid(await subscribe(deps(free, fake), "plus_month"));
  };
  const ends: { end: string; said: Said | undefined }[] = [
    { end: "bought", said: await buy(fakeTransactionBought()) },
    { end: "pending", said: await buy({ kind: "pending" }) },
    { end: "cancelled", said: await buy({ kind: "cancelled" }) },
  ];
  for (const error of ["unavailable", "network", "not_allowed", "product_unavailable", "unverified", "unknown"] as const) {
    ends.push({ end: `failed ${error}`, said: await buy({ kind: "failed", error }) });
  }
  for (const code of ["apple_other_account", "apple_unverified", "apple_environment", "malformed", "invalid_request", "too_large"] as const) {
    ends.push({ end: `refused ${code}`, said: subscribeSaid({ kind: "refused", code }) });
  }
  ends.push({ end: "later", said: subscribeSaid({ kind: "later" }) });
  for (const problem of [
    "already_subscribed",
    "account_deleting",
    "rate_limited",
    "network",
    "not_open",
    "not_found",
    "unauthenticated",
    "unexpected",
  ] as const) {
    ends.push({ end: `not begun ${problem}`, said: subscribeSaid({ kind: "not-begun", problem }) });
  }
  const restoring = async (script: Partial<FakePurchases["script"]>) => restoreSaid(await restore(deps(free, new FakePurchases(script))));
  ends.push({ end: "restore nothing", said: await restoring({}) });
  ends.push({
    end: "restore restored",
    said: await restoring({ entitlements: { ok: true, value: [fakeTransaction({ id: "5", productId: IDS[0], accountToken: TOKEN })] } }),
  });
  ends.push({ end: "restore failed", said: await restoring({ sync: { ok: false, error: "network" } }) });
  ends.push({ end: "restore refused", said: restoreSaid({ kind: "refused", code: "apple_other_account" }) });
  ends.push({ end: "restore later", said: restoreSaid({ kind: "later" }) });
  ends.push({ end: "manage failed", said: manageSaid(await manage(deps(free, new FakePurchases({ manage: { ok: false, error: "unknown" } })))) });
  ends.push({ end: "manage unread", said: manageSaid({ kind: "unread", problem: "network" }) });
  return ends;
}

function fakeTransactionBought(): PurchaseResult {
  return { kind: "bought", transaction: fakeTransaction({ id: "7", productId: IDS[0], accountToken: TOKEN }) };
}

describe("what each of Apple's flows says", () => {
  it("says what happened and what to do, in words and never a code, and nothing where the plan shows itself or the person closed Apple's sign-in", async () => {
    const ends = await flowEnds();
    const silent = ends.filter((each) => each.said === undefined).map((each) => each.end);
    expect(silent).toEqual(["bought"]);
    for (const { end, said } of ends) {
      if (said === undefined) continue;
      expect(said.text, end).not.toMatch(/_|agent|assistant|bot\b|machine|—/iu);
      expect(said.text.length, end).toBeGreaterThan(15);
      const page = words(await drawn({ ...named("ios-free"), said }));
      expect(page, end).toContain(said.text);
    }
    expect(ends.find((each) => each.end === "pending")?.said).toMatchObject({ tone: "quiet", waiting: true });
    expect(ends.find((each) => each.end === "failed not_allowed")?.said).toMatchObject({ tone: "problem" });
    expect(restoreSaid({ kind: "cancelled" })).toBeUndefined();
    expect(manageSaid({ kind: "failed", error: "cancelled" })).toBeUndefined();
  });

  it("draws a problem as an alert and a quiet end as plain words", async () => {
    const problem = await drawn({ ...named("ios-free"), said: { text: "The App Store had a problem. Try again in a moment.", tone: "problem" } });
    expect(problem).toContain('role="alert"');
    const quiet = await drawn({ ...named("ios-free"), said: { text: "Your subscription is restored.", tone: "quiet" } });
    expect(quiet).not.toContain('role="alert"');
  });
});

describe("the screen's own source", () => {
  const read = (name: string): string =>
    (node.getBuiltinModule("node:fs") as { readFileSync(p: string, e: "utf8"): string }).readFileSync(filePathOf(new URL(name, import.meta.url)), "utf8");
  const screen = read("./PlanScreen.tsx");

  it("starts no second of Apple's flows while one is in flight, held before the first await", () => {
    expect(screen).toMatch(/if \(deps === undefined \|\| going\.current\) return;\n\s*going\.current = true;/u);
    expect(screen).toMatch(/finally \{\n\s*going\.current = false;\n\s*setBusy\(undefined\);/u);
  });

  it("hands the iPhone's way to the web billing to the default browser, and reads the plan again on the return", () => {
    expect(screen).toContain("const webLink = RELEASE.store.webLink ? webLinkFeature() : undefined;");
    expect(screen).toContain('const opened = os === "ios" && webBilling !== undefined ? await webBilling.open(page.value) : await openStripe(page.value);');
    expect(screen).toMatch(/const webBilling = useWebBilling\(params\.checkout, \(\) => \{\n\s*void reread\(\);\n\s*void refreshSparks\(\);/u);
    expect(screen).toContain("const useWebBilling = webLink?.useWebBilling ?? ((): undefined => undefined);");
  });

  it("reaches the pretend App Store only on sample data in a dev bundle, and from no other file", () => {
    expect(screen).toMatch(
      /const pretend: typeof import\("@\/core\/billing\/apple\/pretend"\) \| null = __DEV__ && MOCK \? require\("@\/core\/billing\/apple\/pretend"\) : null;/u,
    );
    expect(screen).not.toMatch(/import [^;]*apple\/pretend/u);
    const fs = node.getBuiltinModule("node:fs") as { readdirSync(p: string, o: { recursive: true }): string[]; readFileSync(p: string, e: "utf8"): string };
    const root = filePathOf(new URL("../../", import.meta.url));
    const takers = fs
      .readdirSync(root, { recursive: true })
      .map((file) => file.replaceAll("\\", "/"))
      .filter((file) => /\.tsx?$/u.test(file) && !/\.test\.tsx?$/u.test(file) && !file.startsWith("locales/"))
      .filter((file) => /billing\/apple\/pretend/u.test(fs.readFileSync(`${root}/${file}`, "utf8")));
    expect(takers).toEqual(["features/settings/PlanScreen.tsx"]);
  });
});

const font = (file: string) => filePathOf(new URL(`../../../assets/fonts/${file}`, import.meta.url));
const FACES = `
@font-face{font-family:"Inter-Regular";src:url("file://${font("inter-regular.ttf")}")}
@font-face{font-family:"Inter-Medium";src:url("file://${font("inter-medium.ttf")}")}
@font-face{font-family:"Inter-SemiBold";src:url("file://${font("inter-semibold.ttf")}");font-weight:600}
@font-face{font-family:"Inter-SemiBold";src:url("file://${font("inter-semibold.ttf")}");font-weight:500}
@font-face{font-family:"Inter-SemiBold";src:url("file://${font("inter-semibold.ttf")}");font-weight:400}`;

const COMBOS = [390, 1280]
  .flatMap((width) =>
    [
      { dark: false, scale: 1 },
      { dark: true, scale: 1 },
      { dark: false, scale: 2 },
    ].map((combo) => ({ ...combo, width })),
  )
  .concat([
    { dark: false, scale: 1, width: 320 },
    { dark: true, scale: 1, width: 320 },
  ]);
/** The settings column on a wide window: the page's own reading width. */
const COLUMN = 560;

type Probe = { case: string; past: string[]; cut: string[] };

function page(parts: readonly { props: PlanBillingProps; name: string; combo: (typeof COMBOS)[number] }[]): string {
  const fragments = parts.map(({ props, name, combo }) => {
    scaling.scale = combo.scale;
    scaling.dark = combo.dark;
    scaling.width = combo.width;
    const key = `${name}-${combo.width}-${combo.dark ? "dark" : "light"}-${combo.scale}x`;
    AppRegistry.registerComponent(
      "screen",
      () => () =>
        createElement(
          WebView,
          { key, dataSet: { case: key }, style: { width: Math.min(combo.width, COLUMN), padding: 16, backgroundColor: combo.dark ? "#0b0b0c" : "#f4f4f6" } },
          createElement(PlanBilling, props),
        ),
    );
    const { element, getStyleElement } = AppRegistry.getApplication("screen", {});
    return { body: renderToStaticMarkup(element), style: renderToStaticMarkup(getStyleElement()) };
  });
  const style = fragments.at(-1)?.style ?? "";
  return `<!doctype html><meta charset=utf-8><style>${FACES}html,body{margin:0;background:#888}.sheet{display:flex;flex-wrap:wrap;gap:6px;align-items:flex-start}.sheet>div{flex:0 0 auto}#out{display:none}</style>${style}
<div class="sheet">${fragments.map((f) => f.body).join("")}</div><pre id="out"></pre>
<script>
document.fonts.ready.then(() => {
  const out = [];
  for (const root of document.querySelectorAll("[data-case]")) {
    const box = root.getBoundingClientRect();
    const past = [], cut = [];
    for (const el of root.querySelectorAll("*")) {
      const r = el.getBoundingClientRect();
      if (r.width > 0 && (r.right > box.right + 1 || r.left < box.left - 1)) past.push(el.textContent.slice(0, 30));
      const leaf = el.childNodes.length === 1 && el.firstChild.nodeType === 3;
      if (leaf && el.scrollWidth > el.clientWidth + 1) cut.push(el.textContent.slice(0, 30));
    }
    out.push({ case: root.dataset.case, past, cut });
  }
  document.getElementById("out").textContent = JSON.stringify(out);
});
</script>`;
}

describe("Plan & Sparks' billing, drawn in a real browser", () => {
  it("keeps every state inside its column with nothing cut, at a phone's width and a desktop's, light and dark, at 1x and 2x text", async () => {
    if (!chrome) {
      expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but there is no Chrome").toBe(false);
      console.warn("PlanScreen.render: no browser; the render was skipped");
      return;
    }
    const all = await Promise.all(CASES.map(async (c) => ({ name: c.name, props: await propsOf(c) })));
    const sheet = node.env.SHEET;
    const got: Probe[] = [];
    for (const combo of COMBOS) {
      const html = page(all.map(({ name, props }) => ({ name, props, combo })));
      const width = 1400;
      const height = combo.scale === 2 ? 11000 : 6400;
      const measured = measure(chrome, html, width, height) as Probe[] | null;
      if (measured === null) {
        expect(REQUIRE, "SYLO_REQUIRE_CHROME=1 but no Chrome drew the page").toBe(false);
        console.warn("PlanScreen.render: the browser did not draw the page; the render was skipped");
        return;
      }
      got.push(...measured);
      if (sheet) {
        const at = `${sheet}/plan-${combo.width}-${combo.dark ? "dark" : "light"}-${combo.scale}x.png`;
        console.warn("sheet", shoot(chrome, html, width, height, at) === null ? "failed" : at);
      }
    }
    expect(got).toHaveLength(CASES.length * COMBOS.length);
    expect(
      got.filter((g) => g.past.length > 0).map((g) => `${g.case}: ${g.past.join(" | ")}`),
      "something runs past its column",
    ).toEqual([]);
    expect(
      got.filter((g) => g.cut.length > 0).map((g) => `${g.case}: ${g.cut.join(" | ")}`),
      "words cut",
    ).toEqual([]);
  }, 240_000);
});
