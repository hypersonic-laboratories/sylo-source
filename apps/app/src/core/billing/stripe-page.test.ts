// Which pages the app opens as Stripe's (./stripe-page.ts): what it hands on is the URL it checked, as the parser writes it, and only one whose host
// RFC 3986 (iOS's reading of an address it is handed) reads as the parser does.
import { describe, expect, it } from "vitest";
import { ACCEPTED, NORMALIZED, REFUSED } from "./stripe-page.fixtures.ts";
import { stripePageToOpen } from "./stripe-page.ts";

/** What RFC 3986 does not allow in a URL, which iOS percent-encodes before it reads one. */
const NOT_RFC3986 = /[^\w\-.~:/?#[\]@!$&'()*+,;=%]/gu;

/** RFC 3986's appendix B, as far as the authority: what follows `//`, up to the first `/`, `?` or `#`. */
const AUTHORITY = /^(?:[^:/?#]+:)?\/\/([^/?#]*)/gu;

/** The host RFC 3986 reads in a URL (its appendix B), once that encoding is done: the authority's part after its last `@`, less a port. */
function rfc3986Host(url: string): string | undefined {
  const encoded = url.replace(NOT_RFC3986, (each) => [...new TextEncoder().encode(each)].map((byte) => `%${byte.toString(16).toUpperCase()}`).join(""));
  for (const [, authority = ""] of encoded.matchAll(AUTHORITY)) {
    return authority.slice(authority.lastIndexOf("@") + 1).replace(/:\d*$/u, "");
  }
  return undefined;
}

describe("only Stripe's pages are opened", () => {
  it("opens an ordinary Checkout or portal page exactly as given", () => {
    for (const url of ACCEPTED) {
      expect(stripePageToOpen(url), url).toBe(url);
    }
  });

  it("opens a page whose path, query or fragment the parser writes otherwise as the parser writes it, never as given", () => {
    for (const { url, opened } of NORMALIZED) {
      expect(opened, url).toBe(new URL(url).href);
      expect(opened, url).not.toBe(url);
      expect(stripePageToOpen(url), url).toBe(opened);
    }
  });

  it("refuses a URL two parsers could read as different pages, and anything not an https page on Stripe's Checkout or portal host", () => {
    for (const { url, why } of REFUSED) {
      expect(stripePageToOpen(url), `${JSON.stringify(url)}: ${why}`).toBeUndefined();
    }
  });

  it("hands on only addresses whose host RFC 3986 reads as the parser does, one of Stripe's two", () => {
    for (const url of [...ACCEPTED, ...NORMALIZED.map((each) => each.url)]) {
      const opened = stripePageToOpen(url) ?? "";
      expect(rfc3986Host(opened), url).toBe(new URL(opened).hostname);
      expect(["checkout.stripe.com", "billing.stripe.com"], url).toContain(rfc3986Host(opened));
    }
  });

  it("reads the first refused URL as the two parsers do: Stripe's host to the parser, another to RFC 3986", () => {
    const [first] = REFUSED;
    expect(first?.url).toBe("https://checkout.stripe.com\\@evil.example/c/pay");
    expect(new URL(first?.url ?? "").hostname).toBe("checkout.stripe.com");
    expect(rfc3986Host(first?.url ?? "")).toBe("evil.example");
  });
});
