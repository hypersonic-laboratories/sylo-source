// Which pictures a login's site is asked for (./SiteIcon.tsx): the site's own, at its own host, and nothing for what is not a host name.
import { STAGING_EDGE_ORIGIN } from "@sylo/protocol/deployments";
import { describe, expect, it, vi } from "vitest";

const platform = vi.hoisted(() => ({ OS: "android" }));
vi.mock("@/core/config/build-settings", () => ({ buildSettings: () => ({ env: "staging" }) }));
vi.mock("react-native", () => ({ Platform: platform, StyleSheet: { create: (s: unknown) => s, absoluteFill: {} }, View: () => null }));
vi.mock("expo-image", () => ({ Image: () => null }));
vi.mock("@/design", () => ({ useTheme: () => ({}) }));
vi.mock("@/ui", () => ({ LetterDisc: () => null }));

const { iconAddresses, iconHost, iconSources, webIconAddress } = await import("./SiteIcon.tsx");

describe("a login's site icon", () => {
  it("is asked of the site itself: its touch icon first, then its favicon, never an icon service", () => {
    expect(iconAddresses("www.Example.com")).toEqual(["https://example.com/apple-touch-icon.png", "https://example.com/favicon.ico"]);
    expect(iconAddresses("account.example.org")).toEqual(["https://account.example.org/apple-touch-icon.png", "https://account.example.org/favicon.ico"]);
  });

  it("is asked for the favicon alone for a source chip, still of the site itself", () => {
    expect(iconAddresses("www.Example.com", true)).toEqual(["https://example.com/favicon.ico"]);
    expect(iconAddresses("printer.local", true)).toEqual([]);
  });

  it("is asked of nothing that is not a plain host name", () => {
    for (const odd of [
      "",
      "localhost",
      "example.com/login",
      "example.com:8443",
      "192.0.2.1",
      "two words.com",
      "-bad.example.com",
      "http://example.com",
      "netflix.c",
      "printer.local",
      "nas.lan",
      "router.home.arpa",
      "box.internal",
      "app.localhost",
      "site.test",
    ]) {
      expect(iconHost(odd), odd).toBeUndefined();
      expect(iconAddresses(odd)).toEqual([]);
    }
  });
});

describe("a source chip's icon on the web build", () => {
  it("is asked of the edge's own route, by the host alone, and of nothing that is not a public host name", () => {
    const edge = STAGING_EDGE_ORIGIN;
    expect(webIconAddress("www.Example.com", edge)).toBe(`${STAGING_EDGE_ORIGIN}/v1/favicon?host=example.com`);
    for (const odd of ["", "localhost", "192.0.2.1", "nas.local", "example.com/login", "example.com:8443"]) {
      expect(webIconAddress(odd, edge), odd).toBeUndefined();
    }
  });

  it("is what the icon draws on the web: the edge's route for a source chip, nothing for a login, and the site itself on a device", () => {
    platform.OS = "web";
    expect(iconSources("example.com", true)).toEqual([`${STAGING_EDGE_ORIGIN}/v1/favicon?host=example.com`]);
    expect(iconSources("example.com", false)).toEqual([]);
    platform.OS = "android";
    expect(iconSources("example.com", true)).toEqual(["https://example.com/favicon.ico"]);
  });
});
