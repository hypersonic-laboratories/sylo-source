import { describe, expect, it } from "vitest";

import { type OfferFacts, offerJoin, readPlatformFacts, SHARED_GRANT_MS } from "./offer.ts";

const NOW = 1_700_000_000_000;
const OFFERED: OfferFacts = {
  web: true,
  companionExp: NOW + 30 * 24 * 60 * 60 * 1000,
  now: NOW,
  platformAuthenticator: true,
  prf: true,
  keyState: "empty",
};

describe("offerJoin", () => {
  it("offers a computer that keeps its login, verifies the person and has a PRF or does not say", () => {
    expect(offerJoin(OFFERED)).toBe(true);
    expect(offerJoin({ ...OFFERED, prf: undefined })).toBe(true);
  });

  // not_offered_without_prf
  it("offers nothing without a platform authenticator, with a PRF that is said to be absent, or on a shared computer's login", () => {
    expect(offerJoin({ ...OFFERED, platformAuthenticator: false })).toBe(false);
    expect(offerJoin({ ...OFFERED, prf: false })).toBe(false);
    expect(offerJoin({ ...OFFERED, companionExp: NOW + SHARED_GRANT_MS })).toBe(false);
    expect(offerJoin({ ...OFFERED, companionExp: NOW + SHARED_GRANT_MS + 1 })).toBe(true);
    expect(offerJoin({ ...OFFERED, companionExp: undefined })).toBe(false);
  });

  it("offers nothing off the web build, before the key page answers, or once a device is there", () => {
    expect(offerJoin({ ...OFFERED, web: false })).toBe(false);
    for (const keyState of [undefined, "joining", "locked", "unlocked"] as const) {
      expect(offerJoin({ ...OFFERED, keyState })).toBe(false);
    }
  });
});

describe("readPlatformFacts", () => {
  it("reads the authenticator and the PRF capability the browser reports", async () => {
    expect(
      await readPlatformFacts({
        isUserVerifyingPlatformAuthenticatorAvailable: async () => true,
        getClientCapabilities: async () => ({ "extension:prf": true }),
      }),
    ).toEqual({ platformAuthenticator: true, prf: true });
    expect(await readPlatformFacts({ isUserVerifyingPlatformAuthenticatorAvailable: async () => true })).toEqual({
      platformAuthenticator: true,
      prf: undefined,
    });
    expect(
      await readPlatformFacts({
        isUserVerifyingPlatformAuthenticatorAvailable: async () => true,
        getClientCapabilities: async () => ({ "extension:prf": false }),
      }),
    ).toEqual({ platformAuthenticator: true, prf: false });
  });

  it("takes a browser that cannot be asked, or fails when asked, as no authenticator and no word on the PRF", async () => {
    expect(await readPlatformFacts(undefined)).toEqual({ platformAuthenticator: false, prf: undefined });
    expect(
      await readPlatformFacts({
        isUserVerifyingPlatformAuthenticatorAvailable: async () => {
          throw new Error("denied");
        },
        getClientCapabilities: async () => {
          throw new Error("denied");
        },
      }),
    ).toEqual({ platformAuthenticator: false, prf: undefined });
  });
});
