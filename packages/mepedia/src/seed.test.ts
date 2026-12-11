import { describe, expect, it } from "vitest";

import { formatAddress } from "./address.ts";
import { deriveArticle } from "./article.ts";
import { expandNames, hasNameToken } from "./names.ts";
import {
  dayWords,
  legacySyloArticle,
  OWN_PAGE_IMPORTANCE,
  pageTitleFor,
  SEED_NOTE_IMPORTANCE,
  SYLO_GUIDE_ADDRESS,
  SYLO_PAGE_ADDRESS,
  seedNotes,
  seedYouTokens,
  syloArticle,
  withSyloName,
  YOU_PAGE_ADDRESS,
  youArticle,
} from "./seed.ts";
import {
  GUIDE_ADDRESSES,
  GUIDE_PAGES,
  GUIDE_SOURCE,
  isLockedAddress,
  LEGACY_POD_GUIDE,
  LEGACY_PRODUCT_GUIDE,
  PERSONAL_HEADING,
  SYLO_GUIDE,
} from "./seed-guide.ts";
import { citationsIn, splitSentences } from "./sentences.ts";
import { hasSecondPerson, voiceProblems } from "./voice.ts";

const NAMES = { person: "Jack", sylo: "Max" };
const YOU_IDS = { started: 1, role: 2 };
const SYLO_IDS = { hatched: 3, role: 4, named: 5 };

/** Every note id a guide page's article cites, one per key in the order given. */
function guideIds(notes: Readonly<Record<string, string>>): Record<string, number> {
  return Object.fromEntries(Object.keys(notes).map((key, at) => [key, at + 1]));
}

describe("the seed pages", () => {
  it("says on the person's page too that they named their Sylo and chose its look, once that note is kept, citing it", () => {
    const named = youArticle("2026-10-20", { ...YOU_IDS, named: 9 }, NAMES) ?? "";
    expect(named).toContain("Jack named Max and chose how Max looks.[^n9]");
    expect(voiceProblems(named, "Jack")).toEqual([]);
    expect(youArticle("2026-10-20", YOU_IDS, NAMES)).not.toContain("[^n9]");
    // a Sylo that goes by Sylo is not said to be named
    expect(youArticle("2026-10-20", { ...YOU_IDS, named: 9 }, { person: "Jack", sylo: "Sylo" })).toContain("Jack chose how their Sylo looks.[^n9]");
  });

  it("keeps the first revision's Sylo page for an account that has not moved: it says what the old role note says and links the guide page it has", () => {
    const ids = { role: 1, named: 2, hatched: 3 };
    const named = legacySyloArticle("2026-10-23", ids, { person: "Jack", sylo: "Max" });
    expect(named).toContain("Max is the first [[concept/sylo-product|Sylo]] Jack created.[^n1]");
    expect(named).not.toContain("primary");
    expect(legacySyloArticle("2026-10-23", ids, { person: "Jack" })).toContain("is Jack's first [[concept/sylo-product|Sylo]].[^n1]");
    expect(syloArticle("2026-10-23", ids, { person: "Jack", sylo: "Max" })).toContain("primary");
  });

  it("reads a day in words and refuses what isn't a day", () => {
    expect(dayWords("2026-10-20")).toBe("Oct 20, 2026");
    expect(dayWords("2026-02-30")).toBeUndefined();
    expect(dayWords("yesterday")).toBeUndefined();
    expect(seedNotes("2026-13-01")).toBeUndefined();
  });

  it("writes a day one way, as the rest of Mepedia does: no seed note or article says it as 20 October 2026", () => {
    const notes = seedNotes("2026-10-20");
    const written = [
      ...Object.values(notes?.you ?? {}),
      ...Object.values(notes?.sylo ?? {}),
      youArticle("2026-10-20", YOU_IDS, NAMES) ?? "",
      syloArticle("2026-10-20", SYLO_IDS, NAMES) ?? "",
    ].join("\n");
    expect(written).toContain("Oct 20, 2026");
    expect(written).not.toMatch(/\b\d{1,2} (Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{4}\b/);
  });

  it("puts your Sylo's page at an address no name can move", () => {
    expect(SYLO_PAGE_ADDRESS).toBe("concept/your-sylo");
  });

  it("writes the person's article as an encyclopedia does: third person, by name, a lead that says what the subject is", () => {
    const you = youArticle("2026-10-20", YOU_IDS, NAMES) ?? "";
    const derived = deriveArticle(you);
    expect(derived.ok).toBe(true);
    expect(derived.problems.filter((problem) => problem.kind === "refusal")).toEqual([]);
    expect(derived.summary).toBe("Jack is the main user of Max, a Sylo, and the main subject of this Mepedia.");
    expect(voiceProblems(you, "Jack")).toEqual([]);
    // Jack's page links Max's and the page that says what Sylo is
    expect(derived.wikilinks.map((link) => formatAddress(link.target)).sort()).toEqual([SYLO_GUIDE_ADDRESS, SYLO_PAGE_ADDRESS].sort());
    expect(derived.infobox.map((row) => row.predicate)).toEqual(["member_since"]);
    expect(you).toContain("[^n1]");
  });

  it("writes your Sylo's article as an encyclopedia does: what the Sylo is, by name, and the page that says what a Sylo is linked", () => {
    const sylo = syloArticle("2026-10-20", SYLO_IDS, NAMES) ?? "";
    const derived = deriveArticle(sylo);
    expect(derived.ok).toBe(true);
    expect(derived.problems.filter((problem) => problem.kind === "refusal")).toEqual([]);
    expect(derived.summary).toBe("Max is Jack's primary Sylo.");
    expect(voiceProblems(sylo, "Max")).toEqual([]);
    expect(derived.lead).toContain("Jack texts Max to take care of life admin.");
    expect(derived.lead).toContain("Max hatched on Oct 20, 2026, and Jack named Max and chose how Max looks.");
    // it leads with whose Sylo it is and what a Sylo is: both pages are one tap away
    expect(derived.wikilinks.map((link) => formatAddress(link.target))).toEqual([YOU_PAGE_ADDRESS, SYLO_GUIDE_ADDRESS]);
    expect(derived.lead).not.toMatch(/the one \w+ (talks|texts) to/i);
    expect(
      derived.infobox
        .map((row) => row.predicate)
        .sort()
        .join(),
    ).toBe("since,subject_connection");
    expect(sylo).toContain("[^n5]");
  });

  it("names nobody it does not know: no name given, the person is the person and the Sylo is this Sylo, still third person with a lead that defines", () => {
    const you = youArticle(undefined, { role: 2 }, { sylo: "Max" }) ?? "";
    const sylo = syloArticle(undefined, { role: 4, named: 5 }, { sylo: "Max" }) ?? "";
    expect(deriveArticle(you).summary).toBe("The owner is the main user of Max, a Sylo, and the main subject of this Mepedia.");
    expect(deriveArticle(sylo).summary).toBe("Max is the main user's primary Sylo.");
    expect(voiceProblems(you, "The owner")).toEqual([]);
    expect(voiceProblems(sylo, "Max")).toEqual([]);
    expect(voiceProblems(syloArticle(undefined, { role: 4, named: 5 }) ?? "", "This Sylo")).toEqual([]);
  });

  it("does not say Sylo twice of a Sylo that goes by Sylo", () => {
    const names = { person: "Maya", sylo: "Sylo" };
    const you = deriveArticle(youArticle("2026-10-20", YOU_IDS, names) ?? "");
    const sylo = deriveArticle(syloArticle("2026-10-20", SYLO_IDS, names) ?? "");
    expect(you.summary).toBe("Maya is the main user of Sylo and the main subject of this Mepedia.");
    expect(sylo.summary).toBe("Sylo is Maya's primary Sylo.");
    expect(voiceProblems(youArticle("2026-10-20", YOU_IDS, names) ?? "", "Maya")).toEqual([]);
    expect(voiceProblems(syloArticle("2026-10-20", SYLO_IDS, names) ?? "", "Sylo")).toEqual([]);
    expect(you.wikilinks.map((link) => formatAddress(link.target))).toEqual([SYLO_PAGE_ADDRESS]);
    expect(sylo.wikilinks.map((link) => formatAddress(link.target))).toEqual([YOU_PAGE_ADDRESS, SYLO_GUIDE_ADDRESS]);
  });

  it("holds a name to a name: markup in one is read as plain words, never as a link, a footnote or a row", () => {
    const sylo = syloArticle(undefined, { role: 4, named: 5 }, { person: "Jo [[x]] ^n9\n[fact a]: <b>", sylo: "Max|*" }) ?? "";
    const derived = deriveArticle(sylo);
    expect(derived.ok).toBe(true);
    expect(derived.wikilinks.map((link) => formatAddress(link.target))).toEqual([YOU_PAGE_ADDRESS, SYLO_GUIDE_ADDRESS]);
    expect(derived.facts.map((fact) => fact.predicate)).toEqual(["subject_connection"]);
  });

  it("does not let a name split a sentence: a stop in one is plain words, so every sentence still ends in its citation", () => {
    const sylo = syloArticle(undefined, { role: 4, named: 5 }, { person: "Jo", sylo: "Hey? Wow!" }) ?? "";
    const derived = deriveArticle(sylo);
    expect(derived.ok).toBe(true);
    for (const sentence of splitSentences(derived.lead)) {
      expect(citationsIn(sentence).length, sentence).toBeGreaterThan(0);
    }
  });

  it("leaves out what it does not know: no day, no dated note, and an article that still parses and cites every sentence", () => {
    expect(seedNotes(undefined)?.you).toEqual({ role: "You are the main user of your Sylo, and the subject of this Mepedia." });
    expect(seedNotes(undefined)?.sylo.hatched).toBeUndefined();
    const you = youArticle(undefined, { role: 2 }, NAMES) ?? "";
    const sylo = syloArticle(undefined, { role: 4, named: 5 }, NAMES) ?? "";
    expect(you).not.toMatch(/\d{4}/);
    expect(sylo).not.toMatch(/\d{4}/);
    for (const article of [you, sylo]) {
      const derived = deriveArticle(article);
      expect(derived.ok).toBe(true);
      expect(derived.problems.filter((problem) => problem.kind === "refusal")).toEqual([]);
    }
    expect(deriveArticle(sylo).infobox.map((row) => row.predicate)).toEqual(["subject_connection"]);
    // the infobox row names the person, as the article does: an encyclopedia never says "you"
    expect(deriveArticle(sylo).infobox[0]?.value).toBe("Works for Jack");
    expect(
      hasSecondPerson(
        deriveArticle(sylo)
          .infobox.map((row) => row.value)
          .join(" "),
        [],
      ),
    ).toBe(false);
  });

  it("says the seed notes of the person by their name, as every fact is, and to them while they have given none", () => {
    expect(seedNotes("2026-10-20", "Jack")).toEqual({
      you: { started: "Jack started their Sylo on Oct 20, 2026.", role: "Jack is the main user of their Sylo, and the subject of this Mepedia." },
      sylo: {
        hatched: "Jack's Sylo hatched on Oct 20, 2026.",
        role: "Jack's primary Sylo is the one Jack texts to take care of life admin.",
        named: "Jack named their Sylo and chose how it looks.",
      },
    });
    for (const text of [...Object.values(seedNotes("2026-10-20", "Jack")?.you ?? {}), ...Object.values(seedNotes("2026-10-20", "Jack")?.sylo ?? {})]) {
      expect(hasSecondPerson(text)).toBe(false);
      expect(text).not.toMatch(/Max/);
    }
  });

  it("writes the person's own starter notes as tokens, by code, so a rename follows them", () => {
    expect(seedYouTokens("2026-10-20")).toEqual({ started: "{user} started using {sylo} on Oct 20, 2026.", role: "{user} is the main user of {sylo}." });
    expect(seedNotes("2026-10-20", "Jack", "Max", true)?.you).toEqual({
      started: "Jack started using Max on Oct 20, 2026.",
      role: "Jack is the main user of Max.",
    });
  });

  it("keeps no name of their Sylo in the notes the pages rest on, so its rename never leaves a stale fact; nor theirs before they give it", () => {
    const notes = seedNotes("2026-10-20");
    for (const text of [...Object.values(notes?.you ?? {}), ...Object.values(notes?.sylo ?? {})]) {
      expect(text).not.toMatch(/Jack|Max/);
    }
    expect(notes?.sylo.role).toBe("Your primary Sylo is the one you text to take care of life admin for you.");
    expect(SEED_NOTE_IMPORTANCE).toBe(1);
    expect(OWN_PAGE_IMPORTANCE).toBe(100);
  });

  it("titles the two pages by the names held now, and leaves every other page alone", () => {
    expect(pageTitleFor({ address: "person/you", title: "You" }, NAMES)).toBe("Jack");
    expect(pageTitleFor({ address: SYLO_PAGE_ADDRESS, title: "Your Sylo" }, NAMES)).toBe("Max");
    expect(pageTitleFor({ address: "person/ana", title: "Ana" }, NAMES)).toBe("Ana");
    expect(pageTitleFor({ address: "person/you", title: "You" }, { person: "  " })).toBe("You");
    expect(pageTitleFor({ address: SYLO_PAGE_ADDRESS, title: "Your Sylo" }, {})).toBe("Your Sylo");
  });

  it("draws your Sylo's label as its name", () => {
    expect(withSyloName("Your Sylo is the one you text.", "Max")).toBe("Max is the one you text.");
    expect(withSyloName("Your Sylo is the one you text.", undefined)).toBe("Your Sylo is the one you text.");
    // a name with a dollar sign is drawn as it is written
    expect(withSyloName("Your Sylo is the one you text.", "Mr $& $$ $'")).toBe("Mr $& $$ $' is the one you text.");
  });
});

describe("the pages as templates of the names' tokens", () => {
  const cases = [
    ["Jack and Max", { person: "Jack", sylo: "Max" }],
    ["a long name", { person: "Jack Kim", sylo: "Pip the Second" }],
    ["a Sylo that goes by Sylo", { person: "Jack", sylo: "Sylo" }],
    ["a possessive-looking name", { person: "May", sylo: "Will" }],
  ] as const;
  const made = (names: { person?: string; sylo?: string }, tokens: boolean) => ({
    you: youArticle("2026-10-20", { ...YOU_IDS, named: 5 }, { ...names, tokens }),
    sylo: syloArticle("2026-10-20", SYLO_IDS, { ...names, tokens }),
    legacy: legacySyloArticle("2026-10-20", SYLO_IDS, { ...names, tokens }),
  });

  it.each(cases)("is the very same article as the words, said with {user} and {sylo} where a name stands: %s", (_label, names) => {
    const words = made(names, false);
    const template = made(names, true);
    for (const key of ["you", "sylo", "legacy"] as const) {
      expect(template[key]).toBeDefined();
      expect(hasNameToken(template[key] as string)).toBe(true);
      expect(expandNames(template[key] as string, names)).toBe(words[key]);
    }
  });

  it("follows a rename: the template read with the new names is the article written for them, apart from words that depend on a plain name", () => {
    const template = made({ person: "Jack", sylo: "Max" }, true);
    const renamed = made({ person: "Mia Lee", sylo: "Pip" }, false);
    expect(expandNames(template.you as string, { person: "Mia Lee", sylo: "Pip" })).toBe(renamed.you);
    expect(expandNames(template.sylo as string, { person: "Mia Lee", sylo: "Pip" })).toBe(renamed.sylo);
  });

  it("holds no name where a token stands, and the Sylo page opens '{sylo} is {user}'s primary Sylo' beside the links", () => {
    const template = made(NAMES, true);
    expect(template.sylo).not.toContain("Jack");
    expect(template.sylo).not.toContain("Max");
    expect(template.you).not.toContain("Jack");
    expect(template.you).not.toContain("Max");
    expect(template.sylo).toContain(`{sylo} is [[${YOU_PAGE_ADDRESS}|{user}]]'s primary [[${SYLO_GUIDE_ADDRESS}|Sylo]].`);
    expect(template.you).toContain(`{user} is the main user of [[${SYLO_PAGE_ADDRESS}|{sylo}]]`);
  });

  it("puts a token only for a name that is given: with none, the article says the main user and this Sylo, as before", () => {
    expect(made({}, true)).toEqual(made({}, false));
    const only = made({ person: "Jack" }, true);
    expect(only.sylo).toContain("This Sylo is [[person/you|{user}]]'s primary");
    expect(hasNameToken(only.sylo as string)).toBe(true);
  });

  it("is never a search of words: the words around a name that looks like another word are untouched", () => {
    // a person called May writing about May: the template has a token only where the template put the name
    const names = { person: "May", sylo: "Max" };
    const template = syloArticle("2026-05-03", SYLO_IDS, { ...names, tokens: true }) as string;
    expect(template).toContain("hatched on May 3, 2026");
    expect(expandNames(template, names)).toBe(syloArticle("2026-05-03", SYLO_IDS, names));
    expect(expandNames(template, { person: "Mia", sylo: "Max" })).toContain("hatched on May 3, 2026");
  });
});

describe("the reference pages every Mepedia starts with", () => {
  it("has one page titled Sylo, a concept at an address of its own, and no page of the pod", () => {
    expect(SYLO_GUIDE.address).toBe("concept/sylo");
    expect(GUIDE_PAGES.map((page) => page.key)).toEqual(["sylo"]);
    expect(SYLO_GUIDE.subject).toEqual({ name: "Sylo", kind: "concept" });
    // your Sylo's own page is another page: the label that stays and the page that says what Sylo is never meet
    expect(SYLO_GUIDE.address).not.toBe(SYLO_PAGE_ADDRESS);
    expect(GUIDE_PAGES.map((page) => page.address)).not.toContain(LEGACY_POD_GUIDE.address);
  });

  it("keeps the product page apart from a person's own Sylo by address, whatever they call it", () => {
    // a person's own Sylo that goes by the word "Sylo" is drawn under its own title, so no two pages share the title of the one that says what Sylo is
    expect(pageTitleFor({ address: SYLO_PAGE_ADDRESS, title: "Your Sylo" }, { sylo: "Sylo" })).toBe("Your Sylo");
    expect(pageTitleFor({ address: SYLO_PAGE_ADDRESS, title: "Your Sylo" }, { sylo: "Juno" })).toBe("Juno");
    expect(SYLO_GUIDE.address).not.toBe(SYLO_PAGE_ADDRESS);
    expect(new Set(GUIDE_PAGES.map((guide) => guide.subject.name)).size).toBe(GUIDE_PAGES.length);
    // the pages made before (the pod's, the one titled Sylo (Product)) keep their addresses, and are still recognised as a guide's
    expect(GUIDE_ADDRESSES).toEqual(expect.arrayContaining([SYLO_GUIDE.address, LEGACY_POD_GUIDE.address, LEGACY_PRODUCT_GUIDE.address]));
    expect(LEGACY_PRODUCT_GUIDE.address).not.toBe(SYLO_GUIDE.address);
    expect(isLockedAddress(SYLO_GUIDE.address)).toBe(true);
    expect(isLockedAddress(LEGACY_PRODUCT_GUIDE.address)).toBe(false);
    expect(isLockedAddress(SYLO_PAGE_ADDRESS)).toBe(false);
  });

  it("cites every sentence to a note, all of them to one built-in source called About Sylo", () => {
    expect(GUIDE_SOURCE).toEqual({ kind: "document", key: "sylo-guide", title: "About Sylo" });
    for (const page of GUIDE_PAGES) {
      const ids = guideIds(page.notes);
      const article = page.article(ids) ?? "";
      const derived = deriveArticle(article);
      expect(derived.ok).toBe(true);
      expect(derived.problems.filter((problem) => problem.kind === "refusal")).toEqual([]);
      // one note a sentence, every one of them cited
      expect(derived.citations.toSorted()).toEqual(
        Object.values(ids)
          .map((id) => `n${id}`)
          .sort(),
      );
      for (const sentence of article.split(/(?<=\])\s+|\n+/).filter((line) => line !== "" && !line.startsWith("##"))) {
        expect(sentence).toMatch(/\[\^n\d+\]$/);
      }
    }
  });

  it("writes it as an encyclopedia article: the subject's name opens a lead that says what it is, in the third person", () => {
    const article = SYLO_GUIDE.article(guideIds(SYLO_GUIDE.notes)) ?? "";
    expect(voiceProblems(article, "Sylo")).toEqual([]);
    const derived = deriveArticle(article);
    expect(derived.summary).toMatch(/^Sylo is a privacy-focused personal AI that a person texts to keep track of things for them/);
  });

  it("covers the core features, privacy and how it differs from other AI apps as sections of the one page", () => {
    const sylo = deriveArticle(SYLO_GUIDE.article(guideIds(SYLO_GUIDE.notes)) ?? "");
    expect(sylo.lead).toMatch(/primary Sylo/);
    expect(sylo.sections.map((section) => section.title)).toEqual(["Core features", "Privacy", "How it differs from other AI apps"]);
    expect(sylo.wikilinks).toEqual([]);
  });

  it("is plain: privacy-focused, self-hosted or in the cloud, and claims neither that data stays on the device nor how chats reach a model", () => {
    const text = Object.values(SYLO_GUIDE.notes).join(" ");
    expect(SYLO_GUIDE.notes.intro).toMatch(/^Sylo is a privacy-focused personal AI/);
    expect(text).toMatch(/self-hosted or run in the cloud/);
    expect(text).not.toMatch(/on (?:their|the person's|your) own device|stays on|never leaves|end-to-end/i);
    expect(text).not.toMatch(/servers|model providers|read(?:s)? the person's messages/i);
    expect(text).toMatch(/do(?:es)? not (?:use chats to )?train|train models|train their models/);
  });

  it("puts the person's own facts about Sylo in a section below the canonical text, each cited", () => {
    const ids = guideIds(SYLO_GUIDE.notes);
    const canonical = SYLO_GUIDE.article(ids) ?? "";
    const withPersonal = SYLO_GUIDE.article(ids, [{ id: 900, text: "Jack builds Sylo." }]) ?? "";
    expect(withPersonal.startsWith(canonical.trimEnd())).toBe(true);
    expect(withPersonal).toContain(`## ${PERSONAL_HEADING}`);
    expect(withPersonal).toMatch(/Jack builds Sylo\.\[\^n900\]/);
    expect(canonical).not.toContain(PERSONAL_HEADING);
  });

  it("is not written when a note it needs is missing, and uses no dash, no banned label for the being and no second person", () => {
    expect(SYLO_GUIDE.article({})).toBeUndefined();
    const everything = GUIDE_PAGES.flatMap((page) => [page.article(guideIds(page.notes)) ?? "", ...Object.values(page.notes)]).join("\n");
    expect(everything).not.toMatch(/[–—]/);
    expect(everything).not.toMatch(/\b(?:agent|assistant|chatbot|bot|machine)s?\b/i);
    expect(everything).not.toMatch(/\b(?:you|your)\b/i);
  });

  it("keeps each note as one plain sentence: a note holds no link, no footnote and no heading", () => {
    for (const page of GUIDE_PAGES) {
      for (const text of Object.values(page.notes)) {
        expect(text).not.toMatch(/\[\[|\]\]|\[\^|^#/);
        expect(text.length).toBeLessThan(400);
        expect(text).toMatch(/[.]$/);
      }
    }
  });
});

describe("voiceProblems", () => {
  it("names what an encyclopedia does not do", () => {
    expect(voiceProblems("You are the person your Sylo works for.[^n1]", "Jack")).toEqual(["lead_not_a_definition", "second_person"]);
    expect(voiceProblems("Ana Souza is your sister.[^n1]", "Ana Souza")).toEqual(["second_person"]);
    expect(voiceProblems("Ana Souza (born 1990) is a designer.[^n1]", "Ana Souza")).toEqual([]);
    expect(voiceProblems("Ana Souza is a designer — a good one.[^n1]", "Ana Souza")).toEqual(["dash"]);
    expect(voiceProblems("", "Ana")).toEqual(["no_lead"]);
    // a name that holds a second-person word is a name; a bare "you" is not
    expect(voiceProblems("Someone Like You is a song Jo loves.[^n1]", "Someone Like You")).toEqual([]);
    expect(voiceProblems("Yours is the first Sylo Jo created.[^n1]", "Yours")).toEqual([]);
    expect(voiceProblems("Someone Like You is a song that you love.[^n1]", "Someone Like You")).toEqual(["second_person"]);
    expect(hasSecondPerson("You like it.", ["You"])).toBe(true);
    // a note's own words in quotation marks stay as they were said
    expect(voiceProblems('Ana Souza is a designer who says "you should try it".[^n1]', "Ana Souza")).toEqual([]);
  });
});
