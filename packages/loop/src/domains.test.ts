import { describe, expect, test } from "vitest";
import { DOMAINS, domainOf, domainOfTopic, isSensitiveDomain, scopeOf, withoutScope } from "./domains.ts";

describe("the domain table", () => {
  test("is closed and sends legacy free-text topics to a domain", () => {
    expect(DOMAINS).toHaveLength(9);
    expect(domainOfTopic("Flights")).toBe("Travel");
    expect(domainOfTopic("hotel")).toBe("Travel");
    expect(domainOfTopic("Trip planning")).toBe("Travel");
    expect(domainOfTopic("Calendar")).toBe("Work");
    expect(domainOfTopic("Groceries")).toBe("Food");
    expect(domainOfTopic("food")).toBe("Food");
    expect(domainOfTopic("random label")).toBeUndefined();
  });

  test("reads a note's domain from its topic, then its key, else General", () => {
    expect(domainOf({ topic: "Flights", key: "seat" })).toBe("Travel");
    expect(domainOf({ key: "seat" })).toBe("Travel");
    expect(domainOf({ key: "pool locker" })).toBe("General");
    expect(domainOf({})).toBe("General");
  });

  test("marks Health and Money as sensitive and nothing else", () => {
    expect(DOMAINS.filter(isSensitiveDomain)).toEqual(["Health", "Money"]);
  });
});

describe("a note's scope", () => {
  test("is durable with no horizon, no last day and no scope clause", () => {
    expect(scopeOf({ text: "Always an aisle seat." })).toEqual({ kind: "durable" });
    expect(scopeOf({ text: "Prefers the kids' menu for the kids." })).toEqual({ kind: "durable" });
  });

  test("an occasion tied to a month keeps it in its label, so one trip's note is never another's", () => {
    expect(scopeOf({ text: "for the T6FA6F trip in May only: window seat, I want to sleep" })).toEqual({ kind: "occasion", label: "the T6FA6F trip in May" });
    expect(scopeOf({ text: "for the T6FA6F trip in March only: window seat" })).toEqual({ kind: "occasion", label: "the T6FA6F trip in March" });
    expect(withoutScope("for the T6FA6F trip in May only: window seat, I want to sleep")).toBe("window seat, I want to sleep");
  });

  test("is an occasion for a scope clause, a last day or a short horizon", () => {
    expect(scopeOf({ text: "Window seat for the May trip only." })).toEqual({ kind: "occasion", label: "the May trip" });
    expect(scopeOf({ text: "Carry-on only for the T1 trip in March." }).kind).toBe("occasion");
    expect(scopeOf({ text: "Vegetarian this time." }).kind).toBe("occasion");
    expect(scopeOf({ text: "Only for the wedding: no red." }).kind).toBe("occasion");
    expect(scopeOf({ text: "Hotel near the station.", until: "2026-12-01" })).toEqual({ kind: "occasion", label: "until 2026-12-01" });
    expect(scopeOf({ text: "Hotel near the station.", horizon: "short" }).kind).toBe("occasion");
  });
});
