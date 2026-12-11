import {
  PRODUCTION_APP_HOST,
  PRODUCTION_APP_ORIGIN,
  PRODUCTION_LINK_HOST,
  STAGING_APP_HOST,
  STAGING_APP_ORIGIN,
  STAGING_LINK_HOST,
} from "@sylo/protocol/deployments";
import { getUrlWithReactNavigationConcessions, parseQueryParams } from "expo-router/build/fork/getStateFromPath-forks";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { hasHandedCode, takeHandedCode } from "./handoff.ts";
import { PAIRING_LINK_ROUTE, pairingCodeIn, redirectSystemPath, routeOpened, scanned, webHostFor } from "./link.ts";

const CODE = "K7MPQ9WX4J";
const STAGING_LINK = `https://${STAGING_LINK_HOST}/p#${CODE}`;

function opened(url: string, environment: string): { readonly route: string; readonly handed: string[] } {
  const handed: string[] = [];
  return { route: routeOpened(url, environment, (code) => handed.push(code)), handed };
}

describe("why a link is read before the router sees it", () => {
  it("the router would keep its fragment, the code, in the route's params", () => {
    const { hash } = getUrlWithReactNavigationConcessions(STAGING_LINK);
    expect(parseQueryParams(STAGING_LINK, { name: "p" }, undefined, hash)).toEqual({ "#": CODE });
  });
});

describe("a link the app is opened with", () => {
  it("hands this build's pairing link's code over, and opens /p with nothing after it", () => {
    expect(opened(STAGING_LINK, "staging")).toEqual({ route: PAIRING_LINK_ROUTE, handed: [CODE] });
    expect(PAIRING_LINK_ROUTE).toBe("/p");
  });

  it("reads the fragment as typed text is read: lower case, spaces and hyphens", () => {
    expect(opened(`https://${STAGING_LINK_HOST}/p#k7mpq-9wx4j`, "staging")).toEqual({ route: "/p", handed: [CODE] });
  });

  it("takes another environment's pairing link as no pairing link, and keeps its code from the router", () => {
    expect(opened(`https://link.sylo.im/p#${CODE}`, "staging")).toEqual({ route: "https://link.sylo.im/p", handed: [] });
  });

  it("hands a production build its own pairing link's code, and takes staging's as no pairing link", () => {
    const production = `https://${PRODUCTION_LINK_HOST}/p#${CODE}`;
    expect(opened(production, "production")).toEqual({ route: PAIRING_LINK_ROUTE, handed: [CODE] });
    expect(opened(STAGING_LINK, "production")).toEqual({ route: `https://${STAGING_LINK_HOST}/p`, handed: [] });
    expect(opened(`${PRODUCTION_APP_ORIGIN}/pair#${CODE}`, "production")).toEqual({ route: `${PRODUCTION_APP_ORIGIN}/pair`, handed: [] });
    expect([webHostFor("production"), webHostFor("staging"), webHostFor("local")]).toEqual([PRODUCTION_APP_HOST, STAGING_APP_HOST, undefined]);
  });

  it("takes a link of this host whose code doesn't read as no pairing link either", () => {
    expect(opened(`https://${STAGING_LINK_HOST}/p#K7MPQ9WX4K`, "staging")).toEqual({ route: `https://${STAGING_LINK_HOST}/p`, handed: [] });
    expect(opened(`https://${STAGING_LINK_HOST}/p#K7MPQ9WX4`, "staging")).toEqual({ route: `https://${STAGING_LINK_HOST}/p`, handed: [] });
  });

  it("refuses a link with a port, a query, another path, an upper-case host or no TLS, and keeps their fragments from the router", () => {
    for (const url of [
      `https://${STAGING_LINK_HOST}:443/p#${CODE}`,
      `https://${STAGING_LINK_HOST}/p?x=1#${CODE}`,
      `https://${STAGING_LINK_HOST}/p/#${CODE}`,
      `https://${STAGING_LINK_HOST.replace("link.", "LINK.")}/p#${CODE}`,
      `http://${STAGING_LINK_HOST}/p#${CODE}`,
    ]) {
      expect(opened(url, "staging")).toEqual({ route: url.slice(0, url.indexOf("#")), handed: [] });
    }
  });

  it("opens no web login link, which is a computer's browser's: a phone only refuses it", () => {
    expect(opened(`${STAGING_APP_ORIGIN}/pair#${CODE}`, "staging")).toEqual({ route: `${STAGING_APP_ORIGIN}/pair`, handed: [] });
  });

  it("hands nothing over in a local build, which has no link host", () => {
    expect(opened(STAGING_LINK, "local")).toEqual({ route: `https://${STAGING_LINK_HOST}/p`, handed: [] });
  });

  it("keeps the app's own scheme from carrying a code to a route", () => {
    expect(opened(`sylo://p#${CODE}`, "staging")).toEqual({ route: "sylo://p", handed: [] });
  });

  it("leaves a link with no fragment as it came", () => {
    expect(opened("sylo://connected", "staging")).toEqual({ route: "sylo://connected", handed: [] });
    expect(opened(`https://${STAGING_LINK_HOST}/p`, "staging")).toEqual({ route: `https://${STAGING_LINK_HOST}/p`, handed: [] });
  });
});

describe("the router's hook for the system's links", () => {
  beforeEach(() => {
    vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", "staging");
    takeHandedCode();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    takeHandedCode();
  });

  it("hands the code to the pairing screens in memory, for a launch's link and a later one alike", () => {
    expect(redirectSystemPath({ path: STAGING_LINK, initial: true })).toBe("/p");
    expect(takeHandedCode()).toBe(CODE);
    expect(redirectSystemPath({ path: STAGING_LINK, initial: false })).toBe("/p");
    expect(takeHandedCode()).toBe(CODE);
  });

  it("reads the build's own environment", () => {
    vi.stubEnv("EXPO_PUBLIC_SYLO_ENV", "local");
    expect(redirectSystemPath({ path: STAGING_LINK, initial: true })).toBe(`https://${STAGING_LINK_HOST}/p`);
    expect(hasHandedCode()).toBe(false);
  });
});

describe("a QR the app's own scanner reads", () => {
  function read(text: string, environment = "staging"): { readonly isCode: boolean; readonly handed: string[] } {
    const handed: string[] = [];
    return { isCode: scanned(text, environment, (code) => handed.push(code)), handed };
  }

  it("hands this build's pairing link's code over, as the link handler does", () => {
    expect(read(STAGING_LINK)).toEqual({ isCode: true, handed: [CODE] });
    expect(read(`https://${STAGING_LINK_HOST}/p#k7mpq-9wx4j`)).toEqual({ isCode: true, handed: [CODE] });
    expect(pairingCodeIn(STAGING_LINK, "staging")).toBe(CODE);
  });

  it("refuses another host's link: another environment's, or anyone else's on the same path", () => {
    for (const url of [`https://link.sylo.im/p#${CODE}`, `https://example.com/p#${CODE}`, `https://${STAGING_LINK_HOST}.example.com/p#${CODE}`]) {
      expect(read(url)).toEqual({ isCode: false, handed: [] });
    }
  });

  it("refuses another path on the link host, and the web login link, which only a computer's browser opens", () => {
    for (const url of [
      `https://${STAGING_LINK_HOST}/q#${CODE}`,
      `https://${STAGING_LINK_HOST}/p/#${CODE}`,
      `https://${STAGING_LINK_HOST}/pair#${CODE}`,
      `https://${STAGING_LINK_HOST}/#${CODE}`,
      `${STAGING_APP_ORIGIN}/pair#${CODE}`,
    ]) {
      expect(read(url)).toEqual({ isCode: false, handed: [] });
    }
  });

  it("refuses this host's link with no code, or one whose code doesn't read", () => {
    for (const url of [
      `https://${STAGING_LINK_HOST}/p`,
      `https://${STAGING_LINK_HOST}/p#`,
      `https://${STAGING_LINK_HOST}/p#K7MPQ9WX4K`,
      `https://${STAGING_LINK_HOST}/p#K7MPQ9WX4`,
      `https://${STAGING_LINK_HOST}/p#K7MPQ9WX4JJ`,
    ]) {
      expect(read(url)).toEqual({ isCode: false, handed: [] });
    }
  });

  it("refuses a stray QR: a code on its own, the app's scheme, a network's, a phone number, text, nothing", () => {
    for (const text of [CODE, "K7MPQ-9WX4J", `sylo://p#${CODE}`, "WIFI:S:home;T:WPA;P:example;;", "tel:+15555550100", "Hello", ""]) {
      expect(read(text)).toEqual({ isCode: false, handed: [] });
    }
  });

  it("refuses everything in a local build, which has no link host", () => {
    expect(read(STAGING_LINK, "local")).toEqual({ isCode: false, handed: [] });
    expect(read(STAGING_LINK, "")).toEqual({ isCode: false, handed: [] });
  });

  it("hands the code to the same place a link's goes, where the pairing screens take it once", () => {
    takeHandedCode();
    expect(scanned(STAGING_LINK, "staging")).toBe(true);
    expect(hasHandedCode()).toBe(true);
    expect(takeHandedCode()).toBe(CODE);
    expect(takeHandedCode()).toBeUndefined();
  });
});
