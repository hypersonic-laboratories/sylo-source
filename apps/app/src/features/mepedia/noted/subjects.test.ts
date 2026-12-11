// Who or what a note is about, as the list shows and an import files it: the checks (the protocol's own), and the subjects in use.
import { describe, expect, it } from "vitest";

import type { NotedLine, NotedSubject } from "./source";
import { aboutProblem, nameProblem, readSubjects, sameAbout, subjectsInUse } from "./subjects";

const ana: NotedSubject = { name: "Ana", kind: "person" };
const lisbon: NotedSubject = { name: "Lisbon", kind: "place" };
const trip: NotedSubject = { name: "Lisbon trip", kind: "event" };
const maya: NotedSubject = { name: "Maya", kind: "person" };

const line = (id: string, about?: NotedSubject[]): NotedLine => ({ id, text: `Fact ${id}`, at: 0, by: "sylo", ...(about === undefined ? {} : { about }) });

describe("a subject's name", () => {
  it("is held to a topic's rule: one line, no space at either end, at most 48 characters, well formed", () => {
    expect(nameProblem("Ana")).toBeUndefined();
    expect(nameProblem("A".repeat(48))).toBeUndefined();
    expect(nameProblem("A".repeat(49))).toBe("about_name_too_long");
    // counted as a person counts characters: 48 of a four-byte one is a name
    expect(nameProblem("𝒜".repeat(48))).toBeUndefined();
    expect(nameProblem("Ana\nSilva")).toBe("about_name_malformed");
    expect(nameProblem("Ana Silva")).toBe("about_name_malformed");
    expect(nameProblem(" Ana")).toBe("about_name_malformed");
    expect(nameProblem("Ana\u0007")).toBe("about_name_malformed");
    expect(nameProblem("\ud800")).toBe("about_name_malformed");
  });

  it("is refused where your Sylo would keep no fact about it: nothing once compared, or the person", () => {
    expect(nameProblem("")).toBe("about_name_empty");
    // characters never shown are nothing once compared
    expect(nameProblem("​")).toBe("about_name_empty");
    expect(nameProblem("⁠​")).toBe("about_name_empty");
    for (const you of ["you", "You", "ME", "ｍｅ", "Y​ou"]) expect(nameProblem(you), you).toBe("about_you");
    expect(nameProblem("Yours")).toBeUndefined();
  });
});

// The store answers the first of its checks that applies, in its order (packages/loop's checkedAbout): a name that is nothing once compared
// first, then one too long, then one that isn't one line of text, then the person. The picker says the same of each (review).
describe("a subject's name, checked in the store's order", () => {
  it("is nothing once compared before it is too long or not one line, and too long before it is not one line", () => {
    expect(nameProblem("\u200b".repeat(49))).toBe("about_name_empty");
    expect(nameProblem("\u0007")).toBe("about_name_empty");
    expect(nameProblem(`A\nB${"C".repeat(47)}`)).toBe("about_name_too_long");
    expect(nameProblem("\ud800".repeat(49))).toBe("about_name_too_long");
    // the frame's own refusal of white space at either end comes after the store's, which would trim it
    expect(nameProblem(" ")).toBe("about_name_empty");
    expect(nameProblem("you ")).toBe("about_you");
    expect(nameProblem(" Ana")).toBe("about_name_malformed");
  });
});

describe("a fact's subjects", () => {
  it("are three at most, none twice once compared, each a name a subject may have", () => {
    expect(aboutProblem([])).toBeUndefined();
    expect(aboutProblem([ana, lisbon, trip])).toBeUndefined();
    expect(aboutProblem([ana, lisbon, trip, maya])).toBe("about_too_many");
    expect(aboutProblem([ana, { name: "ANA", kind: "place" }])).toBe("about_twice");
    expect(aboutProblem([ana, { name: "ａｎａ", kind: "org" }])).toBe("about_twice");
    expect(
      aboutProblem([
        { name: "Ana  Silva", kind: "person" },
        { name: "ana silva", kind: "person" },
      ]),
    ).toBe("about_twice");
    expect(aboutProblem([ana, { name: "me", kind: "person" }])).toBe("about_you");
    // a subject's own name is looked at before it is compared with the ones before it
    expect(
      aboutProblem([
        { name: "​", kind: "person" },
        { name: "​", kind: "person" },
      ]),
    ).toBe("about_name_empty");
  });

  it("are held to the frame's own schema: a kind that isn't one of the ten, or a member too many, can't be sent", () => {
    expect(aboutProblem([{ name: "Ana", kind: "friend" as never }])).toBe("about_name_malformed");
    expect(aboutProblem([{ name: "Ana", kind: "Person" as never }])).toBe("about_name_malformed");
  });

  it("are read from a file only where every check passes, and copied to a name and a kind", () => {
    expect(readSubjects([ana, lisbon])).toEqual([ana, lisbon]);
    expect(readSubjects([{ name: "Ana", kind: "person" }])).not.toBe(undefined);
    for (const bad of [
      undefined,
      null,
      "Ana",
      [],
      {},
      [ana, ana],
      [ana, lisbon, trip, maya],
      [{ name: "Ana" }],
      [{ ...ana, extra: 1 }],
      [{ name: "you", kind: "person" }],
    ]) {
      expect(readSubjects(bad), JSON.stringify(bad)).toBeUndefined();
    }
  });

  it("are the same only in the same order, each spelled and of the kind the same", () => {
    expect(sameAbout(undefined, [])).toBe(true);
    expect(sameAbout([ana, lisbon], [ana, lisbon])).toBe(true);
    expect(sameAbout([ana, lisbon], [lisbon, ana])).toBe(false);
    expect(sameAbout([ana], [{ name: "ANA", kind: "person" }])).toBe(false);
    expect(sameAbout([ana], [{ name: "Ana", kind: "pet" }])).toBe(false);
  });
});

describe("the subjects in use", () => {
  const lines = [line("4", [ana, lisbon]), line("3", [ana]), line("2"), line("1", [maya, { name: "LISBON", kind: "place" }])];

  // where two notes spell one subject two ways (kept before one spelling held), the store keeps the lowest-numbered note's: the oldest
  // listed, as the list goes newest first (review)
  it("are the ones the listed facts name, most named first, each once with the oldest listed fact's spelling, as the store keeps it", () => {
    expect(subjectsInUse(lines).map(({ name, kind, count }) => [name, kind, count])).toEqual([
      ["Ana", "person", 2],
      ["LISBON", "place", 2],
      ["Maya", "person", 1],
    ]);
  });
});
