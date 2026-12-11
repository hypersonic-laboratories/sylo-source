// A card's billing address on the Add and Edit forms: what is typed becomes the card's own `address`, or says what is still missing.
import { describe, expect, it } from "vitest";

import { addressText, billingFrom, countryCode, defaultCountry, EMPTY_BILLING } from "./billing.ts";

const typed = { line1: "123 Main St", line2: "", city: "Springfield", region: "IL", postal: "62701", country: "United States" };

describe("billingFrom", () => {
  it("is no address at all when nothing but the country the form filled in is there", () => {
    expect(billingFrom(EMPTY_BILLING)).toEqual({ ok: true });
    expect(billingFrom({ ...EMPTY_BILLING, country: "United States" }, "United States")).toEqual({ ok: true });
  });

  it("makes the card's address from what was typed, the country as its two letters and the empty parts left out", () => {
    expect(billingFrom(typed)).toEqual({ ok: true, address: { line1: "123 Main St", city: "Springfield", region: "IL", postal: "62701", country: "US" } });
    expect(billingFrom({ ...typed, line2: " Apt 4 ", region: "", postal: "", country: "ca" })).toEqual({
      ok: true,
      address: { line1: "123 Main St", line2: "Apt 4", city: "Springfield", country: "CA" },
    });
  });

  it("names the first thing still missing once any part is typed", () => {
    expect(billingFrom({ ...EMPTY_BILLING, city: "Springfield", country: "US" })).toMatchObject({ ok: false, field: "line1" });
    expect(billingFrom({ ...typed, city: " " })).toMatchObject({ ok: false, field: "city" });
    expect(billingFrom({ ...typed, country: "Atlantis" })).toMatchObject({ ok: false, field: "country" });
    expect(billingFrom({ ...typed, line1: "x".repeat(201) })).toMatchObject({ ok: false, field: "line1" });
    expect(billingFrom({ ...typed, postal: "1".repeat(21) })).toMatchObject({ ok: false });
    // the filled-in country alone doesn't count as typing, but a changed one does
    expect(billingFrom({ ...EMPTY_BILLING, country: "Canada" }, "United States")).toMatchObject({ ok: false, field: "line1" });
  });
});

describe("countryCode and defaultCountry", () => {
  it("reads a name or two letters, and starts from this phone's region when it is a name the form knows", () => {
    expect(countryCode("United Kingdom")).toBe("GB");
    expect(countryCode(" usa ")).toBe("US");
    expect(countryCode("fr")).toBe("FR");
    expect(countryCode("France1")).toBeUndefined();
    expect(defaultCountry("en-US")).toBe("United States");
    expect(defaultCountry("fr_CA")).toBe("Canada");
    expect(defaultCountry("en")).toBe("");
    expect(defaultCountry("en-ZZ")).toBe("");
  });
});

describe("addressText", () => {
  it("writes the street, the city line and the country, leaving out what isn't there", () => {
    expect(addressText({ line1: "123 Main St", line2: "Apt 4", city: "Springfield", region: "IL", postal: "62701", country: "US" })).toBe(
      "123 Main St\nApt 4\nSpringfield, IL 62701\nUnited States",
    );
    expect(addressText({ line1: "1 Rue X", city: "Paris", country: "ZZ" })).toBe("1 Rue X\nParis\nZZ");
  });
});
