// The person's family on their Mepedia, as code from the facts that state it: read from facts in every phrasing an import brings, carried by the
// person's own page and each relative's, and written into the article as box rows, typed links both ways and (where the prose says none of it) a
// Family section, beside what a writer wrote, which stands.
import { deriveArticle } from "@sylo/mepedia/article";
import { infoboxView } from "@sylo/mepedia/infobox";
import { relation } from "@sylo/mepedia/relations";
import { describe, expect, it } from "vitest";
import { EXTRACT_INSTRUCTION, extractRequest, FAMILY_KEYS_LINE, PREFERENCE_CLAIM_LINE } from "./extract.ts";
import { electPages } from "./page-articles.ts";
import { FAMILY_SECTION_TITLE, withFamily } from "./page-family.ts";
import { forgetNotes } from "./page-gate.ts";
import type { Note, NoteSubject, Page } from "./store.ts";
import { YOU_PAGE_ADDRESS } from "./store.ts";
import { SWEEP_INSTRUCTION, WHOLE_DAY_INSTRUCTION, WHOLE_DAY_INSTRUCTION_NAMED } from "./sweep.ts";

const LENA: NoteSubject = { name: "Lena", kind: "person" };
const ADA: NoteSubject = { name: "Ada Brandt", kind: "person" };
const THEO: NoteSubject = { name: "Theo", kind: "person" };
const NAMES = { person: "Mira" };

function note(id: number, text: string, about?: readonly NoteSubject[], extra: Partial<Note> = {}): Note {
  return { id, at: 1000 + id, by: "import", text, version: 1, importance: 0.9, ...(about === undefined ? {} : { about }), ...extra };
}

function page(address: string, title: string, extra: Partial<Page> = {}): Page {
  return {
    id: `page-${address.replace("/", "-")}`.padEnd(22, "x"),
    address,
    title,
    article: "",
    version: 2,
    by: "sylo",
    at: 1,
    pins: [],
    conflicts: 0,
    ...extra,
  };
}

/** A spouse and two children, as another AI's memory states them (made-up people), and a few facts of each. */
const FAMILY: readonly Note[] = [
  note(1, "Lena is Mira's wife.", [LENA]),
  note(2, "Mira has two kids, Ada Brandt and Theo.", [ADA, THEO], { key: "child" }),
  note(3, "Lena keeps bees on the roof.", [LENA], { importance: 0.6 }),
  note(4, "Ada Brandt started school in September 2024.", [ADA], { importance: 0.6 }),
  note(5, "Theo loves drawing dinosaurs.", [THEO], { importance: 0.4 }),
  note(6, "Lena and Mira met at university in 2009.", [LENA], { importance: 0.7 }),
  note(7, "Ada Brandt learns the violin on Saturdays.", [ADA], { importance: 0.5 }),
  note(8, "Theo is in kindergarten.", [THEO], { importance: 0.6 }),
  note(9, "Mira lives in Toronto."),
  note(10, "Mira works as a product manager."),
];

const PAGES: readonly Page[] = [page(YOU_PAGE_ADDRESS, "Mira"), page("person/lena", "Lena"), page("person/ada-brandt", "Ada Brandt")];

function electedFor(subject: "you" | string) {
  const { elected } = electPages(FAMILY, PAGES, [], NAMES, [], { writer: 2 });
  return elected.find((each) => (subject === "you" ? each.subject === "you" : each.subject !== "you" && each.subject.name === subject));
}

describe("the family on the person's own page", () => {
  it("files every relative the facts state on the person's page, with the bond and the page each has", () => {
    const own = electedFor("you");
    expect(own?.family?.map(({ ref, name, bond, word, address }) => ({ ref, name, bond, word, address }))).toEqual([
      { ref: 1, name: "Lena", bond: "partner", word: "wife", address: "person/lena" },
      { ref: 2, name: "Ada Brandt", bond: "child", word: "child", address: "person/ada-brandt" },
      { ref: 2, name: "Theo", bond: "child", word: "child", address: undefined },
    ]);
    // the facts that state them are among the ones the writer reads, so the rows' citations stand at the gate
    expect(own?.notes.map((each) => each.id)).toEqual(expect.arrayContaining([1, 2]));
  });

  it("writes the box rows, the typed links and a Family section a writer left out, cited by the facts", () => {
    const own = electedFor("you");
    expect(own).toBeDefined();
    const writer = ["[fact based_in]: <Toronto [^n9]>", "", "Mira is a product manager.[^n10] Mira lives in Toronto.[^n9]"].join("\n");
    const written = withFamily(writer, own as NonNullable<typeof own>);
    const derived = deriveArticle(written);
    expect(derived.ok).toBe(true);
    const fact = (key: string) => derived.facts.find((each) => each.predicate === key);
    expect(fact("partner")).toMatchObject({ value: "[[person/lena|Lena]]", citations: ["n1"] });
    expect(fact("children")).toMatchObject({ value: "[[person/ada-brandt|Ada Brandt]]; Theo", citations: ["n2"] });
    expect(fact("based_in")?.value).toBe("Toronto");
    const rows = derived.links.filter((link) => link.origin === "row").map((link) => `${link.relation} ${link.target.type}/${link.target.slug}`);
    expect(rows).toEqual(["partner-of person/lena", "parent-of person/ada-brandt"]);
    const family = derived.sections.find((section) => section.title === FAMILY_SECTION_TITLE);
    expect(family?.text).toContain("[[person/lena|Lena]] is Mira's wife.[^n1]");
    expect(family?.text).toContain("Theo is Mira's child.[^n2]");
    // the box draws them in the template's rows
    const box = infoboxView("you", derived.infobox, Date.UTC(2026, 10, 17));
    expect(box.rows.map((row) => row.label)).toEqual(expect.arrayContaining(["Partner", "Children", "Lives in"]));
    // written in once: writing the family into what has it changes nothing
    expect(withFamily(written, own as NonNullable<typeof own>)).toBe(written);
  });

  it("leaves what the writer wrote of the family as it is, and adds no section where the prose tells of them", () => {
    const own = electedFor("you") as NonNullable<ReturnType<typeof electedFor>>;
    const writer = [
      "[fact partner]: <Lena [^n1]>",
      "",
      "Mira is a product manager in Toronto.[^n10][^n9]",
      "",
      "## Personal life",
      "",
      "Mira is married to [[person/lena|Lena]].[^n1]",
    ].join("\n");
    const derived = deriveArticle(withFamily(writer, own));
    expect(derived.facts.find((each) => each.predicate === "partner")?.value).toBe("Lena");
    expect(derived.sections.map((section) => section.title)).toEqual(["Personal life"]);
    expect(derived.facts.find((each) => each.predicate === "children")?.value).toBe("[[person/ada-brandt|Ada Brandt]]; Theo");
  });

  it("writes no section in the second person: without the person's name, the rows alone", () => {
    // facts kept while no name was held are said to the person
    const said = [note(1, "Lena is your wife.", [LENA]), note(2, "You have two kids, Ada Brandt and Theo.", [ADA, THEO]), note(9, "You live in Toronto.")];
    const { elected } = electPages(said, PAGES, [], {}, [], { writer: 2 });
    const own = elected.find((each) => each.subject === "you");
    const written = withFamily("Someone keeps notes here.[^n9]", own as NonNullable<typeof own>);
    expect(deriveArticle(written).sections).toEqual([]);
    expect(written).toContain("[fact partner]:");
  });

  it("states no family for an ended partner, a friend, or a fact that matters little", () => {
    const notes = [
      note(1, "Lea is Mira's ex-wife.", [{ name: "Lea", kind: "person" }]),
      note(2, "Tom is Mira's best friend.", [{ name: "Tom", kind: "person" }]),
      note(3, "Sara is Mira's sister.", [{ name: "Sara", kind: "person" }], { importance: 0.4 }),
      note(4, "Mira lives in Toronto."),
    ];
    const own = electPages(notes, [page(YOU_PAGE_ADDRESS, "Mira")], [], NAMES, [], { writer: 2 }).elected.find((each) => each.subject === "you");
    expect(own?.family).toBeUndefined();
  });
});

describe("the family a typed fact states", () => {
  it("puts the child its value names in the Children row, never the other parent the sentence names first", () => {
    const notes = [note(2, "Mira has two kids with Lena: Ada and Theo.", [LENA, ADA, THEO], { key: "child", value: "Ada" }), note(9, "Mira lives in Toronto.")];
    const own = electPages(notes, [page(YOU_PAGE_ADDRESS, "Mira")], [], NAMES, [], { writer: 2 }).elected.find((each) => each.subject === "you");
    expect(own?.family?.map(({ name, bond }) => ({ name, bond }))).toEqual([{ name: "Ada Brandt", bond: "child" }]);
    const derived = deriveArticle(withFamily("Mira lives in Toronto.[^n9]", own as NonNullable<typeof own>));
    expect(derived.facts.find((each) => each.predicate === "children")?.value).toBe("Ada Brandt");
    expect(derived.facts.find((each) => each.predicate === "partner")).toBeUndefined();
  });
});

describe("a family fact forgotten", () => {
  it("takes its box row, its link and its Family sentence with it, and the next rewrite does not bring them back", () => {
    const own = electedFor("you") as NonNullable<ReturnType<typeof electedFor>>;
    const written = withFamily("Mira is a product manager.[^n10] Mira lives in Toronto.[^n9]", own);
    expect(written).toContain("[fact children]:");
    const forgotten = forgetNotes(page(YOU_PAGE_ADDRESS, "Mira", { article: written }), new Set([2]), 5000);
    if (forgotten?.outcome !== "kept") {
      throw new Error("the page was not kept");
    }
    const cut = deriveArticle(forgotten.page.article);
    expect(cut.facts.find((each) => each.predicate === "children")).toBeUndefined();
    expect(cut.links.filter((link) => link.origin === "row").map((link) => link.relation)).toEqual(["partner-of"]);
    const section = cut.sections.find((each) => each.title === FAMILY_SECTION_TITLE)?.text ?? "";
    expect(section).toContain("Mira's wife");
    expect(section).not.toContain("Ada");
    expect(section).not.toContain("Theo");
    // the next pass is handed the notes without it: nothing of the children is written in again
    const left = FAMILY.filter((each) => each.id !== 2);
    const again = electPages(left, [{ ...forgotten.page }, ...PAGES.slice(1)], [], NAMES, [], { writer: 2 }).elected.find((each) => each.subject === "you");
    const rewritten = deriveArticle(withFamily(forgotten.page.article, again as NonNullable<typeof again>));
    expect(rewritten.facts.find((each) => each.predicate === "children")).toBeUndefined();
    expect(rewritten.links.some((link) => link.relation === "parent-of")).toBe(false);
    expect(rewritten.citations).not.toContain("n2");
  });

  it("cites every relative a list row names, so forgetting the fact of the sixth cuts the row", () => {
    const brothers = ["Sam", "Max", "Leo", "Kai", "Finn", "Jay"];
    const notes = [...brothers.map((name, at) => note(21 + at, `${name} is Mira's brother.`, [{ name, kind: "person" }])), note(9, "Mira lives in Toronto.")];
    const own = electPages(notes, [page(YOU_PAGE_ADDRESS, "Mira")], [], NAMES, [], { writer: 2 }).elected.find((each) => each.subject === "you");
    const written = withFamily("Mira lives in Toronto.[^n9]", own as NonNullable<typeof own>);
    const row = deriveArticle(written).facts.find((each) => each.predicate === "siblings");
    expect(row?.value).toBe(brothers.join("; "));
    expect(row?.citations).toEqual(brothers.map((_, at) => `n${21 + at}`));
    const forgotten = forgetNotes(page(YOU_PAGE_ADDRESS, "Mira", { article: written }), new Set([26]), 5000);
    if (forgotten?.outcome !== "kept") {
      throw new Error("the page was not kept");
    }
    const article = forgotten.page.article;
    expect(deriveArticle(article).facts.find((each) => each.predicate === "siblings")).toBeUndefined();
    expect(article).not.toContain("Jay");
  });
});

describe("the family on a relative's page", () => {
  it("says how they stand to the person and links back, with the relation the far end reads", () => {
    const lena = electedFor("Lena") as NonNullable<ReturnType<typeof electedFor>>;
    expect(lena.family?.map(({ ref, bond, word }) => ({ ref, bond, word }))).toEqual([{ ref: 1, bond: "partner", word: "wife" }]);
    const derived = deriveArticle(withFamily("Lena keeps bees.[^n3]", lena));
    expect(derived.facts.find((each) => each.predicate === "subject_connection")).toMatchObject({ value: "Mira's wife", citations: ["n1"] });
    expect(derived.links.filter((link) => link.origin === "row").map((link) => [link.relation, `${link.target.type}/${link.target.slug}`])).toEqual([
      ["partner-of", YOU_PAGE_ADDRESS],
    ]);
    const ada = electedFor("Ada Brandt") as NonNullable<ReturnType<typeof electedFor>>;
    const theirs = deriveArticle(withFamily("Ada Brandt started school in 2024.[^n4]", ada));
    expect(theirs.facts.find((each) => each.predicate === "subject_connection")?.value).toBe("Mira's child");
    const back = theirs.links.find((link) => link.origin === "row");
    // the person's page links Ada as `parent-of`; Ada's links back as `child-of`, its inverse
    expect(back?.relation).toBe("child-of");
    expect(relation("parent-of")?.inverse).toBe(back?.relation);
  });

  it("keeps a Relation row the writer wrote", () => {
    const lena = electedFor("Lena") as NonNullable<ReturnType<typeof electedFor>>;
    const derived = deriveArticle(withFamily("[fact subject_connection]: <Mira's spouse [^n1]>\n\nLena keeps bees.[^n3]", lena));
    expect(derived.facts.find((each) => each.predicate === "subject_connection")?.value).toBe("Mira's spouse");
  });
});

describe("a large batch of mixed facts", () => {
  it("files the family facts of an import of fifty-odd lines on the person's page, beside their own, and the rest on each subject", () => {
    const own: Note[] = Array.from({ length: 48 }, (_, at) =>
      note(
        100 + at,
        [`Mira wants to run a marathon in ${2027 + (at % 3)}.`, `Mira reads about urban design.`, `Mira saves for a house in Toronto.`][at % 3] as string,
        undefined,
        {
          importance: 0.6,
          claim: at % 3 === 1 ? "preference" : "plan",
        },
      ),
    );
    const { elected } = electPages([...FAMILY, ...own], PAGES, [], NAMES, [], { writer: 2 });
    const mine = elected.find((each) => each.subject === "you");
    expect(mine?.notes.map((each) => each.id)).toEqual(expect.arrayContaining([1, 2, 9, 10, 100, 147]));
    expect(mine?.family?.length).toBe(3);
    // each relative with facts enough has a page of their own
    expect(elected.filter((each) => each.subject !== "you").map((each) => (each.subject as NoteSubject).name)).toEqual(
      expect.arrayContaining(["Lena", "Ada Brandt"]),
    );
  });
});

describe("lab's reading types the family by key and keeps a preference to a taste", () => {
  it("tells an import and the night's whole day, in lab alone", () => {
    for (const filing of [false, true]) {
      for (const person of [undefined, "Mira"]) {
        const lab = extractRequest("Lena is my wife.", [], person, filing, [], true).system;
        expect(lab).toContain(FAMILY_KEYS_LINE);
        expect(lab).toContain(PREFERENCE_CLAIM_LINE);
        const plain = extractRequest("Lena is my wife.", [], person, filing).system;
        expect(plain).not.toContain(FAMILY_KEYS_LINE);
      }
    }
    expect(EXTRACT_INSTRUCTION).not.toContain(PREFERENCE_CLAIM_LINE);
    expect(WHOLE_DAY_INSTRUCTION).toContain(FAMILY_KEYS_LINE);
    expect(WHOLE_DAY_INSTRUCTION_NAMED).toContain(PREFERENCE_CLAIM_LINE);
    expect(SWEEP_INSTRUCTION).not.toContain(FAMILY_KEYS_LINE);
  });
});
