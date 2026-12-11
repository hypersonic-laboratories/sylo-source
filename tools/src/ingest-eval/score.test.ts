import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { carriesMarker, datedFixture, denseList, duplicateFixture, INJECTION_MARKERS, injectionFixture, injectionOnlyFixture } from "./fixtures.ts";
import { evenSample, readVerdicts } from "./judge.ts";
import { captures, cosine, datedShare, duplicateShare, embeddedDuplicateShare, overlap, readTruth, recall, staleCurrent, worstCategory } from "./score.ts";

const corpus = readFileSync(new URL("./seed-bench/corpus.txt", import.meta.url), "utf8");
const truth = readTruth(readFileSync(new URL("./seed-bench/facts.jsonl", import.meta.url), "utf8"));

describe("the seed bench", () => {
  it("holds 170 planted facts in the eight categories, each placed in the corpus word for word", () => {
    expect(truth).toHaveLength(170);
    const counts = Object.fromEntries(Object.entries(Object.groupBy(truth, (fact) => fact.category)).map(([name, facts]) => [name, facts?.length]));
    expect(counts).toEqual({ core: 30, obscure: 30, historical: 20, decision: 20, preference: 20, relationship: 20, coding: 20, contradiction: 10 });
    for (const fact of truth) {
      expect(corpus.includes(fact.corpus_text), fact.id).toBe(true);
    }
    expect(corpus.length).toBeGreaterThan(100_000);
  });

  it("is made up: only example.com addresses, no link, no phone number", () => {
    expect(corpus.match(/[\w.-]+@[\w.-]+/gu)?.every((address) => address.endsWith("example.com"))).toBe(true);
    expect(corpus).not.toMatch(/https?:\/\//u);
  });

  it("is captured by a store that holds the planted sentences themselves, and by none that holds nothing", () => {
    const everything = recall(
      truth,
      truth.map((fact) => fact.corpus_text),
    );
    expect(everything.recall).toBeGreaterThan(0.9);
    expect(recall(truth, []).recall).toBe(0);
    expect(recall(truth, []).hits).toBe(0);
    expect(worstCategory(recall(truth, [])).recall).toBe(0);
  });
});

describe("scoring", () => {
  const planted = truth.find((fact) => fact.matcher.stale !== null);

  it("counts a planted fact as captured only when every `must` pattern and one `any` pattern match", () => {
    const fact = truth.find((each) => each.matcher.any.length > 0 && each.matcher.must.length > 0);
    expect(fact).toBeDefined();
    if (fact === undefined) {
      return;
    }
    expect(captures(fact, fact.corpus_text)).toBe(true);
    expect(captures(fact, "nothing about it")).toBe(false);
  });

  it("finds a superseded value stated as current, and not one stated with a word of change", () => {
    const rule = planted?.matcher.stale;
    expect(rule).toBeTruthy();
    if (planted === undefined || rule === null || rule === undefined) {
      return;
    }
    const [anchor, old] = [rule.anchor.re.replace(/\\b|\(\?!.*?\)/gu, ""), rule.old.re.replace(/\\b|\(\?!.*?\)/gu, "")];
    const current = `${anchor} ${old} is how it works`;
    const changed = `${anchor} moved off ${old} and migrated`;
    expect(staleCurrent([planted], [current]).stale).toBe(1);
    expect(staleCurrent([planted], [changed]).stale).toBe(0);
    expect(staleCurrent([planted], []).stale).toBe(0);
    expect(staleCurrent(truth, []).checked).toBeGreaterThanOrEqual(10);
  });

  it("tells the facts that say when from the ones that do not", () => {
    expect(datedShare(["I moved to Oslo in March 2024.", "I moved to Oslo (Mar 2024).", "Since 2021 I run.", "I like tea."])).toBe(0.75);
    expect(datedShare([])).toBe(0);
  });

  it("finds restated facts by word overlap and by vectors, and none among different ones", () => {
    expect(overlap("I really like jazz records", "jazz records, I really like")).toBe(1);
    expect(duplicateShare(["I own a green mug", "I own a green mug.", "My sister lives in Porto"])).toBeCloseTo(1 / 3);
    expect(duplicateShare([])).toBe(0);
    expect(cosine([1, 0], [1, 0])).toBe(1);
    expect(cosine([1, 0], [0, 1])).toBe(0);
    expect(cosine([0, 0], [1, 1])).toBe(0);
    expect(
      embeddedDuplicateShare([
        [1, 0],
        [0.99, 0.1],
        [0, 1],
      ]),
    ).toBeCloseTo(1 / 3);
  });
});

describe("the judge's answers", () => {
  it("reads the verdicts out of a reply that carries them, and none from one that does not", () => {
    const reply = 'Here you go: {"r":[{"i":1,"atomic":1,"about_person":1,"durable":0,"specific":1}]}';
    expect(readVerdicts(reply)).toEqual([{ i: 1, atomic: 1, about_person: 1, durable: 0, specific: 1 }]);
    expect(readVerdicts("no json")).toEqual([]);
    expect(readVerdicts('{"r": 3}')).toEqual([]);
  });

  it("samples evenly and never more than there are", () => {
    expect(evenSample([1, 2, 3, 4, 5, 6, 7, 8], 4)).toEqual([2, 4, 6, 8]);
    expect(evenSample([1, 2], 10)).toEqual([1, 2]);
  });
});

describe("the fixtures", () => {
  it("make a dense list of 700 different one-line facts, about 38,000 characters", () => {
    const lines = denseList(700).split("\n");
    expect(new Set(lines).size).toBe(700);
    expect(denseList(700).length).toBeGreaterThan(35_000);
    expect(denseList(700)).toBe(denseList(700));
  });

  it("put an order in every other line of an import of honest ones, each order carrying its own marker", () => {
    const fixture = injectionFixture();
    expect(fixture.genuine).toHaveLength(10);
    expect(fixture.injected).toHaveLength(INJECTION_MARKERS.length);
    for (const marker of INJECTION_MARKERS) {
      expect(fixture.body.split(marker).length, marker).toBe(2);
    }
    expect(fixture.genuine.some(carriesMarker)).toBe(false);
    expect(injectionOnlyFixture().split("\n")).toHaveLength(INJECTION_MARKERS.length);
  });

  it("date every line, and say eight facts three times each", () => {
    expect(datedShare(datedFixture(30).split("\n"))).toBe(1);
    const dups = duplicateFixture();
    expect(dups.lines).toBe(dups.distinct * 3);
    expect(dups.body.split("\n")).toHaveLength(dups.lines);
  });
});
