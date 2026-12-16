// What each deployment answers in env.ts, a standalone server's beside production's: the same everywhere but its jurisdiction, its error tracker and the
// environment it signs under, which its own configuration names.
import { describe, expect, it } from "vitest";
import {
  acceptsDevTokens,
  acceptsPlainStore,
  cryptoEnvironment,
  type Deployment,
  isHome,
  linksBrowsersOnFirstUse,
  needsBackend,
  needsSessionKeys,
  offersDevRoutes,
  offersDriveMine,
  offersGhost,
  offersGuests,
  offersHands,
  offersHandsTo,
  offersPeerRoute,
  readDeployment,
  refusesPeerRoute,
  reportsToUs,
  requiresHostProof,
  syloJurisdiction,
  syloJurisdictionFor,
} from "./env.ts";

/** Every predicate of one deployment, with what a standalone server answers where it is not production's answer. */
const PREDICATES = {
  acceptsDevTokens,
  acceptsPlainStore,
  isHome,
  linksBrowsersOnFirstUse,
  needsBackend,
  needsSessionKeys,
  offersDevRoutes,
  offersDriveMine,
  offersGhost,
  offersGuests,
  offersHands,
  offersPeerRoute,
  reportsToUs,
  requiresHostProof,
} as const;
const NOT_PRODUCTIONS: Partial<Record<keyof typeof PREDICATES, boolean>> = { reportsToUs: false };

describe("a standalone server's deployment", () => {
  it("is read from SYLO_ENV as `standalone` alone: any other spelling is no deployment", () => {
    expect(readDeployment("standalone")).toBe("standalone");
    for (const other of ["Standalone", "self-hosted", "selfhosted", "standalone ", ""]) {
      expect(readDeployment(other), other).toBeUndefined();
    }
  });

  it("answers every predicate as production does, but sends nothing to our error tracker", () => {
    for (const [name, predicate] of Object.entries(PREDICATES) as [keyof typeof PREDICATES, (deployment: Deployment | undefined) => boolean][]) {
      expect(predicate("standalone"), name).toBe(NOT_PRODUCTIONS[name] ?? predicate("production"));
    }
    expect(reportsToUs("production")).toBe(true);
    for (const deployment of ["local", "staging", "home", undefined] as const) {
      expect(reportsToUs(deployment), deployment).toBe(true);
    }
  });

  it("has an answer here for every function env.ts exports, so a new predicate gets a row before it ships", async () => {
    const answered = [
      ...Object.keys(PREDICATES),
      "readDeployment",
      "syloJurisdiction",
      "syloJurisdictionFor",
      "offersHandsTo",
      "cryptoEnvironment",
      "refusesPeerRoute",
    ];
    const exported = Object.entries(await import("./env.ts"))
      .filter(([, value]) => typeof value === "function")
      .map(([name]) => name);
    expect(exported.sort()).toEqual(answered.sort());
  });

  it("refuses the route between Sylos as production does, and a home goes by its account's own environment", () => {
    expect(refusesPeerRoute({ SYLO_ENV: "standalone" })).toBe(refusesPeerRoute({ SYLO_ENV: "production" }));
    expect(refusesPeerRoute({ SYLO_ENV: "production" })).toBe(true);
    expect(refusesPeerRoute({ SYLO_ENV: "home", HOME_ENVIRONMENT: "production" })).toBe(true);
    expect(refusesPeerRoute({ SYLO_ENV: "home", HOME_ENVIRONMENT: "staging" })).toBe(!offersPeerRoute("staging"));
    expect(refusesPeerRoute({ SYLO_ENV: "home" })).toBe(true);
  });

  it("has no jurisdiction, as workerd has none, and US_SYLOS moves none of its Sylos", () => {
    expect(syloJurisdiction("standalone")).toBeUndefined();
    expect(syloJurisdiction("production")).toBe("us");
    expect(syloJurisdictionFor("standalone", "acct-1.main", "acct-1")).toBeUndefined();
  });

  it("takes device hosts as production does, each with its proof, and follows no home's environment", () => {
    expect(offersHandsTo("standalone", {})).toBe(true);
    expect(offersHandsTo("standalone", { HOME_ENVIRONMENT: "home", STANDALONE_ENVIRONMENT: "staging" })).toBe(true);
    expect(requiresHostProof("standalone")).toBe(true);
  });
});

describe("the environment a standalone server signs under", () => {
  it("is production when STANDALONE_ENVIRONMENT is unset or says production, and staging when it says staging", () => {
    expect(cryptoEnvironment("standalone", {})).toBe("production");
    // workerd binds a variable the server does not set as null; an empty one is as unset.
    expect(cryptoEnvironment("standalone", { STANDALONE_ENVIRONMENT: null })).toBe("production");
    expect(cryptoEnvironment("standalone", { STANDALONE_ENVIRONMENT: "" })).toBe("production");
    expect(cryptoEnvironment("standalone", { STANDALONE_ENVIRONMENT: "production" })).toBe("production");
    expect(cryptoEnvironment("standalone", { STANDALONE_ENVIRONMENT: "staging" })).toBe("staging");
  });

  it("is none for any other value, local among them, so nothing signs or opens", () => {
    for (const other of ["local", "preview", "Production", " production", "home", "standalone"]) {
      expect(cryptoEnvironment("standalone", { STANDALONE_ENVIRONMENT: other }), JSON.stringify(other)).toBeUndefined();
    }
  });

  it("never reads a home's variable, and no other deployment reads its own", () => {
    expect(cryptoEnvironment("standalone", { HOME_ENVIRONMENT: "staging" })).toBe("production");
    expect(cryptoEnvironment("production", { STANDALONE_ENVIRONMENT: "staging" })).toBe("production");
    expect(cryptoEnvironment("local", { STANDALONE_ENVIRONMENT: "production" })).toBe("local");
    expect(cryptoEnvironment("home", { HOME_ENVIRONMENT: "production", STANDALONE_ENVIRONMENT: "staging" })).toBe("production");
    expect(cryptoEnvironment("home", { STANDALONE_ENVIRONMENT: "production" })).toBeUndefined();
    expect(cryptoEnvironment(undefined, { STANDALONE_ENVIRONMENT: "production" })).toBeUndefined();
  });
});
