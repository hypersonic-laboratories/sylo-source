// A person's family in their page's box: read from the page's connections and what the pages say each is to you, every name a link to its page,
// and seen from the other end on a relative's own page. Made-up people throughout.
import { describe, expect, it } from "vitest";

import { relatedGroups } from "./connections";
import { familyRows, type RelatedGroups } from "./family-box";
import { boxOf } from "./own-names";
import type { AboutNote } from "./pages/derive";
import { derivedEntries } from "./pages/derived";
import type { PageEntry } from "./pages/source";
import type { Relation } from "./relationship";
import { YOU } from "./types";

const page = (id: string, name: string, kind: PageEntry["kind"], lines: readonly string[] = [], relation?: Relation): PageEntry => ({
  id,
  kind,
  name,
  ...(relation === undefined ? {} : { relation }),
  ring: 1,
  lines: lines.map((text, i) => ({ id: `${id}-${i}`, text, at: 0 })),
  links: [],
  at: 0,
  second: "",
  preview: "",
});

const you = page(YOU, "You", "person", ["Likes black coffee", "Wants to learn to sail"]);
const lena = page("lena", "Lena Hart", "person", ["Lena Hart is your wife"], "partner");
const theo = page("theo", "Theo Hart", "person", ["Theo Hart is your son, and he is nine"], "child");
const ivy = page("ivy", "Ivy Hart", "person", ["Ivy Hart is your daughter"], "child");
const rosa = page("rosa", "Rosa Hart", "person", ["Rosa Hart is your mother"], "parent");
const tia = page("tia", "Tia Hart", "person", ["Tia Hart is your aunt"], "family");
const pepper = page("pepper", "Pepper", "pet", ["Pepper is your dog"]);

const groups: RelatedGroups = [
  { id: "family", pages: [lena, theo, ivy, rosa, tia].map((each) => ({ page: each })) },
  { id: "lives-with", pages: [{ page: pepper }] },
];
const name = (each: PageEntry) => (each.id === YOU ? "Sam" : each.name);

describe("familyRows", () => {
  it("names your partner, children, parents, the rest of the family and who you live with, each a link to their page", () => {
    const rows = familyRows(you, groups, name);
    expect(rows.map((row) => [row.label, row.runs.map((run) => run.text).join("")])).toEqual([
      ["Partner", "Lena Hart"],
      ["Children", "Theo Hart, Ivy Hart"],
      ["Parents", "Rosa Hart"],
      ["Family", "Tia Hart"],
      ["Lives with", "Pepper"],
    ]);
    expect(rows[1]?.runs.filter((run) => run.page !== undefined).map((run) => run.page)).toEqual(["theo", "ivy"]);
    expect(rows[0]?.said).toBe("Partner. Lena Hart");
  });

  it("names you from the other end on a relative's page: your wife's partner, your son's parent", () => {
    const back: RelatedGroups = [{ id: "family", pages: [{ page: you }] }];
    expect(familyRows(lena, back, name).map((row) => [row.label, row.runs[0]?.text, row.runs[0]?.page])).toEqual([["Partner", "Sam", YOU]]);
    expect(familyRows(theo, back, name).map((row) => row.label)).toEqual(["Parents"]);
    expect(familyRows(rosa, back, name).map((row) => row.label)).toEqual(["Children"]);
  });

  it("leaves to the article the rows it states, and draws none for a page that is no one's", () => {
    const stated = new Set(["partner", "family"]);
    expect(familyRows(you, groups, name, (key) => stated.has(key)).map((row) => row.label)).toEqual(["Children", "Lives with"]);
    expect(familyRows(page("org", "Lumen Works", "org"), groups, name)).toEqual([]);
  });
});

describe("familyRows, from notes that state a relation", () => {
  // facts are kept in the third person by the person's name (@sylo/mepedia/person-voice), as a real import keeps them; the relation is the writer's field
  const note = (id: string, text: string, name: string, relation?: Relation): AboutNote => ({
    id,
    text,
    at: 1,
    importance: 85,
    about: [{ name, kind: "person" }],
    ...(relation === undefined ? {} : { relation }),
  });
  const notes: AboutNote[] = [
    note("1", "Lena Hart is Sam's wife", "Lena Hart", "partner"),
    note("2", "Theo Hart is Sam's son, and he is nine", "Theo Hart", "child"),
    note("3", "Rosa Hart is Sam's mother and lives nearby", "Rosa Hart", "parent"),
    note("4", "Tia Hart is Sam's aunt", "Tia Hart", "family"),
    // the same kind of words with no relation stated, and in another language: nothing is read from them
    note("5", "Cal Reyes is Sam's brother", "Cal Reyes"),
    note("6", "미라는 샘의 아내예요", "미라"),
    { id: "7", text: "Sam likes black coffee", at: 1, importance: 50 },
  ];
  const rowsOf = (pages: readonly PageEntry[], of: PageEntry) =>
    familyRows(of, relatedGroups(of, pages, false), name).map((row) => [row.label, row.runs.map((run) => run.text).join("")]);

  it("puts the people a note states a relation for in your box, and no one else", () => {
    const pages = derivedEntries(notes, 1, undefined, undefined, undefined, "Sam");
    const yours = pages.find((each) => each.id === YOU) as PageEntry;
    expect(rowsOf(pages, yours)).toEqual([
      ["Partner", "Lena Hart"],
      ["Children", "Theo Hart"],
      ["Parents", "Rosa Hart"],
      ["Family", "Tia Hart"],
    ]);
    // and names you from the other end on your wife's page
    const lenas = pages.find((each) => each.name === "Lena Hart") as PageEntry;
    expect(rowsOf(pages, lenas)[0]).toEqual(["Partner", "Sam"]);
  });

  it("shows a relation in a Korean note like any other, and 'brother' or 'wife' in the words of a note with none states nothing", () => {
    const korean = [note("k1", "미라는 샘의 아내예요", "미라", "partner")];
    const pages = derivedEntries(korean, 1, undefined, undefined, undefined, "샘");
    expect(rowsOf(pages, pages.find((each) => each.id === YOU) as PageEntry)).toEqual([["Partner", "미라"]]);
    const bare = derivedEntries(
      [note("b1", "Cal Reyes is Sam's brother", "Cal Reyes"), note("b2", "My wife's lawyer is Dov Alon", "Dov Alon")],
      1,
      undefined,
      undefined,
      undefined,
      "Sam",
    );
    expect(rowsOf(bare, bare.find((each) => each.id === YOU) as PageEntry)).toEqual([]);
  });
});

describe("boxOf, with the page's connections", () => {
  it("puts the family in the person's box beside what the article states, and always says how many facts the page holds", () => {
    const rows = boxOf(you, undefined, { person: "Sam", sylo: "Max" }, 0, "Sam", { related: groups }).rows;
    expect(rows.map((row) => row.label)).toEqual(["Partner", "Children", "Parents", "Family", "Lives with", "Facts"]);
    expect(rows.at(-1)?.runs[0]?.text).toBe("2 facts");
  });
});
