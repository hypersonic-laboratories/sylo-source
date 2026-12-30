// The web app's question to the extension: answered only for the build's app origins and the one request, from the id and name the Sylo app gives.
import { PRODUCTION_APP_ORIGIN, PRODUCTION_KEY_PAGE, STAGING_APP_ORIGIN, STAGING_KEY_PAGE } from "@sylo/protocol/deployments";
import { DEV_APP_ORIGIN, DEV_KEY_PAGE } from "@sylo/protocol/deployments-dev";
import { describe, expect, it, vi } from "vitest";
import { appOrigins, connectableMatches, isAppOrigin, refusedOrigins } from "../src/app-origins.ts";
import { ownAddresses, pairBuild } from "../src/pair-build.ts";
import { answerWhere } from "../src/where.ts";

const ORIGINS = appOrigins({ env: "staging" }, true);
const APP = STAGING_APP_ORIGIN;
const ASK = { v: 1, type: "where" };
const STAGING = pairBuild({ env: "staging", apiUrl: "https://api.staging.example.com" }).endpoints;
const own = async () => ownAddresses(STAGING);
/** What a pairing of the build kept: a link at its own edge, and the account. */
const keptAt = (edge: string) => ({
  get: async () => ({ link: { edge, token: "t", hostId: "h", grant: "g", exp: Date.now() + 86_400_000 }, "pairing.account": "acct" }),
});
const store = keptAt(STAGING.connectUrl);
const app = (machine: unknown, name: unknown) => async (_host: string, message: object) =>
  (message as { type: string }).type === "machine" ? { v: 1, machine } : { v: 1, name };

describe("answerWhere", () => {
  it("answers the id and the name to an app origin", async () => {
    expect(await answerWhere(ASK, APP, { origins: ORIGINS, store, own, ask: app("m1", "Studio") })).toEqual({
      v: 1,
      machine: "m1",
      computer: "Studio",
    });
  });
  it("asks the Sylo app for the account the pairing kept", async () => {
    const ask = vi.fn(app("m1", "Studio"));
    await answerWhere(ASK, APP, { origins: ORIGINS, store, own, ask });
    expect(ask).toHaveBeenCalledWith("im.sylo.machine", { v: 1, type: "machine", account: "acct" });
  });
  it("names no account while the link kept is another build's, and asks the Sylo app nothing of it", async () => {
    const ask = vi.fn(app("m1", "Studio"));
    const other = keptAt(pairBuild({ env: "production" }).endpoints.connectUrl);
    expect(await answerWhere(ASK, APP, { origins: ORIGINS, store: other, own, ask })).toEqual({ v: 1 });
    expect(ask).not.toHaveBeenCalledWith("im.sylo.machine", expect.anything());
    // nor with an account and no link at all
    const lone = { get: async () => ({ "pairing.account": "acct" }) };
    expect(await answerWhere(ASK, APP, { origins: ORIGINS, store: lone, own, ask })).toEqual({ v: 1 });
    expect(ask).not.toHaveBeenCalledWith("im.sylo.machine", expect.anything());
  });
  it("refuses another origin, none, a look-alike, and another environment's app", async () => {
    for (const origin of ["https://evil.example", undefined, `${APP}.evil.example`, APP.replace("https:", "http:"), `${APP}:8443`, PRODUCTION_APP_ORIGIN]) {
      expect(await answerWhere(ASK, origin, { origins: ORIGINS, store, own, ask: app("m1", "S") }), String(origin)).toBeUndefined();
    }
  });
  it("refuses any request but the one", async () => {
    for (const message of [{ v: 1, type: "where", extra: 1 }, { v: 2, type: "where" }, { v: 1, type: "machine" }, "where", null]) {
      expect(await answerWhere(message, APP, { origins: ORIGINS, store, own, ask: app("m1", "S") })).toBeUndefined();
    }
  });
  it("answers no members with no app, and none when not paired", async () => {
    const down = async () => {
      throw new Error("no host");
    };
    expect(await answerWhere(ASK, APP, { origins: ORIGINS, store, own, ask: down })).toEqual({ v: 1 });
    expect(await answerWhere(ASK, APP, { origins: ORIGINS, store: { get: async () => ({}) }, own, ask: app("m1", "S") })).toEqual({ v: 1 });
  });
  it("gives no name beside no id", async () => {
    expect(await answerWhere(ASK, APP, { origins: ORIGINS, store, own, ask: app(undefined, "Studio") })).toEqual({ v: 1 });
  });
});

describe("the app origins of a build", () => {
  it("are each store build's own environment's alone, the hosted dev ones for a staging build, this machine for a local one", () => {
    expect(appOrigins({ env: "staging" }, true)).toEqual([STAGING_APP_ORIGIN]);
    expect(appOrigins({ env: "production" }, true)).toEqual([PRODUCTION_APP_ORIGIN]);
    expect(appOrigins({ env: "production" })).toEqual([PRODUCTION_APP_ORIGIN]);
    expect(appOrigins({ env: "staging" })).toContain(DEV_APP_ORIGIN);
    expect(appOrigins({ env: "local" })).toEqual(["http://localhost", "http://127.0.0.1"]);
    expect(connectableMatches(["https://app.sylo.im"])).toEqual(["https://app.sylo.im/*"]);
  });
  // Each environment has its own store item, so a store build pairs with one environment and answers no other's web app.
  it("never let one environment's store build answer the other's web app", () => {
    expect(isAppOrigin(PRODUCTION_APP_ORIGIN, appOrigins({ env: "staging" }, true))).toBe(false);
    expect(isAppOrigin(STAGING_APP_ORIGIN, appOrigins({ env: "production" }, true))).toBe(false);
    expect(connectableMatches(appOrigins({ env: "staging" }, true))).toEqual([`${STAGING_APP_ORIGIN}/*`]);
  });
  it("take any port on this machine and no other", () => {
    const local = appOrigins({ env: "local" });
    expect(isAppOrigin("http://localhost:8081", local)).toBe(true);
    expect(isAppOrigin("https://localhost:8081", local)).toBe(false);
    expect(isAppOrigin("http://localhost.evil.example", local)).toBe(false);
  });
});

// The browser-box spec, change `no-sylo-origins`: the app and key page origins every build's tabs never load, and those of the deployment it was built for.
describe("the app and key page origins a build refuses", () => {
  const six = [PRODUCTION_APP_ORIGIN, PRODUCTION_KEY_PAGE, STAGING_APP_ORIGIN, STAGING_KEY_PAGE, DEV_APP_ORIGIN, DEV_KEY_PAGE];

  it("are production's, staging's and dev's in every build, store or not", () => {
    for (const [env, inStore] of [
      ["production", false],
      ["production", true],
      ["staging", false],
      ["staging", true],
      ["local", false],
    ] as const) {
      expect(refusedOrigins({ env }, inStore), `${env} ${inStore}`).toEqual(expect.arrayContaining(six));
    }
    expect(refusedOrigins({ env: "production" })).toEqual(six);
  });

  it("add each app origin the build answers and that deployment's key page, and nothing on this machine", () => {
    const staging = refusedOrigins({ env: "staging" });
    for (const origin of appOrigins({ env: "staging" })) {
      expect(staging).toContain(origin);
    }
    expect(staging).toEqual([...six, "https://app.jack.sylo.im", "https://keys.jack.sylo.im"]);
    expect(refusedOrigins({ env: "local" })).toEqual(six);
  });
});
