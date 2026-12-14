// biome-ignore-all lint/style/useNamingConvention: React Native's own names, in its stand-in
// The web billing's page from the iPhone (./open.ts): handed to the default browser as the parser that checked it writes it, through the system's own
// opener, never through a sheet or an authentication session inside the app, and only when it is one of Stripe's pages.
import { beforeEach, describe, expect, test, vi } from "vitest";

const seen = vi.hoisted(() => ({ system: [] as string[], session: [] as string[], sheet: [] as string[], refuses: false }));

vi.mock("expo-web-browser", () => ({
  openAuthSessionAsync: async (url: string) => {
    seen.session.push(url);
    return { type: "cancel" };
  },
  openBrowserAsync: async (url: string) => {
    seen.sheet.push(url);
    return { type: "opened" };
  },
}));
vi.mock("react-native", () => ({
  Platform: { OS: "ios" },
  Linking: {
    openURL: async (url: string) => {
      seen.system.push(url);
      if (seen.refuses) {
        throw new Error("no browser");
      }
      return true;
    },
    canOpenURL: async () => true,
  },
}));

import { filePathOf } from "../../../../test-support/file-path.ts";
import { ACCEPTED, NORMALIZED, REFUSED } from "../stripe-page.fixtures.ts";
import { openWebBilling } from "./open.ts";

const node = Reflect.get(globalThis, "process") as unknown as { getBuiltinModule(id: string): unknown };
const fs = node.getBuiltinModule("node:fs") as { readFileSync(path: string, encoding: "utf8"): string };

/** A Checkout page as the backend hands it back, its own state after a `#`, and the customer portal. */
const CHECKOUT = `https://checkout.stripe.com/c/pay/cs_test_1#${"fid".repeat(4)}`;
const PORTAL = "https://billing.stripe.com/p/session/test_1";

beforeEach(() => {
  seen.system.length = 0;
  seen.session.length = 0;
  seen.sheet.length = 0;
  seen.refuses = false;
});

describe("the web billing's page on the iPhone", () => {
  test("goes to the system's browser, and nowhere inside the app", async () => {
    expect(await openWebBilling(CHECKOUT)).toEqual({ kind: "elsewhere" });
    expect(await openWebBilling(PORTAL)).toEqual({ kind: "elsewhere" });
    expect(seen.system).toEqual([CHECKOUT, PORTAL]);
    expect(seen.session).toEqual([]);
    expect(seen.sheet).toEqual([]);
  });

  test("hands the system the URL it checked, as the parser writes it, never the response's own string", async () => {
    for (const url of ACCEPTED) {
      expect(await openWebBilling(url), url).toEqual({ kind: "elsewhere" });
    }
    for (const { url } of NORMALIZED) {
      expect(await openWebBilling(url), url).toEqual({ kind: "elsewhere" });
    }
    expect(seen.system).toEqual([...ACCEPTED, ...NORMALIZED.map(({ url }) => new URL(url).href)]);
    expect(seen.system).toEqual([...ACCEPTED, ...NORMALIZED.map(({ opened }) => opened)]);
  });

  test("opens nothing that isn't one of Stripe's pages, or that two parsers could read as different hosts", async () => {
    for (const { url, why } of REFUSED) {
      expect(await openWebBilling(url), `${JSON.stringify(url)}: ${why}`).toBeUndefined();
    }
    for (const url of ["https://example.com/pay", "sylo://settings/plan?checkout=done"]) {
      expect(await openWebBilling(url), url).toBeUndefined();
    }
    expect([...seen.system, ...seen.session, ...seen.sheet]).toEqual([]);
  });

  test("says so when the system wouldn't take the page", async () => {
    seen.refuses = true;
    expect(await openWebBilling(CHECKOUT)).toBeUndefined();
    expect(seen.session).toEqual([]);
  });

  test("is written with the system's opener alone: no browser sheet or session of the app's", () => {
    const source = fs.readFileSync(filePathOf(new URL("./open.ts", import.meta.url)), "utf8");
    expect(source).toContain("openSystem(page, ports)");
    expect(source).not.toMatch(/openSystem\(url\b/u);
    expect(source).not.toMatch(/expo-web-browser|openAuthSessionAsync|openBrowserAsync|openPage|openStripe\(/u);
  });
});
