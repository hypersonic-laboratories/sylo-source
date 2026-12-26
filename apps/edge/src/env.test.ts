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
  offersChats,
  offersDevRoutes,
  offersDriveMine,
  offersGhost,
  offersGuests,
  offersHands,
  offersHandsTo,
  offersPeerRoute,
  readDeployment,
  readStarted,
  refusesPeerRoute,
  reportsToUs,
  requiresHostProof,
  syloJurisdiction,
  syloJurisdictionFor,
  tokensIssuedFrom,
} from "./env.ts";

/** Every predicate of one deployment, with what a standalone server answers where it is not production's answer. */
const PREDICATES = {
  acceptsDevTokens,
  acceptsPlainStore,
  isHome,
  linksBrowsersOnFirstUse,
  needsBackend,
  needsSessionKeys,
  offersChats,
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
      "readStarted",
      "tokensIssuedFrom",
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

  it("offers no chat between two people, as production offers none: only staging and a local edge do", () => {
    for (const deployment of ["production", "standalone", "home", undefined] as const) {
      expect(offersChats(deployment), deployment).toBe(false);
    }
    expect([offersChats("staging"), offersChats("local")]).toEqual([true, true]);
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

describe("the earliest token a deployment's edge takes", () => {
  it("is a standalone server's start, from the time its image gives the edge, to the millisecond", () => {
    expect(tokensIssuedFrom("standalone", { SERVER_STARTED: "1765000000123" })).toBe(1_765_000_000_123);
    expect(tokensIssuedFrom("standalone", { SERVER_STARTED: "0" })).toBe(0);
  });

  it("takes none on a standalone server whose start doesn't read: unset, null as workerd binds it, or not a whole number of milliseconds", () => {
    const unset = null as unknown as string;
    for (const unfit of [undefined, unset, "", "soon", "-1", "1.5", "1e3", " 1", "1 ", "9007199254740992", "10000000000000000"]) {
      expect(tokensIssuedFrom("standalone", { SERVER_STARTED: unfit }), JSON.stringify(unfit)).toBe(Number.POSITIVE_INFINITY);
      expect(readStarted(unfit), JSON.stringify(unfit)).toBeUndefined();
    }
  });

  it("is no time at all on every other deployment, whatever is bound, so a token of any age within its time is taken there as before", () => {
    for (const deployment of ["local", "staging", "production", "home", undefined] as const) {
      for (const bound of [{}, { SERVER_STARTED: String(Date.now()) }, { SERVER_STARTED: "soon" }]) {
        expect(tokensIssuedFrom(deployment, bound), `${deployment} ${JSON.stringify(bound)}`).toBe(0);
      }
    }
  });
});
