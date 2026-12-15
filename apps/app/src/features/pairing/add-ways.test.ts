import { PRODUCTION_APP_HOST, STAGING_APP_HOST, STAGING_DOWNLOAD_PAGE } from "@sylo/protocol/deployments";
import { describe, expect, it } from "vitest";

import { addWays, shownAddress, webAppHost } from "./add-ways";

describe("Add a device's first page", () => {
  it("names this build's own addresses, as a person types them", () => {
    expect(webAppHost("production")).toBe(PRODUCTION_APP_HOST);
    expect(webAppHost("staging")).toBe(STAGING_APP_HOST);
    expect(webAppHost("local")).toBeUndefined();
    expect(shownAddress(STAGING_DOWNLOAD_PAGE)).toBe("link.staging.sylo.im/download");
    expect(shownAddress("https://sylo.im/")).toBe("sylo.im");
    expect(shownAddress("not a url")).toBeUndefined();
  });

  it("says how a phone, a computer, a browser and Chrome each start", () => {
    const ways = addWays({ downloadPage: "https://sylo.im/download", webApp: PRODUCTION_APP_HOST, chrome: true });
    expect(ways.map((way) => way.kind)).toEqual(["phone", "computer", "web", "extension"]);
    expect(ways[1]?.line).toContain("sylo.im/download");
    expect(ways[2]?.line).toContain(PRODUCTION_APP_HOST);
  });

  it("offers Chrome only where the build has Sylo in Chrome, and names no address it doesn't have", () => {
    const ways = addWays({ chrome: false });
    expect(ways.map((way) => way.kind)).toEqual(["phone", "computer", "web"]);
    for (const way of ways) expect(way.line).not.toContain("undefined");
  });
});

describe("Add a device's ways on a pinned install", () => {
  const facts = { downloadPage: "https://example.com/download", webApp: PRODUCTION_APP_HOST, chrome: true };

  it("are the four on an install with no pin, as before", () => {
    expect(addWays(facts).map((way) => way.kind)).toEqual(["phone", "computer", "web", "extension"]);
  });

  it("leave out the browser and Chrome on a pinned install: both sign in at Sylo's own service", () => {
    expect(addWays({ ...facts, pinned: true }).map((way) => way.kind)).toEqual(["phone", "computer"]);
  });
});
