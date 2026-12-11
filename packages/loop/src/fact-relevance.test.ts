// What a note keeps is the person's life, never what was looked up for them on an errand: a sweep and an import are both asked so, and a
// fact a model still writes in an errand's or a reading's words is dropped, while a fact of the person's life with a price in it is kept.
import { describe, expect, it } from "vitest";
import { checkExtracted, EXTRACT_INSTRUCTION, type ProposedFact } from "./extract.ts";
import { checkSweep, SWEEP_INSTRUCTION, type SweepMessage } from "./sweep.ts";

const QUOTE = "looking for a used Model Y near Oakland around 30k, and Total Wine has Chamisul priced at $6.49";

function fact(text: string): ProposedFact {
  return { text, about: [], sensitive: false, importance: 0.6, confidence: 0.9, quote: QUOTE };
}

const MESSAGES: SweepMessage[] = [{ seq: 1, from: "person", text: QUOTE }];
const LOOKED_UP = "Total Wine has Chamisul priced at $6.49.";
const OF_THEIR_LIFE = "Mira is looking for a used Tesla Model Y near Oakland for about $30,000.";

describe("the instructions", () => {
  it("ask for no general knowledge and nothing looked up for an errand", () => {
    expect(SWEEP_INSTRUCTION).toContain("Never note general knowledge");
    expect(SWEEP_INSTRUCTION).toContain("prices, shops, listings");
    expect(EXTRACT_INSTRUCTION).toContain("what was looked up for them such as prices, shops, listings or search results");
  });
});

describe("a fact in an errand's words", () => {
  it("is dropped from an import, and a fact of the person's life with a price is kept", () => {
    const { kept } = checkExtracted([fact(LOOKED_UP), fact(OF_THEIR_LIFE)], QUOTE, { leaveOut: [], personName: "Mira" });
    expect(kept.map((each) => each.text)).toEqual([OF_THEIR_LIFE]);
  });

  it("is dropped from a sweep", () => {
    const result = checkSweep(
      [
        { op: "add", seq: 1, fact: fact(LOOKED_UP) },
        { op: "add", seq: 1, fact: fact(OF_THEIR_LIFE) },
      ],
      MESSAGES,
      { shown: [] },
      { leaveOut: [], personName: "Mira" },
    );
    expect(result.changes.added.map((added) => added.text)).toEqual([OF_THEIR_LIFE]);
  });
});
