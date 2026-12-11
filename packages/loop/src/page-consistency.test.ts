import { describe, expect, it } from "vitest";
import type { ArticleInput } from "./page-articles.ts";
import { CONSISTENCY_INSTRUCTION, CONSISTENCY_MAX_REWRITES, consistencyRequest, readClashes } from "./page-consistency.ts";

const input: ArticleInput = {
  subject: { name: "Kestrel Instruments", kind: "org" },
  title: "Kestrel Instruments",
  notes: [
    { id: 1, version: 1, text: "Kestrel had 25 employees at its peak.", day: "2024-03-01" },
    {
      id: 2,
      version: 1,
      text: "Kestrel let about 35 people go.",
      day: "2025-06-01",
      quote: "We let about 35 people go.",
      passage: "A long passage around it.",
    },
    { id: 3, version: 1, text: "Kestrel sells to Korean distributors." },
  ],
  related: [],
  names: { person: "Noor" },
};
const sentences = [
  { id: "s1", section: "", text: "Kestrel is a company.", refs: [3] },
  { id: "s2", section: "History", text: "It had 25 employees.", refs: [1] },
  { id: "s3", section: "History", text: "About 35 people were let go.", refs: [2] },
];
const ids = new Set(sentences.map((each) => each.id));

describe("the consistency request", () => {
  it("carries the numbered sentences and the notes they cite as fenced data, to the check route, and nothing personal in the instruction", () => {
    const ask = consistencyRequest(sentences, input);
    expect(ask.system).toBe(CONSISTENCY_INSTRUCTION);
    expect(ask.check).toBe(true);
    expect(ask.thinking).toBe("off");
    expect(ask.user).toContain("<sentences>");
    expect(ask.user).toContain('{"id":"s3","section":"History","text":"About 35 people were let go.","refs":["n2"]}');
    expect(ask.user).toContain('{"ref":"n2","day":"2025-06-01","fact":"Kestrel let about 35 people go."}');
    // the facts only: not the person's words or the passage around them
    expect(ask.user).not.toContain("We let about 35 people go.");
    expect(ask.user).not.toContain("A long passage");
    expect(CONSISTENCY_INSTRUCTION).not.toMatch(/Noor|Kestrel/u);
    expect(CONSISTENCY_INSTRUCTION).not.toContain("—");
  });

  it("sends only the notes the sentences cite", () => {
    const ask = consistencyRequest(sentences.slice(1, 2), input);
    expect(ask.user).toContain('"ref":"n1"');
    expect(ask.user).not.toContain('"ref":"n2"');
    expect(ask.user).not.toContain('"ref":"n3"');
  });
});

describe("the consistency answer", () => {
  const entry = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    id: "s3",
    with: "s2",
    text: "By Kim's later count, about 35 people were let go.",
    refs: ["n2"],
    ...extra,
  });

  it("reads a clash with its new words and the refs that state them", () => {
    expect(readClashes(JSON.stringify({ clashes: [entry()] }), ids)).toEqual([
      { id: "s3", with: "s2", text: "By Kim's later count, about 35 people were let go.", refs: [2] },
    ]);
    expect(readClashes('Here: {"clashes":[]} done', ids)).toEqual([]);
  });

  it("is undefined for an answer that is no object with a list of clashes", () => {
    for (const answer of ["", "no clashes", '{"clashes":"none"}', '{"verdicts":[]}', "{not json}"]) {
      expect(readClashes(answer, ids)).toBeUndefined();
    }
  });

  it("skips an id the page lacks, a clash with itself, empty or many-sentence words, and a second entry for an id", () => {
    const answer = JSON.stringify({
      clashes: [
        entry({ id: "s9" }),
        entry({ with: "s9" }),
        entry({ with: "s3" }),
        entry({ text: "" }),
        entry({ text: "One. Two." }),
        entry({ text: "A <b>tag</b> sentence." }),
        entry({ text: `${"x".repeat(500)}.` }),
        entry(),
        entry({ text: "Another account of it." }),
      ],
    });
    expect(readClashes(answer, ids)?.map((each) => each.text)).toEqual(["By Kim's later count, about 35 people were let go."]);
  });

  it("strips citations from the words and keeps refs of the form nN only, five at most", () => {
    const clashes = readClashes(
      JSON.stringify({ clashes: [entry({ text: "About 35 people were let go.[^n2]", refs: ["n2", "x", 4, "n2", "n3", "n4", "n5", "n6", "n7"] })] }),
      ids,
    );
    expect(clashes?.[0]?.text).toBe("About 35 people were let go.");
    expect(clashes?.[0]?.refs).toEqual([2, 3, 4, 5, 6]);
  });

  it("holds at most six clashes", () => {
    const many = Array.from({ length: 9 }, (_, at) => entry({ id: `s${at + 10}`, text: `Sentence ${at}.` }));
    const wide = new Set([...ids, ...many.map((each) => each.id as string)]);
    expect(readClashes(JSON.stringify({ clashes: many }), wide)).toHaveLength(CONSISTENCY_MAX_REWRITES);
  });
});
