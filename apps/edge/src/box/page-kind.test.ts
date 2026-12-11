// The kind of page a sign-in errand reads, by content. Pure; the reserved example domains only.

import type { Observation, ObservedNode } from "@sylo/protocol/box/observation";
import { describe, expect, it } from "vitest";
import { atProviderHost, pageKind, siteOf } from "./page-kind.ts";

const node = (role: ObservedNode["role"], name: string, ref?: string, states: ObservedNode["states"] = []): ObservedNode => ({
  depth: 0,
  role,
  name,
  ...(ref === undefined ? {} : { ref }),
  states,
});
const page = (url: string, nodes: readonly ObservedNode[]): Observation => ({ title: "t", url, tabs: [], nodes, more: 0 });
const rows = [node("link", "Max me@example.com", "e1"), node("button", "Use another account", "e9")];
const Return = "redirect_uri=https%3A%2F%2Fwww.example.com%2Fcb";

describe("page kind by content (G1b)", () => {
  it("account rows are a chooser whatever the path", () => {
    for (const path of ["/signin/oauth/id", "/o/oauth2/auth/oauthchooseaccount", "/v3/signin/accountchooser"]) {
      expect(pageKind(page(`https://accounts.google.com${path}?client_id=1&response_type=code&${Return}`, rows), "example.com")).toBe("chooser");
    }
  });

  it("an identifier page is identifier, a password page password", () => {
    const url = `https://accounts.google.com/v3/signin/identifier?client_id=1&${Return}`;
    expect(pageKind(page(url, [node("textbox", "Email or phone", "e1", ["fills-username"])]), "example.com")).toBe("identifier");
    expect(pageKind(page(url, [node("textbox", "Password", "e1", ["fills-password"])]), "example.com")).toBe("password");
  });

  it("a chooser with no rows yet is loading, with no field of its own taken for a sign-in", () => {
    const url = `https://accounts.google.com/v3/signin/accountchooser?client_id=1&${Return}`;
    expect(pageKind(page(url, [node("text", "Loading")]), "example.com")).toBe("loading");
    expect(pageKind(page(url, [node("textbox", "Email or phone", "e1", ["fills-username"])]), "example.com")).toBe("loading");
    expect(pageKind(page(url, []), "example.com")).toBe("loading");
  });

  it("a Continue control with no list of accounts is consent, and a consent page that names its account is no chooser", () => {
    const url = `https://accounts.google.com/signin/oauth/v3/consent?client_id=1&${Return}`;
    expect(pageKind(page(url, [node("button", "Continue", "e1")]), "example.com")).toBe("consent");
    expect(pageKind(page(url, [node("button", "Signed in as sam@example.net", "e1"), node("button", "Continue", "e2")]), "example.com")).toBe("consent");
  });

  it("two or more account rows are a chooser even beside a Continue control", () => {
    const url = `https://accounts.google.com/signin/oauth/v3/consent?client_id=1&${Return}`;
    const two = [node("link", "Max me@example.com", "e1"), node("link", "Sam sam@example.net", "e2"), node("button", "Continue", "e3")];
    expect(pageKind(page(url, two), "example.com")).toBe("chooser");
  });

  it("only a sign-in host of Google, Apple or Microsoft is a provider's page: another site's /oauth/authorize page is not", () => {
    const authorize = "https://www.example.net/oauth/authorize?client_id=1&response_type=code";
    expect(pageKind(page(authorize, [node("button", "Continue", "e1")]), "example.com")).toBe("other");
    expect(pageKind(page(authorize, [node("button", "Continue", "e1")]), "example.net")).toBe("site_other");
    expect(atProviderHost(authorize)).toBe(false);
    expect(atProviderHost("https://accounts.google.com/o/oauth2/v2/auth")).toBe(true);
  });

  it("the errand's own page is read by its fields, words and controls; another site's page is other", () => {
    const site = "https://www.example.com/login";
    expect(pageKind(page(site, [node("textbox", "Email", "e1", ["fills-username"])]), "example.com")).toBe("site_fields");
    expect(pageKind(page(site, [node("text", "We sent you a sign-in link")]), "example.com")).toBe("site_link_sent");
    expect(pageKind(page(site, [node("link", "Log out", "e1")]), "example.com")).toBe("site_signed_in_cues");
    expect(pageKind(page(site, [node("link", "Log in", "e1")]), "example.com")).toBe("site_entry");
    expect(pageKind(page(site, [node("text", "Hello")]), "example.com")).toBe("site_other");
    expect(pageKind(page("https://www.example.net/", [node("text", "Hello")]), "example.com")).toBe("other");
  });

  it("a check for people is check, and an empty or blank page loading", () => {
    expect(pageKind(page("https://www.example.com/", [node("text", "x")]), "example.com", { standing: "check" })).toBe("check");
    expect(pageKind(page("https://www.example.com/", [node("text", "x")]), "example.com", { standing: "blank" })).toBe("loading");
  });
});

describe("the site of an address", () => {
  it("is the registrable domain, the shared host's own address, or a tenant's own host", () => {
    expect(siteOf("https://www.example.com/login")).toBe("example.com");
    expect(siteOf("https://a.b.example.co.uk/x")).toBe("example.co.uk");
    expect(siteOf("https://substack.com/sign-in")).toBe("substack.com");
    expect(siteOf("https://www.substack.com/sign-in")).toBe("substack.com");
    expect(siteOf("https://someone.substack.com/sign-in")).toBe("someone.substack.com");
    expect(siteOf("http://localhost:3000/login")).toBe("localhost");
    expect(siteOf("nonsense")).toBeUndefined();
  });
});
