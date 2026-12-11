// Lab: a preference note carries a trait, its kind (like, dislike, constraint, habit) and its domain, set by every writer that reads the person's
// words: the sweep (live, and a deep import's replay), a pasted import, and intake's keep. A trait rides on a fact that passed today's checks, never on its own.
import { describe, expect, it } from "vitest";
import { type CheckContext, extractRequest, PREFERENCE_CLAIM_LINE, readExtractAnswer } from "./extract.ts";
import { keepFact } from "./keep.ts";
import { checkSweep, readSweepAnswer, type SweepMessage, sweepRequest } from "./sweep.ts";

const person = (seq: number, text: string): SweepMessage => ({ seq, from: "person", text });
const MESSAGES = [person(1, "I wind down by 9:30 every night, no screens after that."), person(2, "My favourite beer is Guinness.")];
const NO_MEMORY = { subjects: [], facts: [] };
const LAB: CheckContext = { leaveOut: [], traits: true } as CheckContext;
const DEFAULT: CheckContext = { leaveOut: [] };

const op = (over: Record<string, unknown>) => ({
  op: "add",
  seq: 1,
  text: "You wind down by 9:30 every night.",
  about: [],
  sensitive: 0,
  importance: 0.6,
  confidence: 0.95,
  quote: "I wind down by 9:30 every night",
  ...over,
});

describe("the sweep's request asks for a trait in lab", () => {
  // Break: the batch request (a deep import's replay reads in batches) never carries the lab claim line, so an imported taste is kept with no kind.
  it("carries the lab claim line and the trait kinds in a batch request, with the trait in the answer's shape", () => {
    const lab = sweepRequest(MESSAGES, new Map(), NO_MEMORY, undefined, 20, false, false, true, true as never);
    expect(lab.system).toContain(PREFERENCE_CLAIM_LINE);
    for (const kind of ['"like"', '"dislike"', '"constraint"', '"habit"']) {
      expect(lab.system).toContain(kind);
    }
    expect(JSON.stringify(lab.schema)).toContain('"trait"');
  });

  it("leaves the default batch request as it was: no claim line, no trait", () => {
    const plain = sweepRequest(MESSAGES, new Map(), NO_MEMORY, undefined, 20, false, false, false);
    expect(plain.system).not.toContain(PREFERENCE_CLAIM_LINE);
    expect(plain.system).not.toContain('"constraint"');
    expect(JSON.stringify(plain.schema)).not.toContain('"trait"');
  });
});

describe("the sweep's checks keep a trait", () => {
  // Break: the checks pass the fact through and drop the member, so a preference op with a trait is written without it.
  it("keeps the trait of a preference op that passes the checks", () => {
    const read = readSweepAnswer(JSON.stringify({ ops: [op({ claim: "preference", trait: { kind: "constraint", domain: "Home" } })] }));
    expect(read?.malformed).toBe(0);
    const checked = checkSweep(read?.ops ?? [], MESSAGES, { shown: [] }, LAB);
    expect(checked.changes.added).toHaveLength(1);
    expect((checked.changes.added[0] as { trait?: unknown }).trait).toEqual({ kind: "constraint", domain: "Home" });
  });

  it("keeps no trait on a fact that is not a preference, nor outside lab, nor one of no known kind; a domain off the list leaves the kind alone", () => {
    const traitOf = (over: Record<string, unknown>, context = LAB) =>
      (
        checkSweep(readSweepAnswer(JSON.stringify({ ops: [op(over)] }))?.ops ?? [], MESSAGES, { shown: [] }, context).changes.added[0] as
          | { trait?: unknown }
          | undefined
      )?.trait;
    expect(traitOf({ claim: "state", trait: { kind: "habit", domain: "Home" } })).toBeUndefined();
    expect(traitOf({ claim: "preference", trait: { kind: "habit", domain: "Home" } }, DEFAULT)).toBeUndefined();
    expect(traitOf({ claim: "preference", trait: { kind: "craving" } })).toBeUndefined();
    expect(traitOf({ claim: "preference", trait: { kind: "habit", domain: "Bedtime" } })).toEqual({ kind: "habit" });
  });

  // Break: a trait is taken on a fact whose quote is not the person's words: the grounding check must still drop the whole fact.
  it("drops a trait with its fact when the quote is not in the person's words", () => {
    const read = readSweepAnswer(JSON.stringify({ ops: [op({ claim: "preference", trait: { kind: "like" }, quote: "I love late nights out dancing" })] }));
    expect(checkSweep(read?.ops ?? [], MESSAGES, { shown: [] }, LAB).changes.added).toEqual([]);
  });
});

describe("a pasted import asks for and keeps a trait in lab", () => {
  const chunk = "User: I always bake my chocolate chip cookies with turbinado sugar.";

  // Break: the pasted import's lab instruction (`withKeptCodes`) asks for no trait, so an imported taste is kept with no kind.
  it("asks for the trait kinds in lab, and the default and lab-without-it requests stay as they were", () => {
    expect(extractRequest(chunk, [], undefined, false, [], true, true as never).system).toContain('"constraint"');
    expect(extractRequest(chunk, [], undefined, false, [], true).system).not.toContain('"constraint"');
    expect(extractRequest(chunk, [], undefined, false, []).system).not.toContain('"constraint"');
  });

  it("reads a fact's trait from the answer", () => {
    const answer = readExtractAnswer(
      JSON.stringify({
        facts: [
          {
            text: "You bake chocolate chip cookies with turbinado sugar.",
            about: [],
            sensitive: 0,
            importance: 0.4,
            confidence: 0.9,
            claim: "preference",
            trait: { kind: "habit", domain: "Food" },
            quote: "I always bake my chocolate chip cookies with turbinado sugar",
          },
        ],
      }),
    );
    expect(answer?.malformed).toBe(0);
    expect((answer?.facts[0] as { trait?: unknown } | undefined)?.trait).toEqual({ kind: "habit", domain: "Food" });
  });
});

describe("intake's keep carries a trait through the one writer", () => {
  // Break: the one writer (`keepFact`) builds the kept fact from its own members and drops the trait, so a taste said in chat is kept with no kind.
  it("keeps the trait of a grounded proposal, as a preference", () => {
    const result = keepFact(
      { text: "{user} winds down by 9:30 every night.", quote: "I wind down by 9:30 every night", trait: { kind: "constraint", domain: "Home" } } as never,
      [{ seq: 1, words: "I wind down by 9:30 every night, no screens after that.", theirs: true }],
      { leaveOut: [], personName: "Mira", live: [] },
    );
    expect("kept" in result).toBe(true);
    const kept = "kept" in result ? (result.kept as unknown as Record<string, unknown>) : {};
    expect(kept.trait).toEqual({ kind: "constraint", domain: "Home" });
    expect(kept.claim).toBe("preference");
  });
});
