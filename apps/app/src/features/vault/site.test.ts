import { describe, expect, test } from "vitest";

import { SITE_SHOWN_MAX, siteIsLong, siteOwner, siteTrimmed } from "./site";

describe("a long site address", () => {
  test("one that fits is shown as it is", () => {
    expect(siteTrimmed("netflix.com")).toBe("netflix.com");
    expect(siteIsLong("netflix.com")).toBe(false);
  });

  test("a long lookalike is trimmed in the middle, so its end is always shown", () => {
    const phish = "paypal.com.account-security.verify-login.example.io";
    const shown = siteTrimmed(phish);
    expect(shown.length).toBeLessThanOrEqual(SITE_SHOWN_MAX);
    expect(shown.endsWith("verify-login.example.io")).toBe(true);
    expect(shown.startsWith("paypal.com")).toBe(true);
    expect(shown).toContain("…");
    expect(siteIsLong(phish)).toBe(true);
  });

  test("the part that says who owns it is named plainly", () => {
    expect(siteOwner("paypal.com.account-security.verify-login.example.io")).toBe("example.io");
    expect(siteOwner("login.accounts.example.co.uk")).toBe("example.co.uk");
    expect(siteOwner("https://a.b.example.com/path?x=1")).toBe("example.com");
    expect(siteOwner("netflix.com")).toBe("netflix.com");
  });
});
