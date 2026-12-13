import { type BillingState, sourceOf, sourcesOf } from "@sylo/protocol/api/billing";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";
import { filePathOf } from "../../../test-support/file-path";
import { billingApi, billingSessions, stripePage } from "../../core/billing/billing-api";
import { BillingClient, billingProblemLine, type FetchFn } from "../../core/billing/billing-client";
import {
  canBuy,
  canManage,
  canSwitchToPro,
  checkoutReturnLine,
  codeLine,
  codeUsedLine,
  firstMonthOffer,
  looksLikeCode,
  periodDay,
  statusLine,
} from "../../core/billing/plan-lines";
import { isStripePage } from "../../core/billing/stripe-page";
import { billingOf, type OpenBilling } from "../../core/billing/use-billing";
import { monthlyPrice, PLANS, plansForSale } from "./sparks";

// The plan store reaches the clock words and the sample-data switch through the app's aliases, which the runner does not know.
vi.mock("@/features/things/time", async () => await import("../things/time"));
vi.mock("@/api", () => ({ MOCK: false }));

const TOKEN = ["backend", "token", "for", "tests"].join(".");
const DEC_10 = Date.UTC(2026, 11, 10, 12);

const open = (patch: Partial<OpenBilling> = {}): OpenBilling => ({
  open: true,
  plan: "free",
  offers: { plus_month: { amount: 1999, currency: "usd" }, pro_month: { amount: 9999, currency: "usd" } },
  subscription: null,
  code: null,
  ...patch,
});

type Call = { readonly url: string; readonly method: string; readonly body: unknown; readonly auth: string | null };

function backend(status: number, json: unknown): { fetch: FetchFn; calls: Call[] } {
  const calls: Call[] = [];
  const fetchFn: FetchFn = async (url, init) => {
    const headers = new Headers(init.headers);
    calls.push({
      url,
      method: init.method ?? "GET",
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
      auth: headers.get("authorization"),
    });
    return new Response(JSON.stringify(json), { status });
  };
  return { fetch: fetchFn, calls };
}

describe("the billing client", () => {
  it("reads a closed billing as closed, from a 404 and from { open: false }", async () => {
    for (const answer of [backend(404, { error: "not_found" }), backend(200, { open: false })]) {
      const client = new BillingClient("https://api.example", answer.fetch);
      expect(await client.state(TOKEN)).toEqual({ ok: true, value: { open: false } });
      expect(answer.calls[0]).toMatchObject({ url: "https://api.example/billing", method: "GET", auth: `Bearer ${TOKEN}` });
    }
  });

  it("reads Stripe's amounts and the subscription from an open billing", async () => {
    const { fetch: fetchFn } = backend(200, open({ plan: "plus", subscription: { status: "active", periodEnd: DEC_10, cancelAtPeriodEnd: false } }));
    const result = await new BillingClient("https://api.example", fetchFn).state(TOKEN);
    expect(result.ok && result.value.open && result.value.offers.plus_month).toEqual({ amount: 1999, currency: "usd" });
  });

  it("refuses an answer of another shape rather than drawing it", async () => {
    const { fetch: fetchFn } = backend(200, { open: true, plan: "free" });
    expect(await new BillingClient("https://api.example", fetchFn).state(TOKEN)).toEqual({ ok: false, problem: "unexpected" });
  });

  it("reads today's answer exactly as before: open, sold on the web alone, the subscription Stripe's", async () => {
    const today = open({
      plan: "plus",
      subscription: { status: "active", periodEnd: DEC_10, cancelAtPeriodEnd: false },
      code: { code: "JANE", applies: false },
    });
    const result = await new BillingClient("https://api.example", backend(200, today).fetch).state(TOKEN);
    expect(result).toStrictEqual({ ok: true, value: today });
    const read = result.ok && result.value.open ? result.value : undefined;
    expect(read && billingOf(read).kind).toBe("open");
    expect(read && sourcesOf(read)).toEqual({ web: true, apple: false });
    expect(read?.subscription && sourceOf(read.subscription)).toBe("stripe");
  });

  it("reads an answer with the members of Apple's purchases as open", async () => {
    const subscription = { status: "active", periodEnd: DEC_10, cancelAtPeriodEnd: false, source: "apple", renewsAs: null, alsoLive: null } as const;
    const answer = open({ plan: "pro", subscription, sources: { web: false, apple: true }, apple: { token: "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee" } });
    const result = await new BillingClient("https://api.example", backend(200, answer).fetch).state(TOKEN);
    expect(result).toStrictEqual({ ok: true, value: answer });
    expect(result.ok && billingOf(result.value).kind).toBe("open");
  });

  it("reads an answer with members nobody has named yet as open, and leaves them out", async () => {
    const answer = open({ plan: "plus", subscription: { status: "past_due", periodEnd: DEC_10, cancelAtPeriodEnd: true } });
    const later = {
      ...answer,
      family: { seats: 2 },
      offers: { ...answer.offers, plus_year: { amount: 19999, currency: "usd" } },
      subscription: { ...answer.subscription, trialEnd: DEC_10 },
    };
    const result = await new BillingClient("https://api.example", backend(200, later).fetch).state(TOKEN);
    expect(result).toStrictEqual({ ok: true, value: answer });
    expect(result.ok && billingOf(result.value).kind).toBe("open");
    const closed = await new BillingClient("https://api.example", backend(200, { open: false, opens: DEC_10 }).fetch).state(TOKEN);
    expect(closed).toStrictEqual({ ok: true, value: { open: false } });
  });

  it("asks for an offer by name and never a price, with the token as a bearer", async () => {
    const { fetch: fetchFn, calls } = backend(200, { url: "https://checkout.stripe.com/c/pay/x" });
    const result = await new BillingClient("https://api.example", fetchFn).checkout(TOKEN, "plus_month", "web");
    expect(result).toEqual({ ok: true, value: "https://checkout.stripe.com/c/pay/x" });
    expect(calls).toEqual([
      { url: "https://api.example/billing/checkout", method: "POST", body: { offer: "plus_month", return: "web" }, auth: `Bearer ${TOKEN}` },
    ]);
  });

  it("opens the portal, holds a code trimmed and drops it", async () => {
    const portal = backend(200, { url: "https://billing.stripe.com/p/session/x" });
    expect(await new BillingClient("https://api.example", portal.fetch).portal(TOKEN, "app")).toMatchObject({ ok: true });
    expect(portal.calls[0]).toMatchObject({ url: "https://api.example/billing/portal", body: { return: "app" } });

    // a switch names its offer and nothing else, and a portal asked for without one says nothing of it
    const switching = backend(200, { url: "https://billing.stripe.com/p/session/x/flow" });
    const client = new BillingClient("https://api.example", switching.fetch);
    expect(await client.portal(TOKEN, "web", undefined, "pro_month")).toEqual({ ok: true, value: "https://billing.stripe.com/p/session/x/flow" });
    await client.portal(TOKEN, "app", "sylo-staging", "pro_month");
    await client.portal(TOKEN, "desktop");
    expect(switching.calls.map((call) => call.body)).toEqual([
      { return: "web", switch: "pro_month" },
      { return: "app", scheme: "sylo-staging", switch: "pro_month" },
      { return: "desktop" },
    ]);

    const held = backend(200, { code: "JANE" });
    expect(await new BillingClient("https://api.example", held.fetch).holdCode(TOKEN, " jane ")).toEqual({ ok: true, value: "JANE" });
    expect(held.calls[0]?.body).toEqual({ code: "jane" });

    const dropped = backend(200, {});
    expect(await new BillingClient("https://api.example", dropped.fetch).dropCode(TOKEN)).toEqual({ ok: true, value: true });
    expect(dropped.calls[0]).toMatchObject({ url: "https://api.example/billing/code", method: "DELETE", body: undefined });
  });

  it("names the backend's refusals, and a failed connection, without a code on screen", async () => {
    for (const [status, error] of [
      [422, "code_invalid"],
      [409, "code_used"],
      [409, "already_subscribed"],
      [429, "rate_limited"],
      [502, "unavailable"],
    ] as const) {
      const { fetch: fetchFn } = backend(status, { error });
      expect(await new BillingClient("https://api.example", fetchFn).holdCode(TOKEN, "JANE")).toEqual({ ok: false, problem: error });
    }
    const down: FetchFn = async () => {
      throw new Error("offline");
    };
    expect(await new BillingClient("https://api.example", down).checkout(TOKEN, "pro_month", "web")).toEqual({ ok: false, problem: "network" });
  });

  it("says each problem in plain words", () => {
    for (const problem of ["code_invalid", "code_used", "already_subscribed", "rate_limited", "network", "not_open", "unavailable", "unexpected"] as const) {
      const line = billingProblemLine(problem);
      expect(line).not.toMatch(/agent|assistant|bot|worker|—|–|_/i);
      expect(line.length).toBeGreaterThan(10);
    }
  });
});

describe("the billing calls bound to a session", () => {
  it("reads the token when each call is made", async () => {
    const { fetch: fetchFn, calls } = backend(200, { open: false });
    const tokens = ["first", "second"];
    const api = billingApi({ backendToken: async () => tokens.shift() ?? "" }, new BillingClient("https://api.example", fetchFn));
    await api?.state();
    await api?.state();
    expect(calls.map((call) => call.auth)).toEqual(["Bearer first", "Bearer second"]);
  });

  it("passes a switch's offer through to the portal's request, and asks for the front page without one", async () => {
    const { fetch: fetchFn, calls } = backend(200, { url: "https://billing.stripe.com/p/session/x" });
    const api = billingApi({ backendToken: async () => TOKEN }, new BillingClient("https://api.example", fetchFn));
    await api?.portal("web", "pro_month");
    await api?.portal("desktop");
    expect(calls.map((call) => [call.url, call.body])).toEqual([
      ["https://api.example/billing/portal", { return: "web", switch: "pro_month" }],
      ["https://api.example/billing/portal", { return: "desktop" }],
    ]);
  });

  it("is a network problem, and asks nobody, when the session has no token", async () => {
    const { fetch: fetchFn, calls } = backend(200, { open: false });
    const api = billingApi(
      {
        backendToken: async () => {
          throw new Error("signed out");
        },
      },
      new BillingClient("https://api.example", fetchFn),
    );
    expect(await api?.state()).toEqual({ ok: false, problem: "network" });
    expect(calls).toEqual([]);
  });

  it("does not exist without a session or a backend", () => {
    expect(billingApi(undefined, new BillingClient("https://api.example"))).toBeUndefined();
    expect(billingApi({ backendToken: async () => TOKEN }, undefined)).toBeUndefined();
  });

  it("is asked with a browser's companion login where the page logged in through a phone, and with the device's sign-in elsewhere", async () => {
    const device = { backendToken: async () => "device" };
    const browser = { backendToken: async () => "companion" };
    expect(billingSessions({ isCompanion: true, signedIn: undefined, companion: browser })).toBe(browser);
    expect(billingSessions({ isCompanion: true, signedIn: device, companion: undefined })).toBeUndefined();
    expect(billingSessions({ isCompanion: false, signedIn: device, companion: browser })).toBe(device);
    expect(billingSessions({ isCompanion: false, signedIn: undefined, companion: browser })).toBeUndefined();
    const { fetch: fetchFn, calls } = backend(200, { open: false });
    await billingApi(
      billingSessions({ isCompanion: true, signedIn: undefined, companion: browser }),
      new BillingClient("https://api.example", fetchFn),
    )?.state();
    expect(calls.map((call) => call.auth)).toEqual(["Bearer companion"]);
  });

  it("is built by the session owner for a browser's companion login too, with the companion's own tokens", () => {
    const owner = ts.sys.readFile(filePathOf(new URL("../../session/owner.ts", import.meta.url))) ?? "";
    expect(owner).toMatch(/billingSessions\(\{ isCompanion, signedIn: isSignedIn \? sessions : undefined, companion: companionTokens \}\)/);
    expect(owner).toMatch(/companionLogin\.state === "kept" \? companionCore\?\.tokens\(\) : undefined/);
    expect(owner).toMatch(/billingApi\(billingTokens, new BillingClient\(/);
    // the memo's inputs are the session sources themselves, so a new render with the same sessions keeps the same client
    expect(owner).toMatch(/\}, \[isCompanion, isSignedIn, sessions, companionTokens, endpoints, refusals\]\);/);
    expect(owner).not.toMatch(/isSignedIn && !isCompanion && endpoints\.ok/);
  });
});

describe("what a press on the Plan screen opens", () => {
  it("is Checkout for an offer, the portal's front page to manage the plan, and the portal on Pro for the switch", async () => {
    const asked: unknown[] = [];
    const api = {
      checkout: async (...args: unknown[]) => (asked.push(["checkout", ...args]), { ok: true as const, value: "c" }),
      portal: async (...args: unknown[]) => (asked.push(["portal", ...args]), { ok: true as const, value: "p" }),
    };
    expect(await stripePage(api, "plus_month", "web")).toEqual({ ok: true, value: "c" });
    await stripePage(api, "pro_month", "desktop");
    expect(await stripePage(api, "portal", "web")).toEqual({ ok: true, value: "p" });
    await stripePage(api, "switch", "desktop");
    expect(asked).toEqual([
      ["checkout", "plus_month", "web"],
      ["checkout", "pro_month", "desktop"],
      ["portal", "web"],
      ["portal", "desktop", "pro_month"],
    ]);
  });
});

describe("the billing client's return for a build with a scheme of its own", () => {
  it("names the scheme for the app's return alone, and nothing for the app itself or the web, as every build asked before", async () => {
    const { fetch: fetchFn, calls } = backend(200, { url: "https://checkout.stripe.com/c/pay/cs_test_1" });
    const client = new BillingClient("https://api.example", fetchFn);
    await client.checkout(TOKEN, "plus_month", "app", "sylo-staging");
    await client.portal(TOKEN, "app", "sylo-staging");
    await client.checkout(TOKEN, "plus_month", "app");
    await client.portal(TOKEN, "app", undefined);
    await client.checkout(TOKEN, "plus_month", "web", "sylo-staging");
    await client.portal(TOKEN, "web", "sylo-staging");
    await client.checkout(TOKEN, "plus_month", "desktop", "sylo-staging");
    await client.portal(TOKEN, "desktop", "sylo-staging");
    expect(calls.map((call) => call.body)).toEqual([
      { offer: "plus_month", return: "app", scheme: "sylo-staging" },
      { return: "app", scheme: "sylo-staging" },
      { offer: "plus_month", return: "app" },
      { return: "app" },
      { offer: "plus_month", return: "web" },
      { return: "web" },
      { offer: "plus_month", return: "desktop" },
      { return: "desktop" },
    ]);
  });
});

describe("the billing client's requests", () => {
  it("refuses a redirect on the web, so the token cannot be carried to another address", async () => {
    const seen: (RequestInit | undefined)[] = [];
    const client = new BillingClient("https://api.example", async (_url, init) => {
      seen.push(init);
      return new Response(JSON.stringify({ open: false }), { status: 200 });
    });
    await client.state(TOKEN);
    expect(seen[0]?.redirect).toBe("error");
    expect(new Headers(seen[0]?.headers).get("authorization")).toBe(`Bearer ${TOKEN}`);
  });
});

describe("only Stripe's pages are opened", () => {
  it("opens https pages on Stripe's Checkout and portal hosts", () => {
    expect(isStripePage("https://checkout.stripe.com/c/pay/cs_test_x")).toBe(true);
    expect(isStripePage("https://billing.stripe.com/p/session/x")).toBe(true);
  });

  it("refuses everything else", () => {
    for (const url of [
      "http://checkout.stripe.com/x",
      "https://stripe.com.example/x",
      "https://evilstripe.com/x",
      // lookalikes and parser traps: another port, a name in front of the host, a trailing dot, another scheme
      "https://checkout.stripe.com:8443/x",
      "https://nobody@checkout.stripe.com/x",
      "https://checkout.stripe.com@evil.com/x",
      "https://evil.com\\@checkout.stripe.com/x",
      "https://checkout.stripe.com./x",
      "https://CHECKOUT.STRIPE.COM.EVIL/X",
      "https://dashboard.stripe.com/x",
      "https://checkout.stripe.com%2eevil.com/x",
      "data:text/html,x",
      " https://checkout.stripe.com/x",
      "javascript:alert(1)",
      "sylo://settings/plan",
      "not a url",
      "",
    ]) {
      expect(isStripePage(url), url).toBe(false);
    }
  });
});

describe("the Plan screen's billing words", () => {
  it("says what a paid plan is doing", () => {
    expect(statusLine(open({ plan: "plus", subscription: { status: "active", periodEnd: DEC_10, cancelAtPeriodEnd: false } }))).toBe(
      `Plus, renews ${periodDay(DEC_10)}`,
    );
    expect(statusLine(open({ plan: "plus", subscription: { status: "active", periodEnd: DEC_10, cancelAtPeriodEnd: true } }))).toBe(
      `Plus until ${periodDay(DEC_10)}`,
    );
    expect(statusLine(open({ plan: "pro", subscription: { status: "active", periodEnd: DEC_10, cancelAtPeriodEnd: false } }))).toBe(
      `Pro, renews ${periodDay(DEC_10)}`,
    );
    expect(statusLine(open({ plan: "plus", subscription: { status: "past_due", periodEnd: DEC_10, cancelAtPeriodEnd: false } }))).toBe(
      "Your last payment didn’t go through. Update your card in Manage plan.",
    );
  });

  it("writes the day as 'Dec 10'", () => {
    expect(periodDay(DEC_10)).toBe("Dec 10");
  });

  it("has no status for Free, or for a plan with no subscription (Max)", () => {
    expect(statusLine(open())).toBeUndefined();
    expect(statusLine(open({ plan: "max" }))).toBeUndefined();
  });

  it("sells only to a Free account with nothing subscribed, and manages only a subscription", () => {
    expect(canBuy(open())).toBe(true);
    expect(canBuy(open({ plan: "plus", subscription: { status: "active", periodEnd: DEC_10, cancelAtPeriodEnd: false } }))).toBe(false);
    expect(canBuy(open({ plan: "max" }))).toBe(false);
    expect(canManage(open())).toBe(false);
    expect(canManage(open({ plan: "plus", subscription: { status: "active", periodEnd: null, cancelAtPeriodEnd: false } }))).toBe(true);
  });

  it("reads a held code as half off the first month of Plus, and not once it no longer applies", () => {
    expect(codeLine(open({ code: { code: "JANE", applies: true } }))).toBe("JANE: half off your first month of Plus");
    expect(codeLine(open({ code: { code: "JANE", applies: false } }))).toBeUndefined();
    expect(codeLine(open())).toBeUndefined();
  });

  it("prices the first month of Plus as Checkout does, while a code applies and only then", () => {
    // Stripe takes 50% off $19.99 as -$10.00 and charges $9.99
    expect(firstMonthOffer(open({ code: { code: "JANE", applies: true } }))).toEqual({ first: "$9.99", after: "$19.99" });
    expect(
      firstMonthOffer(open({ offers: { plus_month: { amount: 2000, currency: "usd" }, pro_month: null }, code: { code: "JANE", applies: true } })),
    ).toEqual({
      first: "$10",
      after: "$20",
    });
    expect(firstMonthOffer(open())).toBeUndefined();
    expect(firstMonthOffer(open({ code: { code: "JANE", applies: false } }))).toBeUndefined();
    expect(firstMonthOffer(open({ offers: { plus_month: null, pro_month: null }, code: { code: "JANE", applies: true } }))).toBeUndefined();
    const paid = { status: "active", periodEnd: DEC_10, cancelAtPeriodEnd: false } as const;
    expect(firstMonthOffer(open({ plan: "plus", subscription: paid, code: { code: "JANE", applies: true } }))).toBeUndefined();
  });

  it("says on a paid plan that the code took half off the first month, and says nothing without a used code", () => {
    const paid = { status: "active", periodEnd: DEC_10, cancelAtPeriodEnd: false } as const;
    expect(codeUsedLine(open({ plan: "plus", subscription: paid, code: { code: "JANE", applies: false } }))).toBe("JANE took half off your first month.");
    expect(codeUsedLine(open({ plan: "plus", subscription: paid }))).toBeUndefined();
    expect(codeUsedLine(open({ code: { code: "JANE", applies: true } }))).toBeUndefined();
    expect(codeUsedLine(open({ code: { code: "JANE", applies: false } }))).toBeUndefined();
  });

  it("says a left Checkout was cancelled, for that return alone", () => {
    expect(checkoutReturnLine("cancelled")).toBe("Checkout was cancelled. You weren’t charged.");
    expect(checkoutReturnLine("done")).toBeUndefined();
    expect(checkoutReturnLine(undefined)).toBeUndefined();
  });

  it("offers Pro from the Plan screen to a Plus subscriber alone", () => {
    const paid = { status: "active", periodEnd: DEC_10, cancelAtPeriodEnd: false } as const;
    expect(canSwitchToPro(open({ plan: "plus", subscription: paid }))).toBe(true);
    expect(canSwitchToPro(open({ plan: "pro", subscription: paid }))).toBe(false);
    expect(canSwitchToPro(open())).toBe(false);
    expect(canSwitchToPro(open({ plan: "plus" }))).toBe(false);
  });

  it("sends only what has the shape of a code", () => {
    for (const ok of ["JANE", " jane ", "ABC123", "A".repeat(20)]) expect(looksLikeCode(ok), ok).toBe(true);
    for (const bad of ["", "ab", "jane!", "a b c", "A".repeat(21)]) expect(looksLikeCode(bad), bad).toBe(false);
  });

  it("is closed for a closed answer", () => {
    const closed: BillingState = { open: false };
    expect(billingOf(closed)).toEqual({ kind: "closed" });
    expect(billingOf(open())).toMatchObject({ kind: "open" });
  });
});

describe("the plans list with Stripe's amounts", () => {
  it("writes Stripe's amount as a price a month", () => {
    expect(monthlyPrice({ amount: 1999, currency: "usd" })).toBe("$19.99 a month");
    expect(monthlyPrice({ amount: 9999, currency: "usd" })).toBe("$99.99 a month");
    expect(monthlyPrice({ amount: 2000, currency: "usd" })).toBe("$20 a month");
    expect(monthlyPrice(null)).toBeUndefined();
  });

  it("lists Free, Plus and Pro with Stripe's prices, not the site's strings", () => {
    const plans = plansForSale(
      { tier: "free", name: "Free", sparks: { used: 0, limit: 250e6, refillsAt: 0 }, storage: { used: 0, limit: 5e9 } },
      open().offers,
    );
    expect(plans.map((p) => [p.tier, p.price])).toEqual([
      ["free", "$0"],
      ["plus", "$19.99 a month"],
      ["pro", "$99.99 a month"],
    ]);
  });

  it("leaves a price empty when Stripe's could not be read, so the card offers no buying", () => {
    const plans = plansForSale(undefined, { plus_month: null, pro_month: { amount: 9999, currency: "usd" } });
    expect(plans.find((p) => p.tier === "plus")?.price).toBe("");
    expect(plans.find((p) => p.tier === "pro")?.price).toBe("$99.99 a month");
  });

  it("lists Pro once for a Pro account, and Max for a Max account", () => {
    const base = { sparks: { used: 0, limit: 1e9, refillsAt: 0 }, storage: { used: 0, limit: 1e9 } };
    expect(plansForSale({ ...base, tier: "pro", name: "Pro" }, open().offers).filter((p) => p.tier === "pro")).toHaveLength(1);
    expect(plansForSale({ ...base, tier: "max", name: "Max" }, open().offers).map((p) => p.tier)).toEqual(["free", "plus", "pro", "max"]);
  });

  it("keeps the closed list as it was", () => {
    expect(PLANS.map((p) => p.price)).toEqual(["$0", "$20 a month"]);
  });
});

describe("the Plan screen's source keeps the spec's guards", () => {
  const screen = ts.sys.readFile(filePathOf(new URL("./PlanScreen.tsx", import.meta.url))) ?? "";

  it("puts no confirm sheet, approval or passkey in front of Stripe's page", () => {
    expect(screen).not.toMatch(/from "[^"]*(confirm|approve|approval|passkey|SlideToApprove|DetailSheet)[^"]*"/i);
    // the page the backend gave is opened as it is, straight after the call
    expect(screen).toMatch(/openStripe\(page\.value\)/);
  });

  it("draws the buy controls only for open billing on a Free account, and the code row likewise", () => {
    expect(screen).toMatch(/const buying = open !== undefined && canBuy\(open\)/);
    expect(screen).toMatch(/const sells = buying && /);
    expect(screen).toMatch(/RELEASE\.store\.plans && buying/);
  });

  it("gets to Plus-to-Pro through the portal, never a Checkout, and cleans the cancelled return from the address", () => {
    expect(screen).toMatch(/const moves = switching && p\.tier === "pro"/);
    expect(screen).toMatch(/label=\{t`Switch to Pro`\}\s+onPress=\{\(\) => void goTo\("switch"\)\}/);
    expect(screen).toMatch(/title=\{t`Manage plan`\}\s+tone="action"\s+onPress=\{\(\) => void goTo\("portal"\)\}/);
    expect(screen).toMatch(/const page = await stripePage\(api, kind, returnTarget\(\)\);/);
    // the screen's own navigation clears it: the router's setParams acts on the focused route (Settings, on a first web render), and a param cleared before the router's address is up is put back with it: ?checkout=cancelled stayed in the bar
    expect(screen).toMatch(/const navigation = useNavigation<.*>\(\);/);
    expect(screen).toMatch(/setTimeout\(\(\) => navigation\.setParams\(\{ checkout: undefined \}\), ROUTER_SETTLES_MS\)/);
    expect(screen).toMatch(/return \(\) => clearTimeout\(timer\)/);
    expect(screen).not.toMatch(/router\.setParams/);
  });

  it("never opens two of Stripe's pages from two presses, and never holds a way in for good", () => {
    // held synchronously, before the first await, and released when the page is shown again
    expect(screen).toMatch(/const going = useRef\(false\)/);
    expect(screen).toMatch(/if \(api === undefined \|\| going\.current\) return;\n\s*going\.current = true;/);
    expect(screen).toMatch(/addEventListener\("pageshow", letGo\)/);
    expect(screen).toMatch(/addEventListener\("visibilitychange", shown\)/);
    // only the web's own leaving holds the ways in: the desktop app's window and a phone release them once the page is open or closed
    expect(screen).toMatch(/if \(opened\.kind === "left"\) \{\n\s*leavingFor = true;/);
  });

  it("reads the plan once for each return to the desktop app's window after handing Stripe's page to the browser (core/billing/window-return)", () => {
    expect(screen).toMatch(/if \(opened\.kind === "elsewhere"\) \{\n\s*returns\.current\?\.handedOff\(\);\n\s*return;\n\s*\}/);
    expect(screen).toMatch(/const back = new WindowReturn\(\(\) => \{\n\s*void rereadRef\.current\(\);\n\s*void refreshSparks\(\);\n\s*\}\);/);
    expect(screen).toMatch(/const stopReturns = listenForReturns\(window, document, back\);/);
    expect(screen).toMatch(/stopReturns\(\);\n\s*returns\.current = undefined;/);
    // the window's own focus is heard in one place alone, so a return can't read twice
    expect(screen).not.toMatch(/addEventListener\("focus"/);
  });

  it("says a phone's cancelled Checkout as the web's is said, from the way back or from the router's params", () => {
    expect(screen).toMatch(/setReturned\(checkoutReturnLine\(opened\.checkout\)\);\n\s*await reread\(\);/);
    expect(screen).toMatch(
      /const line = checkoutReturnLine\(params\.checkout\);\n\s*if \(line !== undefined\) setReturned\(line\);\n\s*\}, \[params\.checkout\]\);/,
    );
  });

  it("keeps the closed screen's words only while billing is closed", () => {
    expect(screen).toMatch(/open === undefined\s*\?\s*t`Nothing is charged for now/);
    expect(screen).toMatch(/p\.tier === "plus" && !yours && open === undefined \?/);
  });
});
