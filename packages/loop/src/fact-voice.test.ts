// One voice for every fact: the person by their name, in the third person, as their Mepedia's articles are written. These hold the sweep, an
// import and the article pass to it, with a fact a model still writes to the person said of them by name, and a fact of either voice read alike.
import { describe, expect, it } from "vitest";
import { checkExtracted, dedupeAgainst, EXTRACT_INSTRUCTION_NAMED, extractRequest, type ProposedFact, VOICE_INSTRUCTION } from "./extract.ts";
import { electPages } from "./page-articles.ts";
import type { Note } from "./store.ts";
import { checkSweep, SWEEP_INSTRUCTION, SWEEP_INSTRUCTION_NAMED, type SweepMessage, sweepRequest } from "./sweep.ts";

function fact(over: Partial<ProposedFact> = {}): ProposedFact {
  return { text: "You live in Porto.", about: [], sensitive: false, importance: 0.9, confidence: 0.95, quote: "I live in Porto now", ...over };
}

const MESSAGES: SweepMessage[] = [{ seq: 1, from: "person", text: "I live in Porto now, and my sister Ana is a nurse." }];

describe("the instructions", () => {
  it("ask for every fact by the person's name once it is held, and keep the name out of the instruction itself", () => {
    expect(VOICE_INSTRUCTION).toContain("third person");
    expect(SWEEP_INSTRUCTION_NAMED).toContain(VOICE_INSTRUCTION);
    expect(EXTRACT_INSTRUCTION_NAMED).toContain(VOICE_INSTRUCTION);
    const request = sweepRequest(MESSAGES, new Map(), { subjects: [], facts: [] }, "Mira");
    expect(request.system).toBe(SWEEP_INSTRUCTION_NAMED);
    const person = request.user.split("</person>")[0] ?? "";
    expect(person.startsWith("<person>")).toBe(true);
    expect(person).toContain('"Mira"');
    expect(request.system).not.toContain('Mira"\n');
    expect(sweepRequest(MESSAGES, new Map(), { subjects: [], facts: [] }).system).toBe(SWEEP_INSTRUCTION);
    expect(extractRequest("I live in Porto now", [], "Mira").system).toBe(EXTRACT_INSTRUCTION_NAMED);
  });
});

describe("a fact a model still writes to the person", () => {
  it("is kept of them by name from a sweep", () => {
    const result = checkSweep(
      [
        { op: "add", seq: 1, fact: fact() },
        { op: "add", seq: 1, fact: fact({ text: "Ana is your sister.", about: [{ name: "Ana", kind: "person" }], quote: "my sister Ana is a nurse" }) },
      ],
      MESSAGES,
      { shown: [] },
      { leaveOut: [], personName: "Mira" },
    );
    expect(result.changes.added.map((added) => added.text)).toEqual(["Mira lives in Porto.", "Ana is Mira's sister."]);
  });

  it("is kept of them by name from an import", () => {
    const { kept } = checkExtracted([fact()], "I live in Porto now", { leaveOut: [], personName: "Mira" });
    expect(kept.map((each) => each.text)).toEqual(["Mira lives in Porto."]);
  });

  it("stays as it was written while the person has given no name", () => {
    const { kept } = checkExtracted([fact()], "I live in Porto now", { leaveOut: [] });
    expect(kept.map((each) => each.text)).toEqual(["You live in Porto."]);
  });
});

describe("a fact kept before the person was named by name", () => {
  it("is the same fact as the one that names them: a reinforce, never a second note", () => {
    const deduped = dedupeAgainst(
      [{ text: "Mira lives in Porto.", about: [], sensitive: false, importance: 0.9, confidence: 0.95, quote: "I live in Porto now" }],
      [{ id: 4, text: "You live in Porto." }],
      "Mira",
    );
    expect(deduped.reinforce.map((each) => each.id)).toEqual([4]);
    expect(deduped.fresh).toEqual([]);
  });
});

function note(id: number, text: string, about: Note["about"], importance = 0.9): Note {
  return { id, at: 1_000 + id, by: "sylo", text, version: 1, importance, ...(about === undefined ? {} : { about }) } as Note;
}

describe("the article pass", () => {
  it("reads a fact said of the person by name as theirs, as it reads one said to them", () => {
    const company = [{ name: "Lumen Works", kind: "org" as const }];
    const second = electPages([note(1, "Lumen Works is your company.", company), note(2, "You founded Lumen Works in 2019.", company)], [], [], {
      person: "Mira",
    });
    const third = electPages([note(1, "Lumen Works is Mira's company.", company), note(2, "Mira founded Lumen Works in 2019.", company)], [], [], {
      person: "Mira",
    });
    const pages = (election: typeof second) => election.elected.map((page) => [page.subject === "you" ? "you" : page.subject.name, page.notes.length]);
    expect(pages(third)).toEqual(pages(second));
    expect(pages(third).length).toBeGreaterThan(0);
    // without the name, nothing in those facts says they are the person's
    const unnamed = electPages([note(1, "Lumen Works is Mira's company.", company), note(2, "Mira founded Lumen Works in 2019.", company)], [], [], {});
    expect(pages(unnamed)).not.toEqual(pages(second));
  });
});
