// The repetition rewrite without a model: a sentence that opens with the subject's name, after the subject's first mention, opens with a pronoun instead.

import { describe, expect, it } from "vitest";
import { type RepeatSubject, rewriteRepeats } from "./page-repeat.ts";

const company: RepeatSubject = { kind: "org", names: ["Kestrel Instruments", "Kestrel"], pronoun: undefined, noun: "company", rivals: ["Ferrite Labs"] };
const person: RepeatSubject = { kind: "person", names: ["Desmond Aliyev", "Desmond", "Aliyev"], pronoun: "he", noun: undefined, rivals: ["Noor"] };

function run(texts: string[], subject: RepeatSubject, sections: number[] = []) {
  const places = texts.map((text, at) => ({ sentence: { text }, opensSection: sections.includes(at) }));
  const count = rewriteRepeats(places, subject);
  return { texts: places.map((each) => each.sentence.text), count };
}

describe("the repetition rewrite", () => {
  it("leaves a name that modifies a plural noun alone: 'Kestrel sensors are' is no 'It sensors are'", () => {
    const out = run(["Kestrel Instruments is a company that makes sensors.", "Kestrel sensors are sold in boxes of ten.", "Kestrel ships worldwide."], company);
    expect(out.texts[1]).toBe("Kestrel sensors are sold in boxes of ten.");
    expect(out.texts[2]).toBe("It ships worldwide.");
  });

  it("keeps the first mention and gives a company 'It', then 'The company'", () => {
    const out = run(
      [
        "Kestrel Instruments is a company that makes sensors.",
        "Kestrel Instruments was incorporated in March 2023.",
        "Kestrel Instruments grew to eleven people.",
        "Kestrel Instruments sells to Korean distributors.",
      ],
      company,
    );
    expect(out.texts).toEqual([
      "Kestrel Instruments is a company that makes sensors.",
      "It was incorporated in March 2023.",
      "The company grew to eleven people.",
      "It sells to Korean distributors.",
    ]);
    expect(out.count).toBe(3);
  });

  it("leaves a sentence that opens with a versioned name ('Kestrel 2 ...') alone", () => {
    const out = run(["Kestrel is a firm.", "Kestrel 2 already has a package system.", "Kestrel 3 narrowed the scope."], company);
    expect(out.texts[1]).toBe("Kestrel 2 already has a package system.");
    expect(out.texts[2]).toBe("Kestrel 3 narrowed the scope.");
  });

  it("turns a possessive into 'Its'", () => {
    expect(run(["Kestrel is a firm.", "Kestrel's first product shipped in 2024."], company).texts[1]).toBe("Its first product shipped in 2024.");
  });

  it("uses the person's pronoun", () => {
    expect(run(["Desmond Aliyev is the CTO.", "Desmond Aliyev owns software."], person).texts[1]).toBe("He owns software.");
    expect(run(["Desmond Aliyev is the CTO.", "Aliyev's team grew."], person).texts[1]).toBe("His team grew.");
  });

  it("keeps the name of a person the notes give no pronoun, never 'They'", () => {
    const unknown: RepeatSubject = { ...person, pronoun: undefined };
    const first = "Desmond Aliyev is the CTO.";
    for (const second of [
      "Aliyev came out of Arm and now works in Lagos.",
      "Aliyev is the CTO and runs the stack.",
      "Aliyev was at Arm and lives in Lagos.",
      "Aliyev has two children and works from home.",
      "Desmond Aliyev is the CTO of Harbour Works and runs its firmware team.",
      "Aliyev built the stack.",
      "Aliyev was hired in 2023.",
      "Aliyev's team grew.",
    ]) {
      const out = run([first, second], unknown);
      expect(out.texts[1]).toBe(second);
      expect(out.count).toBe(0);
    }
  });

  it("gives a person known as 'they' the plural verb, and keeps a sentence with more than one clause", () => {
    const they: RepeatSubject = { ...person, pronoun: "they" };
    expect(run(["Desmond Aliyev is the CTO.", "Aliyev was hired in 2023."], they).texts[1]).toBe("They were hired in 2023.");
    expect(run(["Desmond Aliyev is the CTO.", "Aliyev built the stack."], they).texts[1]).toBe("They built the stack.");
    // a present-tense verb with its s does not agree with "they": kept
    expect(run(["Desmond Aliyev is the CTO.", "Aliyev owns software."], they).texts[1]).toBe("Aliyev owns software.");
    for (const compound of [
      "Aliyev came out of Arm in Cambridge, was in London until 2024, and is now in Lagos.",
      "Aliyev is the CTO and runs the stack.",
      "Aliyev was at Arm and lives in Lagos.",
    ]) {
      const out = run(["Desmond Aliyev is the CTO.", compound], they);
      expect(out.texts[1]).toBe(compound);
      expect(out.texts[1]).not.toMatch(/^They\b/u);
    }
  });

  it("keeps a sentence when the sentence before it names another thing of the same kind", () => {
    const out = run(["Kestrel Instruments is a company.", "Noor co-founded Ferrite Labs before it.", "Kestrel Instruments was incorporated in 2023."], company);
    expect(out.texts[2]).toBe("Kestrel Instruments was incorporated in 2023.");
    expect(out.count).toBe(0);
  });

  it("keeps a sentence that opens a section, a compound subject, and the same opener twice running", () => {
    const out = run(
      ["Kestrel is a company.", "Kestrel Instruments grew.", "Kestrel Instruments and Ferrite merged.", "Kestrel Instruments hired Desmond."],
      { ...company, noun: undefined },
      [1],
    );
    expect(out.texts[1]).toBe("Kestrel Instruments grew.");
    // with the lead's noun, a section opens with it, never with a pronoun
    expect(run(["Kestrel is a company.", "Kestrel Instruments grew.", "Kestrel hired."], company, [1]).texts[1]).toBe("The company grew.");
    expect(out.texts[2]).toBe("Kestrel Instruments and Ferrite merged.");
    const twice = run(["Kestrel is a company.", "Kestrel grew.", "Kestrel hired.", "Kestrel sold."], { ...company, noun: undefined });
    expect(twice.texts).toEqual(["Kestrel is a company.", "It grew.", "Kestrel hired.", "It sold."]);
  });

  it("does nothing before the subject is first mentioned", () => {
    expect(run(["In 2023 a company was born.", "Kestrel Instruments grew."], company).count).toBe(0);
  });

  it("does not rewrite a name that is the start of a longer one", () => {
    const labs: RepeatSubject = { kind: "org", names: ["Ferrite"], pronoun: undefined, noun: "company", rivals: [] };
    expect(run(["Ferrite is a company.", "Ferrite Labs ran from 2017 to 2022."], labs).texts[1]).toBe("Ferrite Labs ran from 2017 to 2022.");
  });

  it("makes 'the Bosun HAL' its HAL once the page has named Bosun, and not a verb its", () => {
    const firmware: RepeatSubject = { kind: "project", names: ["Bosun"], pronoun: undefined, noun: undefined, rivals: [] };
    const out = run(["Bosun is firmware.", "The Bosun HAL was open-sourced.", "Noor open-sourced the Bosun HAL.", "The Bosun was open-sourced."], firmware);
    expect(out.texts.slice(1)).toEqual(["Its HAL was open-sourced.", "Noor open-sourced its HAL.", "The Bosun was open-sourced."]);
  });

  it("counts the owner a rival of a person's page only when they may share a pronoun", () => {
    // the rival list is the caller's: with the owner in it a pronoun is kept off the sentence after the owner is named
    expect(run(["Desmond Aliyev is the CTO.", "Noor hired him.", "Desmond Aliyev built the stack."], person).texts[2]).toBe("Desmond Aliyev built the stack.");
    expect(run(["Desmond Aliyev is the CTO.", "Noor hired him.", "Desmond Aliyev built the stack."], { ...person, rivals: [] }).texts[2]).toBe(
      "He built the stack.",
    );
  });
});
