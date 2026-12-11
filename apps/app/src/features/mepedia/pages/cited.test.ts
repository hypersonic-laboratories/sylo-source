// A fact shows once on a page: which notes the drawn article cites, which are left for "Also noted", and which notes a sentence opens.
import { describe, expect, it } from "vitest";
import { factsListed, factsNotes, factsPages } from "../noted/dev-facts";
import { alsoNoted, citedNotes, inFootnoteOrder, noteOf, sentencesOf } from "./cited";
import { writtenOf } from "./written";
import { blocksOf } from "./written-view";

const ARTICLE = [
  "[fact role]: <Product designer [^n6]>",
  "",
  "**Ana Souza** is a product designer.[^n6] She is vegetarian,[^n4] and likes the back room.[^n5][^n7] You booked a dinner.[^t3] Nothing here.",
].join("\n");

const written = writtenOf(
  { store: "s", page: "AAECAwQFBgcICQoLDA0ODw", address: "person/ana", title: "Ana", article: ARTICLE, version: 1, by: "sylo", at: 0, pins: 0, conflicts: 0 },
  () => undefined,
);

describe("the notes an article cites", () => {
  it("names a note only by a note citation", () => {
    expect(noteOf("n12")).toBe("12");
    expect(noteOf("t3")).toBeUndefined();
    expect(noteOf("w1")).toBeUndefined();
    expect(noteOf("n0")).toBeUndefined();
    expect(noteOf("nope")).toBeUndefined();
  });

  it("counts a row's note only beside prose that cites, so an article of rows alone leaves its facts listed", () => {
    const rows = writtenOf(
      {
        store: "s",
        page: "AAECAwQFBgcICQoLDA0ODw",
        address: "place/kyoto",
        title: "Kyoto",
        article: "[fact subject_connection]: <Your planned trip [^n4]>",
        version: 1,
        by: "sylo",
        at: 0,
        pins: 0,
        conflicts: 0,
      },
      () => undefined,
    );
    expect(rows.derived.citations).toEqual(["n4"]);
    expect(citedNotes(rows, true, true).size).toBe(0);
    expect(alsoNoted([{ id: "4" }], citedNotes(rows, true, true))).toEqual(["4"]);
    // with a cited sentence beside it, a row's note is still not said twice
    const both = writtenOf(
      {
        store: "s",
        page: "AAECAwQFBgcICQoLDA0ODw",
        address: "place/kyoto",
        title: "Kyoto",
        article: "[fact subject_connection]: <Your planned trip [^n4]>\n\nA trip in October.[^n5]",
        version: 1,
        by: "sylo",
        at: 0,
        pins: 0,
        conflicts: 0,
      },
      () => undefined,
    );
    expect([...citedNotes(both, true, true)].sort()).toEqual(["4", "5"]);
  });

  it("counts the rows' and the sentences' notes, each once, and none where nothing is drawn or the source gives no numbers", () => {
    expect([...citedNotes(written, true, true)].sort()).toEqual(["4", "5", "6", "7"]);
    expect(citedNotes(written, false, true).size).toBe(0);
    expect(citedNotes(written, true, false).size).toBe(0);
    expect(citedNotes(undefined, true, true).size).toBe(0);
  });
});

describe("Also noted", () => {
  const lines = [{ id: "4" }, { id: "5" }, { id: "8" }, { id: "9", sensitive: true as const }, { id: "6", sensitive: true as const }];

  it("lists the notes no sentence cites, and every sensitive one, in the page's order", () => {
    expect(alsoNoted(lines, new Set(["4", "5", "6"]))).toEqual(["8", "9", "6"]);
  });

  it("lists every note where the article cites none", () => {
    expect(alsoNoted(lines, new Set())).toEqual(["4", "5", "8", "9", "6"]);
  });

  it("leaves out a note that weighs a little, a fact that is not a page's, and keeps one that weighs more or was never weighed", () => {
    const weighed = [
      { id: "1", importance: 20 },
      { id: "2", importance: 34 },
      { id: "3", importance: 35 },
      { id: "4", importance: 90 },
      { id: "5" },
      { id: "6", importance: 10, sensitive: true as const },
    ];
    expect(alsoNoted(weighed, new Set())).toEqual(["3", "4", "5", "6"]);
    expect(alsoNoted(weighed, new Set(["3", "4", "5"]))).toEqual(["6"]);
  });
});

describe("a sentence opens its fact", () => {
  const numbers = (ref: string) => [({ n4: 1, n5: 2, n6: 3, n7: 2, t3: 4 } as Record<string, number>)[ref] ?? 0];
  const sentences = () => {
    const block = blocksOf(written.derived.lead, written, numbers)[0];
    return sentencesOf(block && "runs" in block ? block.runs : []);
  };

  it("ends a sentence at its citations, so a clause cited on its own opens its own fact", () => {
    expect(sentences().map((sentence) => [sentence.runs.map((run) => run.text).join(""), sentence.facts])).toEqual([
      ["Ana Souza is a product designer.[3]", ["6"]],
      [" She is vegetarian,[1]", ["4"]],
      [" and likes the back room.[2]", ["5", "7"]],
      [" You booked a dinner.[4]", []],
      [" Nothing here.", []],
    ]);
  });

  it("asks for a choice of two where one sentence cites two notes", () => {
    expect(sentences()[2]?.facts).toHaveLength(2);
  });
});

describe("which fact: the choice between a sentence's facts", () => {
  it("lists them as the footnotes number them, not as the page holds them (Porto [2] before coffee [3])", () => {
    // the page holds coffee (3) before Porto (2); the sentence reads Porto[2][3]
    expect(inFootnoteOrder(["3", "2"], { "2": 2, "3": 3 })).toEqual(["2", "3"]);
    expect(inFootnoteOrder(["9", "4", "7"], { "4": 1, "7": 2, "9": 3 })).toEqual(["4", "7", "9"]);
  });

  it("compares numbers, not words ([10] after [9]), keeps the given order for ties, and puts a fact with no number last", () => {
    expect(inFootnoteOrder(["a", "b", "c"], { a: 10, b: 9 })).toEqual(["b", "a", "c"]);
    expect(inFootnoteOrder(["x", "y", "z"], { y: 1 })).toEqual(["y", "x", "z"]);
    expect(inFootnoteOrder(["x", "y"], undefined)).toEqual(["x", "y"]);
  });
});

describe("the facts world the owner opens", () => {
  it("has a cited fact, a sentence that cites two, a stub, a sensitive fact and two likes under Also noted, and a deleted message", () => {
    const notes = factsNotes();
    const ids = notes.map((_, i) => i + 1);
    const page = factsPages()[0];
    const article = typeof page?.article === "function" ? page.article({ about: () => [], unfiled: () => ids }) : "";
    const kept = writtenOf(
      { store: "s", page: "AAECAwQFBgcICQoLDA0ODw", address: "you", title: "You", article, version: 1, by: "sylo", at: 0, pins: 0, conflicts: 0 },
      () => undefined,
    );
    const lines = notes.map((note, i) => ({ id: String(ids[i]), ...(note.sensitive ? { sensitive: true as const } : {}) }));
    expect(alsoNoted(lines, citedNotes(kept, true, true))).toEqual(["5", "6", "7", "8"]);
    expect(
      blocksOf(kept.derived.lead, kept, (ref) => [({ n1: 1, n2: 2, n3: 3 } as Record<string, number>)[ref] ?? 0]).flatMap((block) =>
        ("runs" in block ? sentencesOf(block.runs) : []).map((s) => s.facts),
      ),
    ).toContainEqual(["3", "2"]);
    expect(factsListed(0).filter((source) => source.state === "deleted")).toHaveLength(1);
  });
});
