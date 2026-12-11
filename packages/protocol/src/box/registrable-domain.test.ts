// A host's registrable domain, the one reading the edge names a purchase's merchant by and the person's own Chrome holds a merchant to before it types a
// card (browser-box spec, rule 186): a tenant of a shared host is its own domain, a public suffix is none, and a name that is no public one is none.
import { describe, expect, it } from "vitest";
import { isPublicName, isSiteHost, registrableDomain, siteOfHost } from "./registrable-domain.ts";

describe("the registrable domain", () => {
  it("holds across multi-part suffixes and shared hosts", () => {
    expect(registrableDomain("alice.blogspot.co.uk")).toBe("alice.blogspot.co.uk");
    expect(registrableDomain("bob.blogspot.com.au")).toBe("bob.blogspot.com.au");
    for (const shared of [
      "blogspot.com",
      "myshopify.com",
      "tumblr.com",
      "azurewebsites.net",
      "appspot.com",
      "wixsite.com",
      "ngrok-free.app",
      "trycloudflare.com",
      "duckdns.org",
      "eu.org",
      "me.uk",
      "github.io",
      "pages.dev",
      "notion.site",
    ]) {
      expect(registrableDomain(`alice.${shared}`), shared).toBe(`alice.${shared}`);
      expect(registrableDomain(`www.alice.${shared}`), shared).toBe(`alice.${shared}`);
      expect(registrableDomain(shared), shared).toBeUndefined();
    }
    expect(registrableDomain("amazonaws.com")).toBeUndefined();
    expect(registrableDomain("a.b.example.co.uk")).toBe("example.co.uk");
    expect(registrableDomain("a.b.example.com")).toBe("example.com");
    expect(registrableDomain("co.uk")).toBeUndefined();
    expect(registrableDomain("localhost")).toBeUndefined();
    expect(registrableDomain("127.0.0.1")).toBeUndefined();
  });

  it("is none for a suffix, so a suffix is never a merchant", () => {
    for (const suffix of ["com", "co.uk", "appspot.com", "github.io", "herokuapp.com", "myshopify.com"]) {
      expect(registrableDomain(suffix), suffix).toBeUndefined();
    }
  });

  it("knows a public name", () => {
    expect(isPublicName("www.example.com")).toBe(true);
    expect(isPublicName("xn--bcher-kva.example")).toBe(true);
    for (const host of [
      "",
      "localhost",
      "a",
      "1.2.3.4",
      "a..b.com",
      "-a.com",
      "a-.com",
      "a_b.com",
      "[::1]",
      "x.local",
      `${"a".repeat(64)}.com`,
      `${"a.".repeat(130)}com`,
    ]) {
      expect(isPublicName(host), host).toBe(false);
    }
  });
});

describe("the site of a host", () => {
  it("is a shared host's own address, and a tenant's own host under it", () => {
    expect(siteOfHost("substack.com")).toBe("substack.com");
    expect(siteOfHost("www.substack.com")).toBe("substack.com");
    expect(siteOfHost("x.substack.com")).toBe("x.substack.com");
    expect(siteOfHost("www.x.substack.com")).toBe("x.substack.com");
    expect(siteOfHost("substack.com")).not.toBe(siteOfHost("x.substack.com"));
    expect(siteOfHost("github.io")).toBe("github.io");
  });

  it("is the registrable domain for every other host (the default-mode twin)", () => {
    for (const host of ["www.example.com", "a.b.example.co.uk", "example.com", "co.uk", "localhost", "127.0.0.1", "com"]) {
      expect(siteOfHost(host), host).toBe(registrableDomain(host));
    }
    expect(siteOfHost("a.b.example.co.uk")).toBe("example.co.uk");
    expect(siteOfHost("co.uk")).toBeUndefined();
    expect(siteOfHost("127.0.0.1")).toBeUndefined();
  });
});

describe("a host that is a site's own host", () => {
  it("is the site and its www., either named with or without it, and nothing under it", () => {
    expect(isSiteHost("example.com", "example.com")).toBe(true);
    expect(isSiteHost("www.example.com", "example.com")).toBe(true);
    expect(isSiteHost("WWW.Example.com", "example.com")).toBe(true);
    expect(isSiteHost("example.com", "www.example.com")).toBe(true);
    expect(isSiteHost("www.example.com", "www.example.com")).toBe(true);
    expect(isSiteHost("substack.com", "substack.com")).toBe(true);
    expect(isSiteHost("www.substack.com", "substack.com")).toBe(true);
  });

  it("is not a sub-domain, a tenant of a shared host, a look-alike, a doubled www., or nothing", () => {
    expect(isSiteHost("accounts.example.com", "example.com")).toBe(false);
    expect(isSiteHost("www.www.example.com", "www.example.com")).toBe(false);
    expect(isSiteHost("www.www.example.com", "example.com")).toBe(false);
    expect(isSiteHost("someone.substack.com", "substack.com")).toBe(false);
    expect(isSiteHost("substack.com", "someone.substack.com")).toBe(false);
    expect(isSiteHost("example.com.evil.test", "example.com")).toBe(false);
    expect(isSiteHost("example.com", "example.org")).toBe(false);
    expect(isSiteHost("", "")).toBe(false);
  });
});
