// Where Stripe's page opens and how the app hears the way back (./open-stripe.ts): the web leaves in its tab, the desktop app's window hands the page to
// the person's own browser and stays (its window loads only the app's pages), and a phone's browser session ends at the app's Plan screen, cancelled or not.
import { describe, expect, test, vi } from "vitest";

// biome-ignore lint/style/useNamingConvention: expo-linking's own name.
vi.mock("expo-linking", () => ({ createURL: (path: string) => `sylo://${path}` }));
vi.mock("expo-web-browser", () => ({ openAuthSessionAsync: async () => ({ type: "cancel" }) }));
// biome-ignore lint/style/useNamingConvention: React Native's own names.
vi.mock("react-native", () => ({ Platform: { OS: "web" } }));

import { checkoutOf, openStripe, returnTarget, type StripePorts } from "./open-stripe.ts";
import { ACCEPTED, NORMALIZED, REFUSED } from "./stripe-page.fixtures.ts";

/** A Checkout page as Stripe hands it out: its session in the path and its own state after a `#`, which must reach the browser as it is. */
const CHECKOUT = `https://checkout.stripe.com/c/pay/cs_test_1#${"fid".repeat(4)}`;
const PORTAL = "https://billing.stripe.com/p/session/test_1";

type Session = { readonly type: string; readonly url?: string };

function ports(os: string, options: { readonly desktop?: boolean; readonly takes?: boolean; readonly session?: Session } = {}) {
  const calls: [string, ...string[]][] = [];
  const made: StripePorts = {
    os,
    desktop:
      options.desktop === true
        ? async (url) => {
            calls.push(["desktop", url]);
            return options.takes ?? true;
          }
        : undefined,
    leave: (url) => void calls.push(["leave", url]),
    session: async (url, back) => {
      calls.push(["session", url, back]);
      return options.session ?? { type: "dismiss" };
    },
  };
  return { ports: made, calls };
}

describe("where Stripe sends the person back to", () => {
  test("the desktop app's window asks for the backend's page, a browser for the web app, a phone for the app", () => {
    expect(returnTarget(ports("web", { desktop: true }).ports)).toBe("desktop");
    expect(returnTarget(ports("web").ports)).toBe("web");
    expect(returnTarget(ports("ios").ports)).toBe("app");
    expect(returnTarget(ports("android").ports)).toBe("app");
  });
});

describe("opening Stripe's page", () => {
  test("in the desktop app's window hands it to the person's browser and stays, never navigating the window", async () => {
    for (const page of [CHECKOUT, PORTAL]) {
      const desktop = ports("web", { desktop: true });
      expect(await openStripe(page, desktop.ports)).toEqual({ kind: "elsewhere" });
      expect(desktop.calls).toEqual([["desktop", page]]);
    }
  });

  test("in the desktop app's window says so when the person's browser didn't take it", async () => {
    const desktop = ports("web", { desktop: true, takes: false });
    expect(await openStripe(CHECKOUT, desktop.ports)).toBeUndefined();
    expect(desktop.calls).toEqual([["desktop", CHECKOUT]]);
  });

  test("in a browser leaves this page for Stripe's, in the same tab", async () => {
    const web = ports("web");
    expect(await openStripe(CHECKOUT, web.ports)).toEqual({ kind: "left" });
    expect(web.calls).toEqual([["leave", CHECKOUT]]);
  });

  test("on a phone ends the browser session at the Plan screen, whatever the return says, and hears how Checkout was left", async () => {
    const cancelled = ports("android", { session: { type: "success", url: "sylo://settings/plan?checkout=cancelled" } });
    expect(await openStripe(CHECKOUT, cancelled.ports)).toEqual({ kind: "back", checkout: "cancelled" });
    // Android's session ends on a return that starts with this address: a query on it would end only the return that matches it
    expect(cancelled.calls).toEqual([["session", CHECKOUT, "sylo://settings/plan"]]);
    const paid = ports("ios", { session: { type: "success", url: "sylo-staging://settings/plan?checkout=done" } });
    expect(await openStripe(CHECKOUT, paid.ports)).toEqual({ kind: "back", checkout: "done" });
    const closed = ports("ios", { session: { type: "cancel" } });
    expect(await openStripe(CHECKOUT, closed.ports)).toEqual({ kind: "back", checkout: undefined });
  });

  test("opens nothing that isn't one of Stripe's pages, or that two parsers could read as different hosts, wherever it runs", async () => {
    for (const os of ["web", "ios", "android"]) {
      for (const desktop of [true, false]) {
        const anywhere = ports(os, { desktop });
        for (const { url, why } of REFUSED) {
          expect(await openStripe(url, anywhere.ports), `${JSON.stringify(url)}: ${why}`).toBeUndefined();
        }
        expect(await openStripe("https://evil.example/c/pay", anywhere.ports)).toBeUndefined();
        expect(anywhere.calls).toEqual([]);
      }
    }
  });

  test("hands each way the URL it checked, as the parser writes it, never the response's own string", async () => {
    const given = [...ACCEPTED, ...NORMALIZED.map(({ url }) => url)];
    const opened = [...ACCEPTED, ...NORMALIZED.map((each) => each.opened)];
    const desktop = ports("web", { desktop: true });
    const web = ports("web");
    const ios = ports("ios");
    const android = ports("android");
    for (const url of given) {
      await openStripe(url, desktop.ports);
      await openStripe(url, web.ports);
      await openStripe(url, ios.ports);
      await openStripe(url, android.ports);
    }
    expect(desktop.calls).toEqual(opened.map((page) => ["desktop", page]));
    expect(web.calls).toEqual(opened.map((page) => ["leave", page]));
    expect(ios.calls).toEqual(opened.map((page) => ["session", page, "sylo://settings/plan"]));
    expect(android.calls).toEqual(opened.map((page) => ["session", page, "sylo://settings/plan"]));
  });
});

describe("the way back's checkout member", () => {
  test("is read from the query of the address the app was opened at", () => {
    expect(checkoutOf("sylo://settings/plan?checkout=cancelled")).toBe("cancelled");
    expect(checkoutOf(["sylo://settings/plan?scheme=x", "checkout=done#top"].join("&"))).toBe("done");
    expect(checkoutOf("exp://192.0.2.1:8081/--/settings/plan?checkout=cancelled")).toBe("cancelled");
    expect(checkoutOf("sylo://settings/plan")).toBeUndefined();
    expect(checkoutOf("sylo://settings/plan?checkouts=cancelled")).toBeUndefined();
    expect(checkoutOf("sylo://settings/plan#checkout=cancelled")).toBeUndefined();
  });
});
