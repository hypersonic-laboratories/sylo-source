// The test backends' edition switch: which edition `API_TEST_EDITION` names, how each is made from a backend's options, and that a run never
// quietly makes another edition than the one named, the commercial module failing to load (as where its folder is absent) among the cases.
import { describe, expect, it } from "vitest";
import { OPEN_SEND_LIMITS, OpenSendCounts } from "../auth/open-send-limits.ts";
import { PAIRING_LIMITS, PairingCounts } from "../v1/limits.ts";
import { COMMERCIAL_TEST, type EditionMaker, testEditionMaker, testEditionNamed } from "./backend.ts";

describe("API_TEST_EDITION", () => {
  it("names the open edition where it is unset, and either edition by its exact name", () => {
    expect(testEditionNamed(undefined)).toBe("open");
    expect(testEditionNamed("commercial")).toBe("commercial");
    expect(testEditionNamed("open")).toBe("open");
  });

  it.each(["", "Open", " open", "community"])("is refused as %j, rather than read as unset or as either edition", (value) => {
    expect(() => testEditionNamed(value)).toThrow(`API_TEST_EDITION must be one of commercial, open, or unset for open: it is "${value}"`);
  });
});

describe("the open edition, as the switch makes it", () => {
  it("is the open edition, at the spec's pairing limits or those the test gives, never loading the commercial module", async () => {
    const asked: string[] = [];
    const make = await testEditionMaker("open", (specifier) => {
      asked.push(specifier);
      return Promise.reject(new Error("no module may load"));
    });
    const edition = make({});
    expect(edition.codeSends()).toBeInstanceOf(OpenSendCounts);
    const pairing = edition.pairing();
    expect(pairing instanceof PairingCounts && pairing.limits).toBe(PAIRING_LIMITS);
    const raised = { joinerPerMinute: 1_000, failedLookupsPerMinute: 1_000 };
    const given = make({ pairingLimits: raised }).pairing();
    expect(given instanceof PairingCounts && given.limits).toBe(raised);
    expect(asked).toEqual([]);
  });

  it("sends at the open send limits, or at 1,000 a window for each where a test raises them", async () => {
    const make = await testEditionMaker("open");
    const own = make({}).codeSends();
    expect(own instanceof OpenSendCounts && own.limits).toEqual(OPEN_SEND_LIMITS);
    const raised = make({ codeSends: "raised" }).codeSends();
    expect(raised instanceof OpenSendCounts && raised.limits).toEqual({
      sourceHour: 1_000,
      sourceDay: 1_000,
      addressHour: 1_000,
      addressDay: 1_000,
      overallHour: 1_000,
      overallDay: 1_000,
    });
  });
});

describe("the commercial edition, as the switch makes it", () => {
  it("is made by its own test module's maker, loaded by its path at run time, from the test's options", async () => {
    const asked: string[] = [];
    const made: unknown[] = [];
    const edition = (await testEditionMaker("open"))({});
    const make = await testEditionMaker("commercial", (specifier) => {
      asked.push(specifier);
      return Promise.resolve({
        testEdition: ((options) => {
          made.push(options);
          return edition;
        }) satisfies EditionMaker,
      });
    });
    const given = { pairingLimits: { joinerPerMinute: 1_000, failedLookupsPerMinute: 1_000 }, codeSends: "raised" } as const;
    expect(make(given)).toBe(edition);
    expect(asked).toEqual([COMMERCIAL_TEST]);
    expect(made).toEqual([given]);
  });

  it("fails where its module doesn't load, as where the commercial folder is absent, naming the variable and the path", async () => {
    const missing = new Error(`Cannot find module '${COMMERCIAL_TEST}'`);
    const failure = await testEditionMaker("commercial", () => Promise.reject(missing)).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect(failure).toMatchObject({
      message: `the commercial edition, which API_TEST_EDITION names, did not load from ${COMMERCIAL_TEST}`,
      cause: missing,
    });
  });

  it.each([
    ["a module with no maker", {}],
    ["a maker that is no function", { testEdition: "not a function" }],
    ["no module at all", undefined],
  ])("fails on %s rather than making another edition", async (_, module) => {
    await expect(testEditionMaker("commercial", () => Promise.resolve(module))).rejects.toThrow(
      `${COMMERCIAL_TEST} has no testEdition to make the test backends' edition with`,
    );
  });
});
