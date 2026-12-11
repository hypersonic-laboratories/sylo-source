import { ownedOrgs } from "@sylo/mepedia/touch";
import { describe, expect, it } from "vitest";
import type { Kind } from "../types";
import { type AboutNote, derivePages } from "./derive";
import { derivedEntries } from "./derived";
import { devNotes } from "./dev-worlds";

import { hadPage, makesPage, WEIGHTY } from "./worthy";

const NOW = Date.UTC(2026, 9, 20, 9, 0);
let made = 0;
function note(text: string, name: string, kind: Kind, extra: Partial<AboutNote> = {}): AboutNote {
  return { id: `n${++made}`, text, at: NOW - made * 1000, about: [{ name, kind }], ...extra };
}
const subject = (name: string, kind: Kind, notes: AboutNote[]) => ({ name, kind, notes });

describe("what makes a page", () => {
  it("is one note for a person or a pet, two for a place, a project, an event or a decision, three for the rest", () => {
    expect(makesPage(subject("Ana", "person", [note("Ana is your friend and vegetarian", "Ana", "person")]))).toBe(true);
    expect(makesPage(subject("Orego", "pet", [note("Orego is your dog", "Orego", "pet")]))).toBe(true);
    const porto = note("You visit Porto on the coast", "Porto", "place");
    expect(makesPage(subject("Porto", "place", [porto]))).toBe(false);
    expect(makesPage(subject("Porto", "place", [porto, note("Porto has a ferry you take", "Porto", "place")]))).toBe(true);
    const lumen = [note("You work at Lumen, which opened in 2019", "Lumen", "org"), note("Lumen is on Queen and you walk there", "Lumen", "org")];
    expect(makesPage(subject("Lumen", "org", lumen.slice(0, 1)))).toBe(false);
    expect(makesPage(subject("Lumen", "org", lumen))).toBe(false);
    expect(makesPage(subject("Lumen", "org", [...lumen, note("Lumen takes cards and you pay with one", "Lumen", "org")]))).toBe(true);
  });

  it("takes one note that matters for a kind that needs two, and one the person wrote for a kind that needs three", () => {
    expect(makesPage(subject("Porto", "place", [note("You are moving to Porto in May", "Porto", "place", { importance: WEIGHTY })]))).toBe(true);
    expect(makesPage(subject("Porto", "place", [note("You think Porto is nice", "Porto", "place", { importance: WEIGHTY - 1 })]))).toBe(false);
    expect(makesPage(subject("Lumen", "org", [note("Lumen is your gym", "Lumen", "org", { by: "you" })]))).toBe(true);
  });

  it("is not made by the person weighing a fact: only writing it themselves is asking for a page", () => {
    // marking a fact "A lot" sets its importance, never who wrote it
    const weighed = { importance: 85 };
    expect(makesPage(subject("Lumen", "org", [note("Maya works at Lumen and you visit her", "Lumen", "org", weighed)]))).toBe(false);
    expect(
      makesPage(
        subject("soju", "concept", [
          note("You prefer soju over wine", "soju", "concept", weighed),
          note("Your favourite restaurant is Casa Lume", "soju", "concept"),
        ]),
      ),
    ).toBe(false);
  });

  it("never makes one of a taste the writer filed as one, and reads no word of a note for one", () => {
    const taste: Partial<AboutNote> = { claim: "preference" };
    expect(makesPage(subject("Guinness", "work", [note("Your favourite beer is Guinness", "Guinness", "work", { by: "you", ...taste })]))).toBe(false);
    const likes = [
      note("You like Casa Lume", "Casa Lume", "org", taste),
      note("You love the patio", "Casa Lume", "org", taste),
      note("You prefer the back room", "Casa Lume", "org", taste),
    ];
    expect(makesPage(subject("Casa Lume", "org", likes))).toBe(false);
    // the same words with no claim stated are not a taste: three notes make the page, in any language
    const said = ["You like Casa Lume", "Te encanta el patio", "뒷방을 더 좋아해요"].map((text) => note(text, "Casa Lume", "org", { by: "you" }));
    expect(makesPage(subject("Casa Lume", "org", said))).toBe(true);
  });

  it("goes by the most lenient kind a name is filed under", () => {
    const filed = [note("Ana is your friend and vegetarian", "Ana", "person"), note("Ana works at Lumen and you visit her", "Ana", "org")];
    expect(makesPage(subject("Ana", "org", filed))).toBe(true);
  });

  it("makes no page of an investor, a city or a publication that a note of research about the person's company names", () => {
    const about = (name: string, kind: Kind, texts: string[]) =>
      texts.map((text) =>
        note(text, name, kind, {
          about: [
            { name, kind },
            { name: "Hollowmere Laboratories", kind: "org" },
          ],
        }),
      );
    const fund = about("Fallowby Fund", "org", [
      "Fallowby Fund invested in Hollowmere Laboratories",
      "Fallowby Fund is a venture firm",
      "Fallowby Fund led the seed round",
    ]);
    const city = about("Wexby", "place", ["Hollowmere Laboratories has an office in Wexby", "Wexby is a city in Ostershire"]);
    const press = about("TechCrunch", "org", ["TechCrunch covered Hollowmere Laboratories", "TechCrunch is a publication", "TechCrunch is read by founders"]);
    expect(makesPage(subject("Fallowby Fund", "org", fund))).toBe(false);
    expect(makesPage(subject("Wexby", "place", [...city, note("Wexby is foggy", "Wexby", "place", { importance: 90 })]))).toBe(false);
    expect(makesPage(subject("TechCrunch", "org", press))).toBe(false);
  });

  it("makes a page of a place the person lives in from one note that matters", () => {
    expect(makesPage(subject("Oakland", "place", [note("You live in Oakland.", "Oakland", "place", { importance: 90 })]))).toBe(true);
  });

  it("makes a page of a product of a company the person owns, and of no one else's", () => {
    const hyper = { name: "Hollowmere Laboratories", kind: "org" } as const;
    const quoll = { name: "QUOLL", kind: "project" } as const;
    const company = note("Hollowmere Laboratories is your company", hyper.name, hyper.kind);
    const product = [
      note("QUOLL, Hollowmere Laboratories' main product, is a browser game", quoll.name, quoll.kind, { about: [quoll, hyper] }),
      note("Hollowmere Laboratories builds QUOLL", quoll.name, quoll.kind, { about: [quoll, hyper] }),
    ];
    expect(makesPage(subject("QUOLL", "project", product), ownedOrgs([company, ...product]))).toBe(true);
    // the same notes, with no company of the person's behind them, are background
    expect(makesPage(subject("QUOLL", "project", product), ownedOrgs(product))).toBe(false);
  });

  it("keeps your Sylo's page and the reference articles whatever their notes", () => {
    expect(makesPage(subject("Your Sylo", "concept", [note("Your Sylo hatched", "Your Sylo", "concept")]))).toBe(true);
    expect(makesPage(subject("Pod", "concept", [note("A pod is a space", "Pod", "concept")]))).toBe(true);
  });
});

describe("the pages the notes make", () => {
  const notes = [
    note("Ana is your friend and vegetarian", "Ana", "person"),
    note("The trip leaves for Porto in May and you booked it", "Porto", "place"),
    note("Dinner at Lumen on Friday is yours to book", "Lumen", "org"),
  ];

  it("leave a subject named once as a fact on You's page, with no page of its own", () => {
    const { pages, you } = derivePages(notes, NOW, undefined, (each) => makesPage(each));
    expect(pages.map((page) => page.name)).toEqual(["Ana"]);
    expect(you.map((each) => each.text)).toEqual(["The trip leaves for Porto in May and you booked it", "Dinner at Lumen on Friday is yours to book"]);
    const entries = derivedEntries(notes, NOW);
    expect(entries.map((page) => page.name)).toEqual(["You", "Ana"]);
    expect(entries[0]?.lines).toHaveLength(2);
  });

  it("keep a page whose subject has an article, and a note that names a page too", () => {
    const written = { keyOf: () => undefined, subscribe: () => () => undefined, written: (key: string) => (key === "lumen" ? ({} as never) : undefined) };
    expect(derivedEntries(notes, NOW, undefined, written as never).map((page) => page.name)).toContain("Lumen");
    const both = [
      note("You and Ana go to Porto in May", "Ana", "person", {
        about: [
          { name: "Ana", kind: "person" },
          { name: "Porto", kind: "place" },
        ],
      }),
    ];
    const { pages } = derivePages(both, NOW, undefined, (each) => makesPage(each));
    expect(pages.map((page) => page.name)).toEqual(["Ana"]);
    expect(pages[0]?.links).toEqual([]);
  });

  it("keeps a page that already exists for a subject the person's life does not touch, and makes no new one", () => {
    const fund = ["Fallowby Fund invested in Hollowmere Laboratories", "Fallowby Fund is a venture firm", "Fallowby Fund led the seed round"].map((text) =>
      note(text, "Fallowby Fund", "org"),
    );
    // a new page needs a note that ties the subject to the person; one that exists is judged by the rule it was made under
    expect(makesPage(subject("Fallowby Fund", "org", fund))).toBe(false);
    expect(hadPage(subject("Fallowby Fund", "org", fund))).toBe(true);
    const source = (kept: { theirs: boolean } | undefined, complete = true) => ({
      keyOf: () => undefined,
      subscribe: () => () => undefined,
      written: () => undefined,
      complete: () => complete,
      kept: () => kept,
    });
    const names = (rows: AboutNote[], articles?: ReturnType<typeof source>) => derivedEntries(rows, NOW, undefined, articles as never).map((page) => page.name);
    // the pages are all read and none is kept for it: it is a new subject, and the stricter rule holds
    expect(names(fund, source(undefined))).toEqual(["You"]);
    // no source of pages, or the list not read in full: a page may exist that is not known yet, and the subject is judged as it always was
    expect(names(fund)).toContain("Fallowby Fund");
    expect(names(fund, source(undefined, false))).toContain("Fallowby Fund");
    // a page kept for it stays while its notes still make one by the old rule, or the person has a stake in it
    expect(names(fund, source({ theirs: false }))).toContain("Fallowby Fund");
    const one = fund.slice(0, 1);
    expect(names(one, source({ theirs: false }))).not.toContain("Fallowby Fund");
    expect(names(one, source({ theirs: true }))).toContain("Fallowby Fund");
    // a page the person has a stake in is drawn whether or not the list has been read in full, as it always was
    expect(names(one, source({ theirs: true }, false))).toContain("Fallowby Fund");
  });
});

describe("the person a fact is about, and the organisation it names only as context", () => {
  const medlyn: AboutNote["about"] = [
    { name: "Medlyn", kind: "person" },
    { name: "Hinge", kind: "org" },
  ];
  const fact = (about: AboutNote["about"], extra: Partial<AboutNote> = {}): AboutNote => ({
    id: `n${++made}`,
    text: "The woman Jack has been seeing from Hinge, four or five times, is named Medlyn.",
    at: NOW,
    about,
    ...extra,
  });
  const pages = (rows: AboutNote[]) => derivedEntries(rows, NOW, undefined, undefined, undefined, "Jack");

  it("files the fact on Medlyn's page, linked to Jack, and makes no page of Hinge", () => {
    for (const rows of [[fact(medlyn, { importance: 90, relation: "knows" })], [fact(medlyn, { importance: 90, by: "you", relation: "knows" })]]) {
      const entries = pages(rows);
      expect(entries.map((page) => page.name)).toEqual(["You", "Medlyn"]);
      const [you, her] = entries;
      expect(her?.lines.map((line) => line.id)).toEqual([rows[0]?.id]);
      // her page and Jack's lead to one another
      expect(her?.links.map((link) => link.to)).toContain(you?.id);
      expect(you?.links.map((link) => link.to)).toContain(her?.id);
    }
  });

  it("ties the first subject of a note to Jack and no other: the relation is the main subject's", () => {
    const reversed = pages([fact([...(medlyn ?? [])].reverse(), { importance: 90, relation: "knows" })]);
    expect(reversed.find((page) => page.name === "Medlyn")?.links.map((link) => link.to) ?? []).not.toContain("you");
    const bare = pages([fact(medlyn, { importance: 90 })]);
    expect(bare.find((page) => page.name === "Medlyn")?.links.map((link) => link.to) ?? []).not.toContain("you");
  });

  it("is a page of Hinge for a person who works there, in a fact about somebody else", () => {
    const works = fact(
      [
        { name: "Hinge", kind: "org" },
        { name: "Medlyn", kind: "person" },
      ],
      { text: "Jack works at Hinge, where Medlyn leads design.", importance: 90 },
    );
    expect(pages([works]).map((page) => page.name)).toContain("Hinge");
  });

  it("never makes Hinge a page of its own for a note the person wrote or edited", () => {
    expect(makesPage(subject("Hinge", "org", [fact(medlyn, { by: "you" })]), new Set(["hinge"]), "Jack")).toBe(false);
    expect(hadPage(subject("Hinge", "org", [fact(medlyn, { by: "you" })]))).toBe(false);
  });

  it("draws the dating world with a page for each person and none for Hinge or Stripe, Medlyn linked to you", () => {
    const entries = derivedEntries(devNotes("dating", NOW), NOW, undefined, undefined, undefined, "Jack");
    expect(entries.map((page) => page.name).sort()).toEqual(["Ana", "Ben", "Medlyn", "You"]);
    const medlyn = entries.find((page) => page.name === "Medlyn");
    expect(medlyn?.kind).toBe("person");
    expect(medlyn?.links.map((link) => link.to)).toContain(entries.find((page) => page.name === "You")?.id);
    // Ana's page holds the fact that she works at Stripe
    expect(entries.find((page) => page.name === "Ana")?.lines).toHaveLength(2);
  });
});
