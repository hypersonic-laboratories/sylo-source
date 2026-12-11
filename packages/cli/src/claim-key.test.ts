import { describe, expect, it } from "vitest";
import { quoteIsWhole } from "./claim-key.ts";

describe("quoteIsWhole", () => {
  it("takes the person's words for a note's whole claim when they say no more than it does", () => {
    expect(quoteIsWhole("Mira means Parallel City by PLC.", "PLC is short for Parallel City, btw", 1, ["Mira"])).toBe(true);
    expect(quoteIsWhole("Dentist checkup Sat Nov 14 at 3 pm, routine cleaning", "Dentist at 3 on Saturday the 14th, routine cleaning", 1)).toBe(true);
  });

  it("does not when two notes cite the same words: each holds a part", () => {
    expect(quoteIsWhole("Mira's lease ends Jan 31.", "my lease ends jan 31 and i haven't started looking for a place yet", 2, ["Mira"])).toBe(false);
    expect(
      quoteIsWhole("Mira hasn't started looking for a place yet.", "my lease ends jan 31 and i haven't started looking for a place yet", 2, ["Mira"]),
    ).toBe(false);
  });

  it("takes loose wording of a short note for the same claim", () => {
    expect(quoteIsWhole("Mira is vegetarian.", "just so you know I am vegetarian now", 1, ["Mira"])).toBe(true);
    expect(quoteIsWhole("Mira's dog is Bo.", "I have a dog and his name is Bo", 1, ["Mira"])).toBe(true);
    expect(quoteIsWhole("Mira likes tea.", "oh and I really really like tea a lot", 1, ["Mira"])).toBe(true);
  });

  it("does not when the words say far more than the one note", () => {
    expect(
      quoteIsWhole(
        "Mira has a call at 2:45 that usually runs half an hour.",
        "i've got the dentist at 3 tomorrow and a call at 2:45 that usually runs half an hour",
        1,
        ["Mira"],
      ),
    ).toBe(false);
    expect(quoteIsWhole("Mira is going to Japan in April.", "my passport expires in 5 months and I'm going to Japan in April", 1, ["Mira"])).toBe(false);
  });
});
