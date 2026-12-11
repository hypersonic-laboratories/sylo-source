import { describe, expect, test } from "vitest";
import { accumulates, carriedValue, sameSlot, saysPast, scopeOf, slotOf, statedAsCurrent, valueTokens } from "./profile-slots.ts";

const note = (text: string, more: { horizon?: "short"; until?: string; about?: string[]; claim?: "event" | "state"; key?: string } = {}) => ({ text, ...more });

describe("sameSlot", () => {
  test("a changed locker is the same slot with or without a subject, and with the place said in only one", () => {
    expect(sameSlot(note("my k7q locker at the pool is A1234"), note("they moved me, my k7q locker is now B5678"))).toBe(true);
    expect(sameSlot(note("my k7q locker at the pool is A1234", { about: ["Sam"] }), note("my k7q locker is now B5678"))).toBe(true);
  });

  test("aisle to window needs no value", () => {
    expect(sameSlot(note("I like an aisle seat"), note("I want a window seat now"))).toBe(true);
    expect(sameSlot(note("always an aisle"), note("window please"))).toBe(true);
  });

  test("a locker and a gate code are two slots, and the gym locker is not the pool locker", () => {
    expect(sameSlot(note("my locker is A1234"), note("the gate code is B5678"))).toBe(false);
    expect(sameSlot(note("my gym locker is A1234"), note("my pool locker is B5678"))).toBe(false);
    expect(sameSlot(note("my locker at the gym is A1234"), note("my locker at the pool is B5678"))).toBe(false);
  });

  test("a note that names two slots is more than one fact and never matches", () => {
    expect(slotOf("hand luggage only and aisle seat")).toBeUndefined();
    expect(sameSlot(note("hand luggage only and aisle seat"), note("window seat"))).toBe(false);
  });

  test("a scoped note and a durable one are never the same slot, and two scoped ones need the same occasion", () => {
    expect(sameSlot(note("I like an aisle seat"), note("window seat for the March trip only"))).toBe(false);
    expect(sameSlot(note("window seat for the March trip only"), note("I like an aisle seat"))).toBe(false);
    expect(sameSlot(note("window seat for the March trip only"), note("middle seat for the June trip only"))).toBe(false);
    expect(sameSlot(note("window seat for the March trip only"), note("aisle seat for the March trip only"))).toBe(true);
    expect(scopeOf(note("a seat", { horizon: "short" }))).toMatch(/^scoped:/u);
    expect(scopeOf(note("a seat", { until: "2026-12-01" }))).toBe("scoped:2026-12-01");
  });

  test("outside any slot, two notes match only on a differing value and most of their words, and never across people", () => {
    expect(sameSlot(note("dentist Dr Alder, practice on Elm Street"), note("dentist is Dr Birch, practice on Elm Street"))).toBe(true);
    expect(sameSlot(note("dentist Dr Alder, practice on Elm Street"), note("dentist is Dr Alder, practice on Elm Street"))).toBe(false);
    expect(sameSlot(note("my sister's name is Rosa", { about: ["Ana"] }), note("my brother's name is Rui", { about: ["Tom"] }))).toBe(false);
    expect(sameSlot(note("the dentist is Dr Alder"), note("my birthday is 3 March"))).toBe(false);
    expect(sameSlot(note("the dentist is Dr Alder"), note("dentist appointment is 5 March"))).toBe(false);
  });
});

describe("carriedValue", () => {
  test("a new note that keeps the replaced value beside the new one is named", () => {
    expect(carriedValue(note("my k7q locker is A1234"), note("my k7q locker is B5678, combination A1234"))).toBe("A1234");
  });

  test("a new value for the same date carries nothing: only a note that keeps every old value and adds one does", () => {
    expect(carriedValue(note("dentist Dr Alder, appointment 5 March"), note("dentist is Dr Birch, appointment 5 March"))).toBeUndefined();
  });

  test("words that say something happened are past, others are not", () => {
    expect(saysPast("landed at the airport")).toBe(true);
    expect(saysPast("prefers the aisle seat")).toBe(false);
  });

  test("a leading tag and a note with only the new value carry nothing", () => {
    expect(carriedValue(note("my k7q locker is A1234"), note("my k7q locker is B5678"))).toBeUndefined();
    expect(valueTokens("my k7q locker is A1234")).toEqual(expect.arrayContaining(["k7q", "a1234"]));
  });
});

describe("events and short values", () => {
  test("an event never replaces a note and is never replaced, whatever its words say", () => {
    expect(sameSlot(note("my k7q locker is A1234"), note("my k7q locker is B5678", { claim: "event" }))).toBe(false);
    expect(sameSlot(note("my k7q locker was A1234 until Monday", { claim: "event" }), note("my k7q locker is B5678"))).toBe(false);
    expect(sameSlot(note("my k7q locker is A1234", { claim: "state" }), note("my k7q locker is B5678"))).toBe(true);
  });

  test("a value of one or two characters that stands as a whole token is carried", () => {
    expect(carriedValue(note("my k7q locker is 7"), note("my k7q locker is 12, next to 7"))).toBe("7");
    expect(carriedValue(note("my k7q locker is 7"), note("my k7q locker is 12, row 17"))).toBeUndefined();
  });

  test("the person's own words state a value as current only when no word makes it the old one", () => {
    expect(statedAsCurrent("A1234", ["it is A1234 again, and B5678 for the gym"])).toBe(true);
    expect(statedAsCurrent("A1234", ["my locker was A1234, now it is B5678"])).toBe(false);
    expect(statedAsCurrent("A1234", ["B5678 instead of A1234"])).toBe(false);
    expect(statedAsCurrent("A1234", ["locker A12345"])).toBe(false);
    expect(statedAsCurrent("A1234", [])).toBe(false);
  });
});

describe("sameSlot by an open attribute (a filing's key)", () => {
  test("the same subject and attribute is one slot whatever the words, and another attribute or subject is not", () => {
    expect(sameSlot(note("Lives in Porto", { key: "city" }), note("Moved to Lisbon", { key: "city" }))).toBe(true);
    expect(sameSlot(note("Lives in Porto", { key: "city" }), note("Works as a nurse", { key: "job" }))).toBe(false);
    expect(sameSlot(note("Lives in Porto", { key: "city" }), note("Mara lives in Faro", { key: "city", about: ["Mara"] }))).toBe(false);
    expect(sameSlot(note("Mara lives in Faro", { key: "city", about: ["The Mara"] }), note("Mara moved to Lagos", { key: "city", about: ["mara"] }))).toBe(
      true,
    );
    expect(sameSlot(note("Gym locker 4", { key: "gym_locker" }), note("Pool locker 9", { key: "pool_locker" }))).toBe(false);
    expect(sameSlot(note("Employer is Acme", { key: "employer" }), note("Employers: now Globex", { key: "employers" }))).toBe(true);
  });

  test("an event on either side is never the same slot, and a note and an occasion note do not meet", () => {
    expect(sameSlot(note("Lives in Porto", { key: "city" }), note("Had dinner in Lisbon", { key: "city", claim: "event" }))).toBe(false);
    expect(sameSlot(note("Lives in Porto", { key: "city", claim: "event" }), note("Moved to Lisbon", { key: "city" }))).toBe(false);
    expect(sameSlot(note("Lives in Porto", { key: "city" }), note("Staying in Faro for the May trip only", { key: "city" }))).toBe(false);
    expect(sameSlot(note("Staying in Faro for the May trip only", { key: "city" }), note("Staying in Lagos for the May trip only", { key: "city" }))).toBe(
      true,
    );
  });

  test("an attribute a person has many lines of adds a line, and replaces only when the words say the old one is over", () => {
    expect(accumulates("allergy")).toBe(true);
    expect(accumulates("food_allergies")).toBe(true);
    expect(accumulates("city")).toBe(false);
    expect(sameSlot(note("Allergic to peanuts", { key: "allergy" }), note("Allergic to shellfish", { key: "allergy" }))).toBe(false);
    expect(sameSlot(note("Allergic to peanuts", { key: "allergy" }), note("No longer allergic to peanuts", { key: "allergy" }))).toBe(true);
    expect(sameSlot(note("Has a dog", { key: "pet" }), note("Has a cat", { key: "pet" }))).toBe(false);
  });

  test("a note without a key is read as before", () => {
    expect(sameSlot(note("I like an aisle seat", { key: "city" }), note("I want a window seat now"))).toBe(true);
  });
});
