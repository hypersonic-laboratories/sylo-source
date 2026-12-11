import { describe, expect, it } from "vitest";

import { punycode, siteOf } from "./host";

describe("punycode", () => {
  it("encodes the labels of RFC 3492 and of real names", () => {
    expect(punycode("münchen")).toBe("mnchen-3ya");
    expect(punycode("bücher")).toBe("bcher-kva");
    expect(punycode("аррӏе")).toBe("80ak6aa92e");
    expect(punycode("日本語")).toBe("wgv71a119e");
    expect(punycode("abc")).toBe("abc-");
  });
});

describe("the site of a source", () => {
  it("is the host of the stored address, lower case, with the port, path and query gone", () => {
    expect(siteOf("https://www.Example.com:8443/a/b?c=d#e")).toBe("example.com");
    expect(siteOf("https://www.nhs.uk/a")).toBe(siteOf("https://nhs.uk/b"));
    expect(siteOf("http://news.example.org/")).toBe("news.example.org");
  });

  it("shows an international name in its ASCII form, so a look-alike letter is seen", () => {
    expect(siteOf("https://аррӏе.com/")).toBe("xn--80ak6aa92e.com");
    expect(siteOf("https://münchen.example/")).toBe("xn--mnchen-3ya.example");
  });

  it("is null for an address that is not http or https, or has no host", () => {
    expect(siteOf("javascript:alert(1)")).toBeNull();
    expect(siteOf("mailto:a@example.com")).toBeNull();
    expect(siteOf("https://")).toBeNull();
    expect(siteOf("not an address")).toBeNull();
  });

  it("never reads the label a source was given: a host that looks like another site stays its own", () => {
    expect(siteOf("https://example.com.evil.example/login")).toBe("example.com.evil.example");
  });
});
