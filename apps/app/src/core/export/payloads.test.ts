// The profile record as the export reads it: the details it holds are kept when they pass the protocol's checks, one bad member never costs the others.
import { describe, expect, it } from "vitest";

import { readProfile } from "./payloads.ts";

const AT = Date.UTC(2026, 9, 20, 9, 41);
const email = { id: "d-abcdefghij", type: "email", value: "ana@example.com", label: "Work", primary: true, at: AT };
const phone = { id: "d-klmnopqrst", type: "phone", value: "+44 7700 900123", primary: true, at: AT };
const base = { name: "Pip", character: "hedgehog", at: AT };

describe("the details in a profile record", () => {
  it("reads the details a profile holds, as kept", () => {
    expect(readProfile("s-profile", { ...base, details: [email, phone] })?.details).toEqual([email, phone]);
  });

  it("leaves a profile with none, or with a list that is not a list, without a details member", () => {
    expect(readProfile("s-profile", base)).not.toHaveProperty("details");
    expect(readProfile("s-profile", { ...base, details: "ana@example.com" })).not.toHaveProperty("details");
    expect(readProfile("s-profile", { ...base, details: [] })).not.toHaveProperty("details");
  });

  it("leaves out a member that fails the protocol's checks, or repeats an id, and keeps the rest", () => {
    const bad = { ...email, id: "d-zzzzzzzzzz", value: "not an email" };
    const strange = { ...phone, id: "nope" };
    const again = { ...phone, value: "+44 7700 900456" };
    expect(readProfile("s-profile", { ...base, details: [bad, email, strange, 7, phone, again] })?.details).toEqual([email, phone]);
  });

  it("reads the people they book for, and keeps a detail for one with the `for` it names; a detail for a person the record lacks is left out", () => {
    const mia = { id: "p-miaaaaaaaa", name: "Mia", relation: "daughter", at: AT };
    const passport = { id: "d-mnopqrstuv", type: "id", value: "P7654321", label: "Passport", for: mia.id, primary: true, at: AT };
    const stray = { id: "d-nopqrstuvw", type: "phone", value: "+1 555 0100", for: "p-nobodyxxxx", at: AT };
    const read = readProfile("s-profile", { ...base, details: [email, passport, stray], people: [mia] });
    expect(read?.people).toEqual([mia]);
    expect(read?.details).toEqual([email, passport]);
    expect(readProfile("s-profile", { ...base, details: [email, passport] })?.details).toEqual([email]);
  });

  it("holds more than the person's own sixty: up to the profile's whole limit", () => {
    const mia = { id: "p-miaaaaaaaa", name: "Mia", at: AT };
    const idOf = (head: string, at: number) => `d-${head.repeat(8)}${String.fromCharCode(97 + Math.floor(at / 26))}${String.fromCharCode(97 + (at % 26))}`;
    const own = Array.from({ length: 60 }, (_, at) => ({ id: idOf("a", at), type: "other", value: `V${at}`, label: "Thing", at: AT }));
    const hers = Array.from({ length: 15 }, (_, at) => ({
      id: idOf("b", at),
      type: "other",
      value: `W${at}`,
      label: "Thing",
      for: mia.id,
      at: AT,
    }));
    expect(readProfile("s-profile", { ...base, details: [...own, ...hers], people: [mia] })?.details).toHaveLength(75);
  });

  it("still needs the profile's own members", () => {
    expect(readProfile("s-profile", { details: [email] })).toBeUndefined();
  });
});
