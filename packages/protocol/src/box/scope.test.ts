import { describe, expect, test } from "vitest";
import { SUFFIX_LIST_VERSION } from "./public-suffixes.ts";
import { scopeOf } from "./scope.ts";

describe("a site's registrable domain", () => {
  test("a plain name is its name with one label before the suffix, whatever the host before it", () => {
    expect(scopeOf("www.example.com")).toBe("example.com");
    expect(scopeOf("Example.COM.")).toBe("example.com");
    expect(scopeOf("a.b.c.example.org")).toBe("example.org");
    expect(scopeOf("example.invalid")).toBe("example.invalid");
  });

  test("a country code's second level is part of the suffix: example.co.uk, never co.uk", () => {
    expect(scopeOf("shop.example.co.uk")).toBe("example.co.uk");
    expect(scopeOf("example.co.uk")).toBe("example.co.uk");
    expect(scopeOf("co.uk")).toBeUndefined();
    expect(scopeOf("example.co")).toBe("example.co");
    expect(scopeOf("www.example.com.au")).toBe("example.com.au");
  });

  test("a platform's suffix from the private section makes the person's own name the scope, never the platform", () => {
    expect(scopeOf("alice.github.io")).toBe("alice.github.io");
    expect(scopeOf("docs.alice.github.io")).toBe("alice.github.io");
    expect(scopeOf("github.io")).toBeUndefined();
    expect(scopeOf("my-app.vercel.app")).toBe("my-app.vercel.app");
    expect(scopeOf("preview.my-app.vercel.app")).toBe("my-app.vercel.app");
    expect(scopeOf("vercel.app")).toBeUndefined();
    expect(scopeOf("shop.pages.dev")).toBe("shop.pages.dev");
    expect(scopeOf("a.herokuapp.com")).toBe("a.herokuapp.com");
  });

  test("wildcard and exception rules are read: *.ck has no registrable name of one label, www.ck is an exception", () => {
    expect(scopeOf("a.b.ck")).toBe("a.b.ck");
    expect(scopeOf("b.ck")).toBeUndefined();
    expect(scopeOf("www.ck")).toBe("www.ck");
    expect(scopeOf("sub.www.ck")).toBe("www.ck");
  });

  test("an address, localhost, one label, a name that is not a host and a name too long have no scope", () => {
    expect(scopeOf("localhost")).toBeUndefined();
    expect(scopeOf("com")).toBeUndefined();
    expect(scopeOf("10.0.0.1")).toBeUndefined();
    expect(scopeOf("192.0.2.7")).toBeUndefined();
    expect(scopeOf("[::1]")).toBeUndefined();
    expect(scopeOf("exa mple.com")).toBeUndefined();
    expect(scopeOf("bücher.example")).toBeUndefined();
    expect(scopeOf("-bad.example.com")).toBeUndefined();
    expect(scopeOf(`${"a".repeat(60)}.${"b".repeat(60)}.${"c".repeat(60)}.${"d".repeat(60)}.${"e".repeat(60)}.com`)).toBeUndefined();
  });

  test("the snapshot is a dated copy of the list", () => {
    expect(SUFFIX_LIST_VERSION).toMatch(/^\d{4}-\d{2}-\d{2}/);
  });
});
