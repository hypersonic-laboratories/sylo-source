// Which link host a build's QR names: the environment's own (the pairing code spec, rule 8), another one when the build says so, none for a local build.
import { PRODUCTION_BACKEND, PRODUCTION_EDGE_CONNECT, PRODUCTION_LINK_HOST, STAGING_LINK_HOST } from "@sylo/protocol/deployments";
import { describe, expect, it } from "vitest";
import { pairBuild } from "../src/pair-build.ts";

describe("the link host of a build", () => {
  it("is the environment's own on a staging build given only its backend, which is how the self-updating folder is built", () => {
    expect(pairBuild({ env: "staging", apiUrl: "https://backend.example" }).linkHost).toBe(STAGING_LINK_HOST);
  });

  it("is the one the build names, when it names one", () => {
    expect(pairBuild({ env: "staging", apiUrl: "https://backend.example", linkHost: "link.example.test" }).linkHost).toBe("link.example.test");
    expect(pairBuild({ env: "local", linkHost: "link.example.test" }).linkHost).toBe("link.example.test");
  });

  it("is production's on a production build, which pairs with production's edge and backend and takes no dev token", () => {
    const build = pairBuild({ env: "production" });
    expect(build.linkHost).toBe(PRODUCTION_LINK_HOST);
    expect(build.endpoints).toMatchObject({ env: "production", connectUrl: PRODUCTION_EDGE_CONNECT, apiOrigin: PRODUCTION_BACKEND, acceptsDevTokens: false });
  });

  it("is none on a local build, which shows its code alone", () => {
    expect(pairBuild({ env: "local" }).linkHost).toBeUndefined();
  });
});
