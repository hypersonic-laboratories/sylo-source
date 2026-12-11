import { describe, expect, it, test } from "vitest";
import { byItselfChoice } from "./signin-by-itself.ts";
import { coversHost, hostOfOrigin, type LookAtInput, type LookMatch, type LookRow, lookAt, nearOf } from "./vault-look.ts";

const ORIGIN = "https://login.example.com";
const TOP = "https://www.example.com";

/** The core's `loginMatch` as a stand-in: an origin the row names is exact, an allowed row takes any origin of the domain, another of the domain is a sibling. */
function match(row: LookRow, origin: string): LookMatch {
  if (row.origins.includes(origin)) {
    return "exact";
  }
  const same = row.origins.some((other) => domainOf(other) === domainOf(origin));
  if (!same) {
    return "none";
  }
  return row.allow === "site" ? "site" : "sibling";
}

function domainOf(origin: string): string | undefined {
  const parts = hostOfOrigin(origin).split(".");
  return parts.length < 2 ? undefined : parts.slice(-2).join(".");
}

const base: LookAtInput = {
  logins: [],
  seeds: [],
  neverFill: [],
  field: "password",
  origin: ORIGIN,
  top: ORIGIN,
  match,
  domainOf,
};

describe("lookAt", () => {
  it("finds the logins that take the origin in, exact or by allowance, never a sibling, and counts one with no password", () => {
    const look = lookAt({
      ...base,
      logins: [
        { id: "a", origins: [ORIGIN], hasPassword: true },
        { id: "b", origins: ["https://www.example.com"], allow: "site", hasPassword: true },
        { id: "c", origins: ["https://www.example.com"], hasPassword: true },
        { id: "d", origins: [ORIGIN], hasPassword: false },
        { id: "e", origins: ["https://other.example"], hasPassword: true },
      ],
    });
    expect(look.found.map(({ id, hasPassword }) => [id, hasPassword])).toEqual([
      ["a", true],
      ["b", true],
      ["d", false],
    ]);
    expect(look).toMatchObject({ neverFilled: false, domain: "example.com", topDomain: "example.com" });
  });

  it("looks among the seeds for a code's field, which have no password to hold", () => {
    const look = lookAt({ ...base, field: "code", logins: [{ id: "a", origins: [ORIGIN], hasPassword: true }], seeds: [{ id: "s", origins: [ORIGIN] }] });
    expect(look.found).toEqual([{ id: "s", origins: [ORIGIN], near: "exact" }]);
  });

  it("finds nothing and says so when the frame's origin or the page's is never filled: the person's site covers its subdomains", () => {
    const logins = [{ id: "a", origins: [ORIGIN], hasPassword: true }];
    expect(lookAt({ ...base, logins, neverFill: ["example.com"] })).toMatchObject({ neverFilled: true, found: [] });
    expect(lookAt({ ...base, logins, neverFill: ["www.example.com"], top: TOP })).toMatchObject({ neverFilled: true, found: [] });
    expect(lookAt({ ...base, logins, neverFill: ["login.example.com.evil"] })).toMatchObject({ neverFilled: false });
  });

  it("covers a host that is the listed site or ends with it after a dot, and reads a port off an origin", () => {
    expect(coversHost("example.com", "example.com")).toBe(true);
    expect(coversHost("example.com", "a.example.com")).toBe(true);
    expect(coversHost("example.com", "notexample.com")).toBe(false);
    expect(hostOfOrigin("https://login.example.com:8443")).toBe("login.example.com");
  });

  it("is what the choice reads: one exact login answers, the newest of two does, a frame on another site's page does not", () => {
    const request = { state: "open", expires: 2_000_000_000_000, runId: "run", origin: ORIGIN };
    const answered = (logins: LookRow[], top = ORIGIN) =>
      byItselfChoice({
        request,
        now: 1_999_999_000_000,
        look: () => lookAt({ ...base, logins, top }),
      });
    const one = { id: "a", origins: [ORIGIN], hasPassword: true };
    expect(answered([one])).toBe("a");
    expect(
      answered([
        { ...one, at: 1 },
        { id: "b", origins: [ORIGIN], hasPassword: true, at: 2 },
      ]),
    ).toBe("b");
    expect(answered([one, { id: "b", origins: [ORIGIN], hasPassword: false }])).toBe("a");
    expect(answered([one], "https://elsewhere.org")).toEqual({ final: true, why: "other_site_frame" });
  });
});

describe("nearOf (change signin-exact-first)", () => {
  test.each([
    ["https://example.com", "https://example.com", "exact", "exact"],
    ["https://www.example.com", "https://example.com", "site", "www"],
    ["https://example.com", "https://www.example.com", "site", "www"],
    ["https://www2.example.com", "https://example.com", "site", "site"],
    ["https://example.com", "https://www2.example.com", "site", "site"],
    ["https://wwwexample.com", "https://example.com", "site", "site"],
    ["https://www.www.example.com", "https://example.com", "site", "site"],
    ["https://www.example.com:8443", "https://example.com", "site", "site"],
    ["https://www.example.com:8443", "https://example.com:8443", "site", "www"],
    ["https://login.example.com", "https://example.com", "site", "site"],
    ["https://login.example.com", "https://example.com", "sibling", undefined],
    ["https://login.example.com", "https://example.com", "none", undefined],
  ] as const)("%s at %s, %s to the core, is %s", (saved, origin, word, near) => {
    expect(nearOf([saved], origin, word)).toBe(near);
  });

  test("any of a login's origins on the page's port can make it www", () => {
    expect(nearOf(["https://login.example.com", "https://www.example.com"], "https://example.com", "site")).toBe("www");
    expect(nearOf(["https://login.example.com", "https://www.example.com:8443"], "https://example.com", "site")).toBe("site");
  });
});

describe("lookAt carries how near each is and whether the frame and the page are one login site", () => {
  // The core as of change login-site-shared-hosts, in small: every page of a login site on the same port is `site`; under zendesk.com each customer's host
  // (with one leading `www.` dropped) is a site of its own.
  const siteOf = (origin: string): string | undefined => {
    const host = hostOfOrigin(origin);
    if (host === "zendesk.com" || host.endsWith(".zendesk.com")) {
      return host.startsWith("www.") ? host.slice("www.".length) : host;
    }
    return domainOf(origin);
  };
  const portOf = (origin: string): string | undefined => origin.slice("https://".length).split(":")[1];
  const core = (row: LookRow, origin: string): LookMatch => {
    if (row.origins.includes(origin)) {
      return "exact";
    }
    const same = row.origins.filter((each) => siteOf(each) !== undefined && siteOf(each) === siteOf(origin));
    if (same.some((each) => portOf(each) === portOf(origin))) {
      return "site";
    }
    return same.length > 0 ? "sibling" : "none";
  };

  test("near per candidate, and never a sibling", () => {
    const look = lookAt({
      ...base,
      match: core,
      origin: "https://example.com",
      top: "https://example.com",
      logins: [
        { id: "exact", origins: ["https://example.com"], hasPassword: true },
        { id: "www", origins: ["https://www.example.com"], hasPassword: true },
        { id: "site", origins: ["https://work.example.com"], hasPassword: true },
        { id: "sibling", origins: ["https://work.example.com:8443"], hasPassword: true },
      ],
    });
    expect(look.found.map(({ id, near }) => [id, near])).toEqual([
      ["exact", "exact"],
      ["www", "www"],
      ["site", "site"],
    ]);
    expect(look.sameSite).toBe(true);
  });

  test("sameSite is the page's origin, as a login's only origin, taking in the frame's as anything but none", () => {
    const look = (origin: string, top: string) => lookAt({ ...base, match: core, origin, top }).sameSite;
    expect(look("https://login.example.com", "https://www.example.com")).toBe(true);
    expect(look("https://login.example.com:8443", "https://www.example.com")).toBe(true);
    expect(look("https://login.example.com", "https://elsewhere.org")).toBe(false);
    expect(look("https://acme.zendesk.com", "https://acme.zendesk.com")).toBe(true);
    expect(look("https://acme.zendesk.com", "https://www.acme.zendesk.com")).toBe(true);
    // one registrable domain, two customers' hosts on a shared host: two sites
    expect(look("https://acme.zendesk.com", "https://other.zendesk.com")).toBe(false);
  });

  test("a tenant's login is no candidate on another tenant's host, and its form on another tenant's page is not answered", () => {
    const logins = [{ id: "acme", origins: ["https://acme.zendesk.com"], hasPassword: true }];
    const other = lookAt({ ...base, match: core, logins, origin: "https://other.zendesk.com", top: "https://other.zendesk.com" });
    expect(other.found).toEqual([]);
    const framed = lookAt({ ...base, match: core, logins, origin: "https://acme.zendesk.com", top: "https://other.zendesk.com" });
    expect(framed.found.map((each) => each.id)).toEqual(["acme"]);
    expect(framed.domain).toBe(framed.topDomain);
    const answered = byItselfChoice({
      request: { state: "open", expires: 2_000_000_000_000, runId: "run", origin: "https://acme.zendesk.com" },
      now: 1_999_999_000_000,
      look: () => framed,
    });
    expect(answered).toEqual({ final: true, why: "other_site_frame" });
  });
});
