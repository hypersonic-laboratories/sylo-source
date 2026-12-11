// The one rule for a subject written another way ("Silo" for "Sylo"), shared by the sweep's check, the night filing step and dreaming's cards.
import { describe, expect, it } from "vitest";
import { heldSpelling, oneEdit, typedCount } from "./subject-spelling.ts";

const SYLO = { name: "Sylo", kind: "project" } as const;

describe("a subject that is another spelling of a held one", () => {
  it("lands on the held subject, in its spelling and kind", () => {
    expect(heldSpelling({ name: "Silo", kind: "project" }, [SYLO, { name: "Quoll", kind: "project" }])).toEqual(SYLO);
    expect(heldSpelling({ name: "Sylos", kind: "project" }, [SYLO])).toEqual(SYLO);
    expect(heldSpelling({ name: "Slyo", kind: "project" }, [SYLO])).toEqual(SYLO);
  });

  it("counts a held name listed twice (told to the call, and filed by it) as one", () => {
    expect(heldSpelling({ name: "Silo", kind: "project" }, [SYLO, { name: "Sylo", kind: "project" }])).toEqual(SYLO);
  });

  it("stays itself when it is held, when nothing or two held names are as near, and for another kind", () => {
    expect(heldSpelling({ name: "Silo", kind: "project" }, [SYLO, { name: "Silo", kind: "project" }])).toBeUndefined();
    expect(heldSpelling({ name: "Silo", kind: "project" }, [])).toBeUndefined();
    expect(heldSpelling({ name: "Sulo", kind: "project" }, [SYLO, { name: "Silo", kind: "project" }])).toBeUndefined();
    expect(heldSpelling({ name: "Silo", kind: "org" }, [SYLO])).toBeUndefined();
  });

  it("is never applied to people or pets, nor to a name of fewer than four letters", () => {
    expect(heldSpelling({ name: "Sana", kind: "person" }, [{ name: "Sara", kind: "person" }])).toBeUndefined();
    expect(heldSpelling({ name: "Rex", kind: "pet" }, [{ name: "Rey", kind: "pet" }])).toBeUndefined();
    expect(heldSpelling({ name: "Ace", kind: "project" }, [{ name: "Ice", kind: "project" }])).toBeUndefined();
  });

  it("counts one insert, delete, substitution or swap of neighbours as one edit, and nothing more", () => {
    expect(oneEdit("sylo", "silo")).toBe(true);
    expect(oneEdit("sylo", "sylos")).toBe(true);
    expect(oneEdit("sylo", "ylo")).toBe(true);
    expect(oneEdit("sylo", "yslo")).toBe(true);
    expect(oneEdit("sylo", "sylo")).toBe(false);
    expect(oneEdit("sylo", "sylxx")).toBe(false);
    expect(oneEdit("sylo", "syloxx")).toBe(false);
  });
});

describe("the spelling the person types most", () => {
  const silo = { name: "Silo", kind: "project" } as const;
  const typed = (word: string, times: number) => Array.from({ length: times }, () => `${word} is what I am building`);

  it("outvotes the held name only when it is typed at least as often, counting what the person writes now", () => {
    // held "Sylo", typed five times; "Silo" written once now: the held name stands
    expect(heldSpelling(silo, [SYLO], { typed: typed("Sylo", 5), lines: ["Silo shows too much"] })).toEqual(SYLO);
    // held "Silo" filed first and typed once; "Sylo" written now: a tie keeps what the person wrote
    expect(heldSpelling({ name: "Sylo", kind: "project" }, [silo], { typed: typed("Silo", 1), lines: ["Sylo is open"] })).toBeUndefined();
    // a held name no quote writes has no history to be outvoted by
    expect(heldSpelling(silo, [SYLO], { typed: typed("Other", 3), lines: ["Silo shows too much"] })).toEqual(SYLO);
  });

  it("counts whole words, and a name of two words as two", () => {
    expect(typedCount("sylo", ["Sylo, sylo and Sylos", "no sylo-less"])).toBe(3);
    expect(typedCount("sylo cloud", ["Sylo Cloud and Sylo Cloudy"])).toBe(1);
  });
});
