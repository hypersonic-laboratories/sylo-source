// The person's page and the pages that are theirs link each other (./links), so a person's own page lists connections and the globe
// draws a line out from you. A real account reads like this: "Jamie is your sister" makes a page with a Relation row, "Hollowmere Laboratories
// is your company" is the person's own fact.

import { subjectKey } from "@sylo/protocol/client/keeping";
import { describe, expect, it } from "vitest";
import type { Relation } from "../relationship";
import { YOU } from "../types";
import { derivedEntries } from "./derived";
import type { ArticleRead } from "./source";

const NOW = Date.UTC(2026, 9, 21, 12);
const read = (address: string, title: string, article: string): ArticleRead =>
  ({ store: "s1", page: `p-${address}`, address, title, version: 1, by: "sylo", at: NOW, pins: 0, conflicts: 0, article }) as unknown as ArticleRead;

// a page your Sylo kept for a subject whose notes alone make none: it is a page, with no row or link of its own
const plain = (name: string, kind = "person"): ArticleRead => read(`${kind}/${name.toLowerCase()}`, name, `${name} is somebody.[^n1]`);

const note = (id: string, text: string, ...about: [string, string][]) => ({
  id,
  text,
  at: NOW - 60_000,
  about: about.map(([kind, name]) => ({ kind: kind as "person", name })),
});
/** A note whose writer states what its main subject is to the person: the only thing that ties a page to them. */
const stated = (relation: Relation, id: string, text: string, ...about: [string, string][]) => ({ ...note(id, text, ...about), relation });

describe("the person's own page", () => {
  it("links the pages a fact of theirs names, and each links back", () => {
    const pages = derivedEntries(
      [
        note("n1", "Lumen is your company.", ["org", "Lumen"]),
        note("n2", "Lumen is a design studio", ["org", "Lumen"]),
        note("n3", "Lumen has an office in Lisbon", ["org", "Lumen"]),
      ],
      NOW,
    );
    const lumen = pages.find((page) => page.name === "Lumen");
    expect(pages.find((page) => page.id === YOU)?.links.map((link) => link.to)).toEqual([lumen?.id]);
    expect(lumen?.links.map((link) => link.to)).toEqual([YOU]);
  });

  it("links the people and places a fact told to the person names, though the fact is theirs too", () => {
    const pages = derivedEntries(
      [
        stated("knows", "n1", "You work at Lumen with Ana.", ["person", "Ana"], ["org", "Lumen"]),
        stated("sibling", "n2", "Ana's sister is Bea.", ["person", "Ana"], ["person", "Bea"]),
      ],
      NOW,
    );
    const ana = pages.find((page) => page.name === "Ana");
    const bea = pages.find((page) => page.name === "Bea");
    expect(pages.find((page) => page.id === YOU)?.links.map((link) => link.to)).toEqual([ana?.id]);
    expect(bea?.links.map((link) => link.to)).toEqual([ana?.id]);
  });

  it("links no one from the words of a note: the same notes with no relation stated tie no page to the person or to each other", () => {
    for (const text of ["You work at Lumen with Ana.", "Ana is your sister.", "저는 아나와 함께 일해요.", "Ana's sister is Bea."]) {
      const pages = derivedEntries([note("n1", text, ["person", "Ana"], ["person", "Bea"])], NOW);
      expect(pages.find((page) => page.id === YOU)?.links, text).toEqual([]);
      expect(pages.find((page) => page.name === "Bea")?.links, text).toEqual([]);
    }
  });

  it("links what a long fact of theirs ties them to, and of a relation only the one it relates", () => {
    const pages = derivedEntries(
      [
        {
          ...note("n1", `Your company is Hollowmere Laboratories. ${"It makes games in Wexby. ".repeat(6)}`, ["org", "Hollowmere Laboratories"]),
          importance: 90,
        },
        {
          ...stated(
            "sibling",
            "n2",
            "Jamie is your sister, works at Sorriso Clinic in Lisbon.",
            ["person", "Jamie"],
            ["org", "Sorriso Clinic"],
            ["place", "Lisbon"],
          ),
          importance: 90,
        },
        note("n3", "Sorriso Clinic is a dental clinic", ["org", "Sorriso Clinic"]),
        note("n3b", "Sorriso Clinic opens at nine", ["org", "Sorriso Clinic"]),
        note("n4", "Lisbon is in Portugal", ["place", "Lisbon"]),
        note("n4b", "Lisbon has trams", ["place", "Lisbon"]),
      ],
      NOW,
    );
    const id = (name: string) => pages.find((page) => page.name === name)?.id;
    const you = pages.find((page) => page.id === YOU);
    expect(you?.lines.map((line) => line.id)).toEqual(expect.arrayContaining(["n1", "n2"]));
    const links = you?.links.map((link) => link.to) ?? [];
    expect(links).toContain(id("Hollowmere Laboratories"));
    expect(links).toContain(id("Jamie"));
    expect(links).not.toContain(id("Lisbon"));
    expect(links).not.toContain(id("Sorriso Clinic"));
  });

  it("leaves a place or company in another person's sentence out: Lisbon is where Jamie works, not where the person is", () => {
    const pages = derivedEntries(
      [
        stated(
          "sibling",
          "n1",
          "Jamie is your sister, works at Sorriso Clinic in Lisbon.",
          ["person", "Jamie"],
          ["org", "Sorriso Clinic"],
          ["place", "Lisbon"],
        ),
        note("n2", "Sorriso Clinic is a dental clinic", ["org", "Sorriso Clinic"]),
        note("n2b", "Sorriso Clinic opens at nine", ["org", "Sorriso Clinic"]),
        note("n3", "Lisbon is in Portugal", ["place", "Lisbon"]),
        note("n3b", "Lisbon has trams", ["place", "Lisbon"]),
        stated("knows", "n4", "You work at Lumen with Ana.", ["person", "Ana"], ["org", "Lumen"]),
        stated("works-at", "n4b", "You work at Lumen.", ["org", "Lumen"]),
        note("n5", "Lumen is a design studio", ["org", "Lumen"]),
        note("n5b", "Lumen has an office in Porto", ["org", "Lumen"]),
      ],
      NOW,
    );
    const id = (name: string) => pages.find((page) => page.name === name)?.id;
    const you = pages.find((page) => page.id === YOU)?.links.map((link) => link.to) ?? [];
    expect(you).toContain(id("Jamie"));
    expect(you).toContain(id("Ana"));
    expect(you).toContain(id("Lumen"));
    expect(you).not.toContain(id("Lisbon"));
    expect(you).not.toContain(id("Sorriso Clinic"));
    expect(pages.find((page) => page.name === "Lisbon")?.links.map((link) => link.to)).toContain(id("Jamie"));
  });

  it("links a page whose box states how it stands to the person (the Relation row), and no other", () => {
    const articles = {
      written: (key: string) =>
        key === subjectKey("Jamie")
          ? read("person/jamie", "Jamie", "[fact subject_connection]: <Your sister [^n1]>\n\nJamie is Maya's sister.[^n1]")
          : key === subjectKey("Ana")
            ? plain("Ana")
            : undefined,
      keyOf: () => undefined,
    };
    const pages = derivedEntries(
      [note("n1", "Jamie is your sister.", ["person", "Jamie"]), note("n2", "Ana works at Lumen", ["person", "Ana"])],
      NOW,
      undefined,
      articles,
    );
    const jamie = pages.find((page) => page.name === "Jamie");
    const ana = pages.find((page) => page.name === "Ana");
    expect(pages.find((page) => page.id === YOU)?.links.map((link) => link.to)).toEqual([jamie?.id]);
    expect(jamie?.links.map((link) => link.to)).toEqual([YOU]);
    expect(ana?.links).toEqual([]);
  });

  it("leaves a page whose Relation row is another page's out: Tom is Jamie's partner, not the person's", () => {
    const articles = {
      written: (key: string) =>
        key === subjectKey("Tom")
          ? read("person/tom", "Tom", "[fact subject_connection]: <[[person/jamie|Jamie]]'s partner [^n1]>\n\nTom is Jamie's partner.[^n1]")
          : key === subjectKey("Jamie")
            ? plain("Jamie")
            : undefined,
      keyOf: () => undefined,
    };
    const pages = derivedEntries([note("n1", "Jamie's partner is Tom.", ["person", "Jamie"], ["person", "Tom"])], NOW, undefined, articles);
    expect(pages.find((page) => page.id === YOU)?.links).toEqual([]);
    // naming two people in one note states no tie between them: the note carries no relation
    expect(pages.find((page) => page.name === "Tom")?.links).toEqual([]);
  });

  it("keeps the links the notes already make, once each", () => {
    const articles = {
      written: (key: string) =>
        key === subjectKey("Tom")
          ? read("person/tom", "Tom", "[fact subject_connection]: <Your colleague [^n1]>\n\nTom is a colleague.[^n1]")
          : key === subjectKey("Jamie")
            ? plain("Jamie")
            : undefined,
      keyOf: () => undefined,
    };
    const pages = derivedEntries([stated("knows", "n1", "Jamie's colleague is Tom.", ["person", "Jamie"], ["person", "Tom"])], NOW, undefined, articles);
    const tom = pages.find((page) => page.name === "Tom");
    const jamie = pages.find((page) => page.name === "Jamie");
    expect(tom?.links.map((link) => link.to).sort()).toEqual([jamie?.id, YOU].sort());
  });

  it("does not connect a person to somebody a fact only names: liking Kanye West's music is no relationship", () => {
    const pages = derivedEntries(
      [
        note("n1", "You like Kanye West's music.", ["person", "Kanye West"]),
        note("n2", "You have been listening to Kanye West a lot.", ["person", "Kanye West"]),
        stated("sibling", "n3", "Jamie is your sister.", ["person", "Jamie"]),
      ],
      NOW,
    );
    const jamie = pages.find((page) => page.name === "Jamie");
    const kanye = pages.find((page) => page.name === "Kanye West");
    expect(pages.find((page) => page.id === YOU)?.links.map((link) => link.to)).toEqual([jamie?.id]);
    expect(kanye?.links).toEqual([]);
  });

  it("connects two people named in one note only where the note says how", () => {
    const pages = derivedEntries(
      [
        note("n1", "Kanye West and Pete Davidson were on the same show.", ["person", "Kanye West"], ["person", "Pete Davidson"]),
        stated("knows", "n2", "Ana's colleague is Bea.", ["person", "Ana"], ["person", "Bea"]),
        note("n3", "Cal and Dee are colleagues, as Ana's sister is Bea.", ["person", "Cal"], ["person", "Dee"]),
      ],
      NOW,
    );
    const link = (a: string, b: string) => pages.find((page) => page.name === a)?.links.some((each) => each.to === pages.find((page) => page.name === b)?.id);
    expect(link("Kanye West", "Pete Davidson")).toBe(false);
    expect(link("Ana", "Bea")).toBe(true);
    expect(link("Cal", "Dee")).toBe(false);
  });

  it("has no links where no fact is theirs and no box says so", () => {
    const pages = derivedEntries([note("n1", "Jamie's partner is Tom.", ["person", "Jamie"], ["person", "Tom"])], NOW);
    expect(pages.find((page) => page.id === YOU)?.links).toEqual([]);
  });
});

describe("a page's own article", () => {
  const lumenNotes = [
    note("n10", "Lumen is a design studio in Lisbon", ["org", "Lumen"]),
    note("n11", "Lumen won an award", ["org", "Lumen"]),
    note("n12", "Lumen hired two designers", ["org", "Lumen"]),
  ];
  const articleFor = (name: string, text: string) => ({
    written: (key: string) => {
      if (key === subjectKey(name)) return read(`person/${name.toLowerCase()}`, name, text);
      // the others of the account are pages your Sylo kept, for their notes make none on their own
      const other = ["Bea", "Lumen"].find((each) => subjectKey(each) === key);
      return other === undefined ? undefined : plain(other, other === "Lumen" ? "org" : "person");
    },
    keyOf: () => undefined,
  });

  it("links the page a row of its box links, though no fact names them both", () => {
    const pages = derivedEntries(
      [note("n1", "Ana is a designer", ["person", "Ana"]), ...lumenNotes],
      NOW,
      undefined,
      articleFor("Ana", "[fact workplace]: <[[org/lumen|Lumen]] [^n1]>\n\nAna is a designer.[^n1]"),
    );
    const ana = pages.find((page) => page.name === "Ana");
    const lumen = pages.find((page) => page.name === "Lumen");
    expect(ana?.links.map((link) => link.to)).toEqual([lumen?.id]);
    expect(lumen?.links.map((link) => link.to)).toEqual([ana?.id]);
  });

  it("links the page a row of its box names in plain words, and no page its prose names: a sentence states no relationship", () => {
    const pages = derivedEntries(
      [note("n1", "Ana is a designer", ["person", "Ana"]), note("n2", "Bea is a friend", ["person", "Bea"]), ...lumenNotes],
      NOW,
      undefined,
      articleFor("Ana", "[fact workplace]: <Lumen [^n1]>\n\nAna is a designer and a friend of [[person/bea|Bea]].[^n1]"),
    );
    const ana = pages.find((page) => page.name === "Ana");
    expect(ana?.links.map((link) => link.to)).toEqual([pages.find((page) => page.name === "Lumen")?.id]);
  });

  it("links a person an article only names by a typed row or a box row, and none by what its sentences say", () => {
    const named = (text: string) =>
      derivedEntries(
        [note("n1", "Ana is a designer", ["person", "Ana"]), note("n2", "Bea is a person", ["person", "Bea"])],
        NOW,
        undefined,
        articleFor("Ana", `[link knows]: <person/bea [^n1]>\n\nAna is a designer.[^n1]\n\n${text}`),
      ).find((page) => page.name === "Ana")?.links;
    const prose = (text: string) =>
      derivedEntries(
        [note("n1", "Ana is a designer", ["person", "Ana"]), note("n2", "Bea is a person", ["person", "Bea"])],
        NOW,
        undefined,
        articleFor("Ana", `Ana is a designer.[^n1]\n\n${text}`),
      ).find((page) => page.name === "Ana")?.links;
    expect(named("Ana listens to music by [[person/bea|Bea]].[^n1]")).toHaveLength(1);
    for (const text of [
      "Ana listens to music by [[person/bea|Bea]].[^n1]",
      "Ana is a friend of [[person/bea|Bea]].[^n1]",
      "Ana's doctor is [[person/bea|Dr. Bea Lee]].[^n1]",
      "Ana trabaja con [[person/bea|Bea]].[^n1]",
    ]) {
      expect(prose(text), text).toEqual([]);
    }
  });

  it("names no page where the words are no page's, or a row isn't one that holds a page", () => {
    const pages = derivedEntries(
      [note("n1", "Ana is a designer", ["person", "Ana"]), ...lumenNotes],
      NOW,
      undefined,
      articleFor("Ana", "[fact employer_note]: <Lumen [^n1]>\n\nAna is a designer.[^n1]"),
    );
    expect(pages.find((page) => page.name === "Ana")?.links).toEqual([]);
  });
});
