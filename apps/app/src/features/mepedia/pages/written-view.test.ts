// What a page's screens draw of its written article (./written-view, over ./written): only what the article says, read by the store's own
// parser; the parts each behind what the source has; references numbered as the parser lists citations and each going where it can; the
// person's edit's words for every answer, with the line a refusal names; and a citation chosen, never typed, that the grammar reads.
import { deriveArticle } from "@sylo/mepedia/article";
import type { ListedSource } from "@sylo/protocol/client/frames";
import { describe, expect, it } from "vitest";
import { dayWords, stamp } from "../../things/time";
import { whenWords } from "../sources/view";
import { YOU } from "../types";
import { ARTICLE_PARTS } from "./noted";
import { NO_PARTS, type PageEntry } from "./source";
import { labelsOf, leadOf, readArticle, readDraft, writtenOf } from "./written";
import {
  blocksOf,
  contextOf,
  draftProblem,
  insertCitation,
  mentionsOf,
  newLinking,
  refGroups,
  refusalOf,
  refusalWords,
  runsOf,
  spanWords,
  standingWords,
  type WrittenContext,
  writtenView,
} from "./written-view";

const NOW = Date.UTC(2026, 9, 14, 9, 41, 0);
const DAY = 86_400_000;
const ARTICLE = [
  "[fact role]: <Product designer [^n6]>",
  "[fact based_in]: <Porto [^n5]> {2024-08..}",
  "[fact subject_connection]: <Your oldest friend [^n4]>",
  "[link works-at]: <org/lumen-works [^n6]>",
  "[link knows]: <person/rui [^n4]>",
  "",
  "**Ana Souza** is a product designer at [[org/lumen-works|Lumen Works]].[^n6] She lives in Porto.[^n5]",
  "",
  "## Food",
  "",
  "- Vegetarian[^n4]",
  "  - no fish either",
  "",
  "She likes [[place/casa-lume]].[^t3]",
].join("\n");

const read = (article = ARTICLE) => ({
  store: "store-a",
  page: "AAECAwQFBgcICQoLDA0ODw",
  address: "person/ana-souza",
  title: "Ana Souza",
  article,
  version: 3,
  by: "you" as const,
  at: NOW - 2 * DAY,
  pins: 2,
  conflicts: 1,
});
const IDS: Record<string, string> = { "org/lumen-works": "s-lumen", "place/casa-lume": "s-casa" };
const written = (article = ARTICLE) => writtenOf(read(article), (address) => IDS[address]);

const line = (id: string, text: string, from?: string) => ({ id, text, at: NOW - DAY, ...(from === undefined ? {} : { sources: [{ source: from }] }) });
const ana: PageEntry = {
  id: "s-ana",
  kind: "person",
  name: "Ana Souza",
  ring: 1,
  lines: [line("4", "Ana is vegetarian", "src-chat"), line("5", "Ana lives in Porto", "src-chat"), line("6", "Ana designs at Lumen Works", "src-import")],
  links: [{ to: "s-lumen" }, { to: "s-casa" }],
  at: NOW - DAY,
  second: "Person · 3 facts",
  preview: "Ana is vegetarian",
  article: written(),
};
const lumen: PageEntry = {
  ...ana,
  id: "s-lumen",
  name: "Lumen Works",
  kind: "org",
  lines: [line("7", "Lumen Works moved", "src-file")],
  article: undefined,
  links: [],
};
const casa: PageEntry = { ...ana, id: "s-casa", name: "Casa Lume", kind: "place", lines: [], article: undefined, links: [] };
const PAGES = [ana, lumen, casa];
const CONTEXT: WrittenContext = contextOf([...ana.lines, ...lumen.lines], true, (seq) => (seq === 3 ? NOW - 5 * DAY : undefined));
const SOURCE = { has: ARTICLE_PARTS };

describe("one parser", () => {
  it("reads an article as the store reads it: deriveArticle, once a read, the same facts, links, sections and citations", () => {
    const one = read();
    const derived = readArticle(one);
    expect(readArticle(one)).toBe(derived);
    const store = deriveArticle(ARTICLE);
    expect(derived.facts).toEqual(store.facts);
    expect(derived.links).toEqual(store.links);
    expect(derived.infobox).toEqual(store.infobox);
    expect(derived.sections).toEqual(store.sections);
    expect(derived.citations).toEqual(store.citations);
    // a draft is read by the same function, so what it refuses here the gate refuses there
    expect(readDraft("[fact Diet!]: <x>").problems).toEqual(deriveArticle("[fact Diet!]: <x>").problems);
  });

  it("works a birthday out to an age, and keeps the private rows out of the shown ones", () => {
    const text = ["[fact birthday]: <1992-03-12>", "[fact based_in]: <Porto>", "[fact allergy]: <peanuts; shellfish [^n4]>"].join("\n");
    const you: PageEntry = { ...ana, id: YOU, name: "You", article: written(text) };
    const box = writtenView(you, PAGES, SOURCE, CONTEXT, NOW, "Sylo")?.box;
    expect(box?.rows.map((row) => row.label)).toEqual(["Birthday", "Lives in"]);
    expect(box?.rows[0]?.runs.map((run) => run.text).join("")).toBe("Mar 12, 1992 (34)");
    expect(box?.hidden.map((row) => [row.label, row.runs.map((run) => run.text).join("")])).toEqual([["Allergies", "peanuts, shellfish"]]);
    expect(box?.hidden[0]?.cites).toEqual([1]);
  });

  it("keeps the notes a row rests on, so a press on its number can open them", () => {
    const text = ["[fact role]: <Product designer [^n6]>", "[fact based_in]: <Porto [^n5][^n6]>", "[fact diet]: <Vegetarian>"].join("\n");
    const box = writtenView({ ...ana, article: written(text) }, PAGES, SOURCE, CONTEXT, NOW, "Sylo")?.box;
    expect(Object.fromEntries(box?.rows.map((row) => [row.label, row.facts]) ?? [])).toEqual({ Role: ["6"], "Lives in": ["5", "6"], Diet: [] });
  });

  it("draws your Sylo's start date as a date, as the person's own page draws theirs", () => {
    const text = ["[fact since]: <2026-10-20>"].join("\n");
    const sylo: PageEntry = { ...ana, id: "sylo-page", name: "Pip", kind: "person", own: "sylo", article: written(text) };
    const box = writtenView(sylo, PAGES, SOURCE, CONTEXT, NOW, "Pip")?.box;
    const row = box?.rows.find((one) => one.key === "since");
    expect(row?.runs.map((run) => run.text).join("")).toBe("Oct 20");
    // one format for a day across Mepedia: the box says it as the rest of the page does ("Last noted", "Updated", "Fact"), the year only
    // when it isn't the year it is read in
    expect(row?.runs.map((run) => run.text).join("")).toBe(dayWords(new Date(2026, 9, 20).getTime(), NOW).replace(/\u00A0/g, " "));
    const later = writtenView(sylo, PAGES, SOURCE, CONTEXT, Date.UTC(2027, 2, 1, 9, 41), "Pip")?.box;
    expect(
      later?.rows
        .find((one) => one.key === "since")
        ?.runs.map((run) => run.text)
        .join(""),
    ).toBe("Oct 20, 2026");
    expect(row?.label).toBe("Since");
  });

  it("draws a key a template does not name under the template's rows, with its own label", () => {
    const text = ["[fact favourite_food]: <Pasta>", "[fact role]: <Designer>"].join("\n");
    const box = writtenView({ ...ana, article: written(text) }, PAGES, SOURCE, CONTEXT, NOW, "Sylo")?.box;
    expect(box?.rows.map((row) => row.label)).toEqual(["Role", "Favourite food"]);
    expect(box?.hidden).toEqual([]);
  });

  it("draws the box from the article's facts alone, in its order, what the subject is to the person first", () => {
    const view = writtenView(ana, PAGES, SOURCE, CONTEXT, NOW, "Sylo");
    // the kind's template names and orders them: the relation, then where they live, then the role
    expect(view?.box?.rows.map((row) => row.label)).toEqual(["Relation", "Lives in", "Role"]);
    expect(view?.box?.rows[0]).toMatchObject({ callout: true, runs: [{ text: "Your oldest friend" }] });
    expect(view?.box?.rows.find((row) => row.label === "Lives in")).toMatchObject({ when: "since Aug 2024", cites: [2] });
    // nothing a fact doesn't say: as many rows as facts
    expect(view?.box?.rows).toHaveLength(deriveArticle(ARTICLE).facts.length);
  });

  it("labels a connection from the article's own typed rows only, and links a page only where it is drawn", () => {
    expect([...labelsOf(written())]).toEqual([["s-lumen", "Works at"]]);
    expect(leadOf(written())).toEqual([
      { text: "Ana Souza is a product designer at Lumen Works.", links: [{ phrase: "Lumen Works", page: "s-lumen" }] },
      { text: "She lives in Porto." },
    ]);
    // Rui has no page here: his link is no connection label and no link in the prose
    expect(runsOf("Ask [[person/rui|Rui]].", written(), () => undefined)).toEqual([{ text: "Ask Rui." }]);
  });
});

describe("the prose", () => {
  const numbers = (ref: string) => ({ n4: [3], n5: [2], n6: [1], t3: [4] })[ref];

  it("keeps links, citations and bold inside one run of text, and an unknown citation carries no number", () => {
    expect(runsOf("**Ana** at [[org/lumen-works|Lumen]].[^n6][^n99]", written(), numbers)).toEqual([
      { text: "Ana", bold: true },
      { text: " at " },
      { text: "Lumen", page: "s-lumen" },
      { text: "." },
      { text: "[1]", cite: 1, refs: ["n6"] },
    ]);
  });

  it("reads paragraphs, list items with their depth, headings, quotes and fenced code as written", () => {
    const blocks = blocksOf("One\ntwo.\n\n- a\n  - b\n1. c\n### Under\n> said\n```\n[fact x]: <y>\n```", written(), numbers);
    expect(blocks.map((block) => block.kind)).toEqual(["para", "item", "item", "item", "heading", "quote", "code"]);
    expect(blocks[0]).toEqual({ kind: "para", runs: [{ text: "One two." }] });
    expect(blocks.slice(1, 4).map((block) => (block.kind === "item" ? [block.depth, block.mark] : []))).toEqual([
      [0, "•"],
      [1, "•"],
      [0, "1."],
    ]);
    expect(blocks[6]).toEqual({ kind: "code", text: "[fact x]: <y>" });
  });

  it("says a span as a reader does", () => {
    expect(spanWords("2019", "2022-03")).toBe("2019 to Mar 2022");
    expect(spanWords(undefined, "2025-01-09")).toBe("until Jan 9, 2025");
    expect(spanWords(undefined, undefined)).toBeUndefined();
  });
});

describe("references", () => {
  const view = writtenView(ana, PAGES, SOURCE, CONTEXT, NOW, "Sylo");

  it("are numbered in the order the parser lists the citations, one to each fact or message, the same numbers in the prose and the box", () => {
    // the role (n6) is 1, where she lives (n5) is 2, her oldest friend (n4) is 3, the message the article cites (t3) is 4
    const cited = view?.lead.flatMap((block) => ("runs" in block ? block.runs : [])).filter((run) => run.cite !== undefined);
    expect(cited?.map((run) => [run.cite, run.refs])).toEqual([
      [1, ["n6"]],
      [2, ["n5"]],
    ]);
    expect(view?.box?.rows.find((row) => row.label === "Lives in")?.cites).toEqual([2]);
    // a fact's footnote opens the fact and has no row: the numbered row is the message's, and the origins of the facts follow it, with no number
    expect(view?.refs?.rows.filter((ref) => ref.plain === undefined).map((ref) => [ref.n, ref.ref])).toEqual([[4, "t3"]]);
    expect(view?.refs?.rows.filter((ref) => ref.plain === true).map((ref) => ref.source)).toEqual(["src-import", "src-chat"]);
  });

  it("never name a fact: a fact's words are not a source, and one with no source has no row and no number", () => {
    const rows = view?.refs?.rows ?? [];
    expect(rows.map((row) => row.words).join(" ")).not.toContain("Ana is vegetarian");
    const bare = { ...ana, lines: [line("4", "Ana is vegetarian")], article: written("Vegetarian.[^n4] A message.[^t3]") };
    const only = writtenView(
      bare,
      PAGES,
      SOURCE,
      contextOf(bare.lines, true, () => undefined),
      NOW,
      "Sylo",
    );
    expect(only?.refs?.rows.map((row) => [row.n, row.ref, row.words])).toEqual([[1, "t3", "Main chat"]]);
    expect(only?.sections.length).toBe(0);
    expect(only?.lead.flatMap((block) => ("runs" in block ? block.runs : [])).filter((run) => run.cite !== undefined)).toEqual([
      { text: "[1]", cite: 1, refs: ["t3"] },
    ]);
    expect(only?.refs?.rows.some((row) => row.detail?.startsWith("Fact"))).toBe(false);
  });

  it("say which day a message the article cites was sent, where this device holds it, and open nothing", () => {
    const row = view?.refs?.rows.find((ref) => ref.ref === "t3");
    expect(row).toMatchObject({ words: "Main chat", emoji: "💬", pieces: ["Message", dayWords(NOW - 5 * DAY, NOW)], message: 3 });
    expect(row?.source).toBeUndefined();
  });

  it("lead a cited message's row with what the person said, as the Sources list does, and keep what it is called under it", () => {
    const sent = { source: "src-msg", kind: "message", at: NOW - 5 * DAY, version: 1, state: "kept", anchor: { seq: 3 }, facts: 1 } as ListedSource;
    const context = contextOf(ana.lines, true, undefined, (id) => (id === "src-msg" ? sent : undefined), {
      messageSource: (seq) => (seq === 3 ? sent : undefined),
      quotes: new Map([["src-msg", "Ana moved to Porto last spring"]]),
    });
    const row = writtenView(ana, PAGES, SOURCE, context, NOW, "Sylo")?.refs?.rows.find((ref) => ref.ref === "t3");
    expect(row).toMatchObject({ quote: "Ana moved to Porto last spring", words: "Main chat", source: "src-msg" });
    expect(row?.label).toContain("Ana moved to Porto last spring");
  });

  it("give a cited message the source the list holds for it, one number with the facts that came from it", () => {
    const sent = { source: "src-msg", kind: "message", at: NOW - 5 * DAY, version: 1, state: "kept", anchor: { seq: 3 }, facts: 1 } as ListedSource;
    const context = contextOf(ana.lines, true, undefined, (id) => (id === "src-msg" ? sent : undefined), {
      messageSource: (seq) => (seq === 3 ? sent : undefined),
    });
    const rows = writtenView(ana, PAGES, SOURCE, context, NOW, "Sylo")?.refs?.rows ?? [];
    expect(rows.find((ref) => ref.ref === "t3")).toMatchObject({ source: "src-msg", words: "Main chat", emoji: "💬" });
    // the day and time it was said are on the one line under it, with the facts it gave this page
    expect(rows.find((ref) => ref.ref === "t3")?.detail).toContain(stamp(NOW - 5 * DAY));
    const same = {
      ...ana,
      lines: [{ ...line("4", "Ana is vegetarian"), sources: [{ source: "src-msg" }] }],
      article: written("Vegetarian.[^n4] She likes it.[^t3]"),
    };
    const shared =
      writtenView(
        same,
        PAGES,
        SOURCE,
        contextOf(same.lines, true, undefined, () => sent, { messageSource: () => sent }),
        NOW,
        "Sylo",
      )?.refs?.rows ?? [];
    // the fact's footnote is its own (1) and its origin is the same message: the row is the message's, numbered after it (2)
    expect(shared.map((ref) => [ref.n, ref.source, ref.plain])).toEqual([[2, "src-msg", undefined]]);
  });

  it("say so where the note is not read: nothing, never the fact", () => {
    const missing = { ...ana, article: written("Gone.[^n42] A message.[^t9]") };
    const whole = writtenView(missing, PAGES, SOURCE, CONTEXT, NOW, "Sylo")?.refs?.rows ?? [];
    expect(whole.map((ref) => [ref.words, ref.message])).toEqual([["Main chat", 9]]);
    const partial = writtenView(missing, PAGES, SOURCE, { ...CONTEXT, notesWhole: false }, NOW, "Sylo");
    expect(partial?.refs?.rows.map((ref) => ref.words)).toEqual(["Main chat"]);
  });
});

describe("references from the web", () => {
  const HOSPITAL = [
    "[fact parking]: <Elizabeth Street [^n8]>",
    '[web w1]: <https://www.sickkids.ca/en/about/> "About SickKids | sickkids.ca | 2026-10-14"',
    '[web w2]: <https://en.wikipedia.org/wiki/The_Hospital_for_Sick_Children> "The Hospital for Sick Children | en.wikipedia.org | 2026-10-14"',
    "",
    "SickKids Hospital is where the kids have their check-ups.[^n9]",
    "",
    "## About",
    "",
    "SickKids is a paediatric hospital in Toronto.[^w1] It was founded in 1875.[^w2]",
    "",
    "## Visits",
    "",
    "Parking is on Elizabeth Street.[^n8]",
  ].join("\n");
  const hospital: PageEntry = {
    ...ana,
    id: "s-sickkids",
    name: "SickKids Hospital",
    kind: "place",
    lines: [line("8", "SickKids Hospital parking is on Elizabeth Street", "src-visit"), line("9", "The kids’ check-ups are at SickKids Hospital", "src-visit")],
    article: writtenOf({ ...read(HOSPITAL), address: "place/sickkids-hospital", title: "SickKids Hospital" }, () => undefined),
  };
  const context = contextOf(hospital.lines, true, () => undefined);
  const view = writtenView(hospital, [hospital], SOURCE, context, NOW, "Sylo");

  it("draw the About section as any other, its sentences numbered as the parser lists its citations", () => {
    expect(view?.sections.map((section) => section.title)).toEqual(["About", "Visits"]);
    const cited = view?.sections[0]?.blocks.flatMap((block) => ("runs" in block ? block.runs : [])).filter((run) => run.cite !== undefined);
    // the two facts the article cites are 1 and 2; the web pages follow, 3 and 4; the visit they came from is listed last, with no number
    expect(cited?.map((run) => run.cite)).toEqual([3, 4]);
    expect(view?.refs?.rows.map((ref) => [ref.ref, ref.plain])).toEqual([
      ["w1", undefined],
      ["w2", undefined],
      ["n8", true],
    ]);
  });

  it("name a web page by its title and site, and open its address only through the asking path", () => {
    const w1 = view?.refs?.rows.find((ref) => ref.ref === "w1");
    expect(w1).toEqual({
      n: 3,
      ref: "w1",
      words: "About SickKids",
      emoji: "🌐",
      pieces: ["sickkids.ca"],
      detail: "sickkids.ca",
      label: "Source 3. From the web: About SickKids, sickkids.ca",
      hint: "Opens sickkids.ca, after asking",
      web: { url: "https://www.sickkids.ca/en/about/", site: "sickkids.ca" },
    });
  });

  it("put what is from the web apart from the person's own, under From the web", () => {
    expect(view?.refs?.groups.map((group) => [group.title, group.rows.map((ref) => (ref.plain ? "origin" : ref.n))])).toEqual([
      [undefined, ["origin"]],
      ["From the web", [3, 4]],
    ]);
    // a page that cites nothing from the web has one group, untitled; one that cites only the web, one titled
    expect(writtenView(ana, PAGES, SOURCE, CONTEXT, NOW, "Sylo")?.refs?.groups.map((group) => group.title)).toEqual([undefined]);
    const webOnly = refGroups(view?.refs?.rows.filter((ref) => ref.web !== undefined) ?? []);
    expect(webOnly.map((group) => group.title)).toEqual(["From the web"]);
  });

  it("never open a web citation the article keeps no source for", () => {
    const orphan = { ...hospital, article: writtenOf(read("SickKids is big.[^n9] It is old.[^w7]"), () => undefined) };
    const rows = writtenView(orphan, [orphan], SOURCE, context, NOW, "Sylo")?.refs?.rows ?? [];
    expect(rows.find((ref) => ref.ref === "w7")).toMatchObject({ words: "A citation this page can’t follow" });
    expect(rows.find((ref) => ref.ref === "w7")?.web).toBeUndefined();
  });
});

describe("a citation that names no fact and no message", () => {
  it("never opens or names a fact it only looks like: [^x4] isn't fact 4, and [^foo] isn't a fact no longer kept", () => {
    const odd = { ...ana, article: written("One.[^x4] Two.[^foo] Three.[^N5] Four.[^t-3] Five.[^n04]") };
    const rows = writtenView(odd, PAGES, SOURCE, CONTEXT, NOW, "Sylo")?.refs?.rows ?? [];
    expect(rows).toHaveLength(5);
    for (const ref of rows) {
      expect(ref.source, ref.ref).toBeUndefined();
      expect(ref.words, ref.ref).toBe("A citation this page can’t follow");
    }
  });
});

describe("each part only where the source has it, and only where there is an article", () => {
  it("draws nothing for a page with no article, whatever the source has", () => {
    expect(writtenView(lumen, PAGES, SOURCE, CONTEXT, NOW, "Sylo")).toBeUndefined();
    expect(writtenView(ana, PAGES, { has: NO_PARTS }, CONTEXT, NOW, "Sylo")).toBeUndefined();
  });

  it("the box with infobox, the references with citations, the prose with lead", () => {
    const only = (part: keyof typeof NO_PARTS) => writtenView(ana, PAGES, { has: { ...NO_PARTS, [part]: true } }, CONTEXT, NOW, "Sylo");
    expect(only("infobox")).toMatchObject({ lead: [], sections: [] });
    expect(only("infobox")?.box).toBeDefined();
    expect(only("infobox")?.refs).toBeUndefined();
    expect(only("citations")?.refs).toBeDefined();
    expect(only("citations")?.box).toBeUndefined();
    expect(only("lead")?.box).toBeUndefined();
    expect(only("lead")?.refs).toBeUndefined();
    // with no citations part, prose carries no number
    expect(
      only("lead")
        ?.lead.flatMap((block) => ("runs" in block ? block.runs : []))
        .some((run) => run.cite !== undefined),
    ).toBe(false);
  });

  it("says what of the page is the person's from the counts alone", () => {
    const view = writtenView(ana, PAGES, SOURCE, CONTEXT, NOW, "Sylo");
    expect(view?.yours?.text).toBe("2 parts of this page are yours. Once, Sylo kept to your words where it would have written others.");
    expect(view?.meta).toBe("Last updated 2 days ago");
    // no byline whoever wrote it last: the page's history says who changed what
    for (const by of ["sylo", "import"] as const) {
      const other = writtenView({ ...ana, article: writtenOf({ ...read(), by }, () => undefined) }, PAGES, SOURCE, CONTEXT, NOW, "Sylo");
      expect(other?.meta).toBe("Last updated 2 days ago");
    }
    // relative within a week, the day itself past it (the app's own date helper)
    const five = writtenView({ ...ana, article: writtenOf({ ...read(), at: NOW - 5 * DAY }, () => undefined) }, PAGES, SOURCE, CONTEXT, NOW, "Sylo");
    expect(five?.meta.replace(/\s/g, " ")).toBe("Last updated 5 days ago");
    const old = writtenView({ ...ana, article: writtenOf({ ...read(), at: NOW - 20 * DAY }, () => undefined) }, PAGES, SOURCE, CONTEXT, NOW, "Sylo");
    expect(old?.meta.replace(/\s/g, " ")).toBe("Last updated Sep 24");
    const none = writtenView({ ...ana, article: writtenOf({ ...read(), pins: 0, conflicts: 0 }, () => undefined) }, PAGES, SOURCE, CONTEXT, NOW, "Sylo");
    expect(none?.yours).toBeUndefined();
  });
});

describe("the person's edit", () => {
  it("puts a fact's citation where the cursor is, as the grammar reads one, and nothing for an id that isn't a fact's", () => {
    const text = "Ana is kind. She runs.";
    const done = insertCitation(text, { start: 12, end: 12 }, "4");
    expect(done).toEqual({ text: "Ana is kind.[^n4] She runs.", cursor: 17 });
    expect(deriveArticle(done.text).citations).toEqual(["n4"]);
    expect(done.text).toMatch(/\[\^n[1-9][0-9]{0,14}\]/);
    // a selection keeps what is selected, and the citation goes after it
    expect(insertCitation(text, { start: 0, end: 3 }, "12").text).toBe("Ana[^n12] is kind. She runs.");
    for (const bad of ["", "0", "n4", "4]", "4 ", "1".repeat(16)]) expect(insertCitation(text, { start: 3, end: 3 }, bad).text).toBe(text);
    // past the end: at the end
    expect(insertCitation(text, { start: 99, end: 99 }, "4").text).toBe(`${text}[^n4]`);
  });

  it("never puts a citation where it breaks what the cursor sits in: a row's label, a citation, a wikilink", () => {
    const article = "[fact role]: <Product designer [^n6]>\n\nAna works at [[org/lumen-works|Lumen]].[^n6]";
    const reads = (text: string) => {
      const derived = deriveArticle(text);
      return { facts: derived.facts.map((fact) => [fact.predicate, fact.citations]), wikilinks: derived.wikilinks.length, citations: derived.citations };
    };
    expect(reads(article).facts).toEqual([["role", ["n6"]]]);
    // anywhere on a row (its start, inside its label, inside its value, after it): the row stays a row, and cites the note too
    for (const at of [0, 3, 8, 20, 37]) {
      const { text } = insertCitation(article, { start: at, end: at }, "9");
      expect(reads(text).facts, `at ${at}`).toEqual([["role", ["n6", "n9"]]]);
      expect(reads(text).wikilinks).toBe(1);
    }
    // inside a wikilink or a citation: after it, both still read
    const link = article.indexOf("lumen-works");
    const cite = article.lastIndexOf("[^n6]") + 2;
    for (const at of [link, link + 14, cite, cite + 2]) {
      const { text, cursor } = insertCitation(article, { start: at, end: at }, "9");
      expect(reads(text).wikilinks, `at ${at}`).toBe(1);
      expect(reads(text).citations, `at ${at}`).toEqual(["n6", "n9"]);
      expect(text.slice(cursor - 5, cursor)).toBe("[^n9]");
    }
  });

  it("says every answer in a sentence, and shows the line a refusal names, by number or by the citation it names", () => {
    const draft = "Ana is kind.\n[fact x]: <y [^n9]>\nShe said so.[^t7]";
    expect(refusalOf({ kind: "failed", why: "refused", code: "article_unparsed", line: 2 }, draft, "Sylo")?.line).toEqual({
      n: 2,
      text: "[fact x]: <y [^n9]>",
    });
    expect(refusalOf({ kind: "failed", why: "refused", code: "citation_unknown", ref: "n9" }, draft, "Sylo")).toEqual({
      says: "It cites a fact Sylo doesn’t keep ([^n9]), so nothing was saved.",
      line: { n: 2, text: "[fact x]: <y [^n9]>" },
    });
    expect(refusalOf({ kind: "failed", why: "refused", code: "citation_unknown", ref: "t7" }, draft, "Sylo")?.line?.n).toBe(3);
    for (const why of ["changed", "gone", "offline", "locked", "busy", "reread", "unknown", "unsendable"] as const) {
      expect(refusalOf({ kind: "failed", why }, draft, "Sylo")?.says, why).toMatch(/\.$/);
    }
    expect(refusalOf({ kind: "saving" }, draft, "Sylo")).toBeUndefined();
    expect(refusalOf({ kind: "done" }, draft, "Sylo")).toBeUndefined();
  });

  it("has a true sentence for each of the gate's codes a person's edit can meet, none naming the code", () => {
    for (const code of [
      "article_unparsed",
      "citation_malformed",
      "citation_unknown",
      "citation_foreign",
      "article_empty",
      "article_not_text",
      "article_too_large",
      "too_many_pins",
      "pages_full",
      "subject_unknown",
    ]) {
      const says = refusalWords(code, "n4", "Sylo");
      expect(says, code).not.toMatch(/_/);
      expect(says, code).not.toBe(refusalWords("something_else", undefined, "Sylo"));
    }
  });

  it("refuses a draft's line on the device as the parser does, with the parser's own words", () => {
    const draft = "Fine.\n[fact Diet!]: <x>";
    const problem = draftProblem(readDraft(draft), draft);
    expect(problem?.line).toEqual({ n: 2, text: "[fact Diet!]: <x>" });
    expect(problem?.says).toMatch(/^This line doesn’t read as the page’s grammar: /);
    expect(draftProblem(readDraft("Fine.[^n4]"), "Fine.[^n4]")).toBeUndefined();
  });

  it("says where the article is being read, and why it couldn't be, and nothing for a page with none or one read", () => {
    expect(standingWords({ kind: "reading" }, "Sylo")).toEqual({ bones: "Reading the page" });
    expect(standingWords({ kind: "looking" }, "Sylo")).toEqual({ bones: "Reading the page" });
    expect(standingWords({ kind: "unread", why: "offline" }, "Sylo").says).toMatch(/can’t be read just now: not connected/);
    expect(standingWords({ kind: "unread", why: "gone" }, "Sylo").says).toBe("This page’s written article was removed. Its facts are below.");
    expect(standingWords({ kind: "none" }, "Sylo")).toEqual({});
    expect(standingWords({ kind: "read", read: read() }, "Sylo")).toEqual({});
  });
});

describe("sources, and a number to each fact", () => {
  const chat = { source: "src-chat", kind: "conversation", at: NOW - DAY, version: 1, state: "kept", facts: 5 } as ListedSource;
  const importedFile = {
    source: "src-import",
    kind: "import",
    at: NOW - 2 * DAY,
    version: 1,
    state: "kept",
    facts: 1,
    status: { phase: "brought", title: "Imported a paste", line: "1 new fact", counts: { facts: 1, again: 0, pagesNew: 1, pagesUpdated: 0 } },
  } as ListedSource;
  const builtIn = { source: "src-guide", kind: "document", title: "About Sylo", at: NOW - 3 * DAY, version: 1, state: "kept", facts: 18 } as ListedSource;
  const cited = (id: string, text: string, from: string) => ({ ...line(id, text), sources: [{ source: from }] });
  const lines = [
    cited("4", "Ana is vegetarian", "src-chat"),
    cited("5", "Ana lives in Porto", "src-chat"),
    cited("6", "Ana designs at Lumen Works", "src-import"),
  ];
  const find = (id: string) => [chat, importedFile, builtIn].find((each) => each.source === id);
  const view = () => writtenView(ana, PAGES, SOURCE, contextOf(lines, true, undefined, find), NOW, "Sylo");

  it("lists where the cited facts came from, once each, and not the facts again", () => {
    const rows = view()?.refs?.rows ?? [];
    expect(view()?.refs?.title).toBe("Sources");
    // the article's citation of a message is a footnote and keeps its number (4, after the three facts); the origins of the facts follow it with none
    expect(rows.map((row) => [row.plain === true ? "origin" : row.n, row.source, row.words])).toEqual([
      [4, undefined, "Main chat"],
      ["origin", "src-import", "Imported a paste"],
      ["origin", "src-chat", "Main chat"],
    ]);
    expect(rows.slice(1).every((row) => row.hint === "Opens this source")).toBe(true);
    expect(rows.map((row) => row.words).join(" ")).not.toContain("Ana is vegetarian");
  });

  it("reads a deleted source as deleted and opens nothing: no source to open, no hint, and its label says so", () => {
    const gone = { ...chat, state: "deleted", deletedAt: NOW - DAY } as ListedSource;
    const rows =
      writtenView(
        ana,
        PAGES,
        SOURCE,
        contextOf(lines, true, undefined, (id) => (id === "src-chat" ? gone : find(id))),
        NOW,
        "Sylo",
      )?.refs?.rows ?? [];
    const deleted = rows.find((row) => row.source === undefined && row.plain === true);
    expect(deleted).toBeDefined();
    expect(deleted?.source).toBeUndefined();
    expect(deleted?.web).toBeUndefined();
    expect(deleted?.message).toBeUndefined();
    expect(deleted?.hint).toBeUndefined();
    // no footnote of this page cites it, so its row carries no "Source N." prefix
    expect(deleted?.label).toMatch(/^Deleted /);
    // the others still open their source
    expect(rows.filter((row) => row.source !== undefined).map((row) => row.source)).toEqual(["src-import"]);
  });

  it("counts all the facts the source gave, the number the Sources list says too", () => {
    const rows = view()?.refs?.rows ?? [];
    const imported = rows.find((row) => row.source === "src-import");
    const conversation = rows.find((row) => row.source === "src-chat");
    expect(conversation?.detail).toBe("Chat · 5 facts");
    // an import's number is the server's: its status line
    expect(imported?.detail).toMatch(/· 1 new fact$/);
  });

  it("holds each cited fact's footnote number for the chooser between a sentence's facts", () => {
    // n6 is cited first (1), then n5 (2), then n4 (3)
    expect(view()?.marks).toEqual({ "6": 1, "5": 2, "4": 3 });
  });

  it("gives each fact its own number wherever it is cited, though two of them came from one chat", () => {
    const blocks = view()?.lead.flatMap((block) => ("runs" in block ? block.runs : []));
    // the lead cites n6 (the role, 1) and n5 (where she lives, 2); the section cites n4 (3, another fact of the same chat), then a message (4)
    expect(blocks?.filter((run) => run.cite !== undefined).map((run) => run.cite)).toEqual([1, 2]);
    const food = view()?.sections[0]?.blocks.flatMap((block) => ("runs" in block ? block.runs : []));
    expect(food?.filter((run) => run.cite !== undefined).map((run) => run.cite)).toEqual([3, 4]);
  });

  it("says Source for one not read yet, and gives a fact with no source no row at all", () => {
    const unread = writtenView(ana, PAGES, SOURCE, contextOf(lines, true, undefined), NOW, "Sylo")?.refs?.rows ?? [];
    expect(unread.filter((row) => row.plain === true).map((row) => row.words)).toEqual(["Source", "Source"]);
    const bare = { ...ana, lines: [line("4", "Ana is vegetarian"), line("5", "Ana lives in Porto"), line("6", "Ana designs at Lumen Works")] };
    const none = writtenView(bare, PAGES, SOURCE, contextOf(bare.lines, true, undefined), NOW, "Sylo")?.refs?.rows ?? [];
    expect(none.map((row) => row.words)).toEqual(["Main chat"]);
  });

  it("gives a fact with two sources one number, and lists all of its origins and not only the first", () => {
    const two = {
      ...ana,
      lines: [{ ...line("4", "Ana is vegetarian"), sources: [{ source: "src-chat" }, { source: "src-import" }] }],
      article: written("Vegetarian.[^n4]"),
    };
    const view2 = writtenView(two, PAGES, SOURCE, contextOf(two.lines, true, undefined, find), NOW, "Sylo");
    expect(view2?.refs?.rows.map((row) => [row.plain, row.source])).toEqual([
      [true, "src-chat"],
      [true, "src-import"],
    ]);
    expect(view2?.lead.flatMap((block) => ("runs" in block ? block.runs : [])).filter((run) => run.cite !== undefined)).toEqual([
      { text: "[1]", cite: 1, refs: ["n4"] },
    ]);
  });

  it("says a built-in guide as one row, and never says a fact again", () => {
    const pod = {
      ...ana,
      lines: [0, 1, 2].map((i) => cited(`${20 + i}`, `A pod is thing ${i}`, "src-guide")),
      article: written("One.[^n20] Two.[^n21] Three.[^n22]"),
    };
    const rows = writtenView(pod, PAGES, SOURCE, contextOf(pod.lines, true, undefined, find), NOW, "Sylo")?.refs?.rows ?? [];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ words: "Sylo guide", emoji: "📄" });
    // a built-in guide says the day it came into this Mepedia
    expect(rows[0]?.pieces).toEqual(["Article", whenWords(NOW - 3 * DAY, NOW), "18 facts"]);
    expect(rows[0]?.label).not.toContain("A pod is thing");
  });

  it("lists the origin of every fact the page lists, after the ones its article cites, and counts all the facts of each", () => {
    // the article cites one fact of the chat; the page lists two of it and one of the import, which the article doesn't cite
    const page = {
      ...ana,
      lines: [
        cited("4", "Ana is vegetarian", "src-chat"),
        cited("5", "Ana lives in Porto", "src-chat"),
        cited("6", "Ana designs at Lumen Works", "src-import"),
      ],
      article: written("Vegetarian.[^n4]"),
    };
    const listed = writtenView(page, PAGES, SOURCE, contextOf(page.lines, true, undefined, find, { pageNoteIds: ["4", "5", "6"] }), NOW, "Sylo");
    expect(listed?.refs?.rows.map((row) => [row.plain, row.source])).toEqual([
      [true, "src-chat"],
      [true, "src-import"],
    ]);
    expect(listed?.refs?.rows.map((row) => row.detail?.replace(/^.*· /, ""))).toEqual(["5 facts", "1 new fact"]);
    expect(listed?.refs?.leftOut).toBeUndefined();
  });

  it("leaves the origin of a private fact out, and says so", () => {
    const page = {
      ...ana,
      lines: [cited("4", "Ana is vegetarian", "src-chat"), { ...cited("5", "Ana is ill", "src-import"), sensitive: true as const }],
      article: written("Vegetarian.[^n4]"),
    };
    const listed = writtenView(page, PAGES, SOURCE, contextOf(page.lines, true, undefined, find, { pageNoteIds: ["4", "5"] }), NOW, "Sylo");
    expect(listed?.refs?.rows.map((row) => row.source)).toEqual(["src-chat"]);
    expect(listed?.refs?.leftOut).toBe("The sources of private facts aren’t listed.");
  });

  it("marks two facts of one source each with its own number", () => {
    const page = {
      ...ana,
      lines: [cited("4", "Ana is vegetarian", "src-chat"), cited("5", "Ana lives in Porto", "src-chat")],
      article: written("Both.[^n4][^n5]"),
    };
    const runs = writtenView(page, PAGES, SOURCE, contextOf(page.lines, true, undefined, find), NOW, "Sylo")?.lead.flatMap((block) =>
      "runs" in block ? block.runs : [],
    );
    expect(runs?.filter((run) => run.cite !== undefined)).toEqual([
      { text: "[1]", cite: 1, refs: ["n4"] },
      { text: "[2]", cite: 2, refs: ["n5"] },
    ]);
  });

  it("titles a message by where it was said, never by its words", () => {
    const sent = { source: "src-a", kind: "message", at: NOW - DAY, version: 1, state: "kept", anchor: { seq: 7 }, facts: 1 } as ListedSource;
    const other = { source: "src-b", kind: "message", at: NOW - DAY, version: 1, state: "kept", anchor: { seq: 9 }, facts: 1 } as ListedSource;
    const two = {
      ...ana,
      lines: [
        { ...line("4", "Ana is vegetarian"), sources: [{ source: "src-a", quote: "I stopped eating meat last year" }] },
        { ...line("5", "Ana lives in Porto"), sources: [{ source: "src-b", quote: "We moved to Porto in the spring" }] },
      ],
      article: written("Vegetarian.[^n4] Porto.[^n5]"),
    };
    const rows =
      writtenView(
        two,
        PAGES,
        SOURCE,
        contextOf(two.lines, true, undefined, (id) => [sent, other].find((each) => each.source === id)),
        NOW,
        "Sylo",
      )?.refs?.rows ?? [];
    expect(rows.map((row) => row.words)).toEqual(["Main chat", "Main chat"]);
  });
});

describe("the names of other pages in an article's words", () => {
  const pages = [
    { id: "s-jamie", name: "Jamie" },
    { id: "s-tom", name: "Tom" },
    { id: "s-sorriso", name: "Sorriso Clinic" },
    { id: "s-ana", name: "Ana" },
    { id: "s-ana2", name: "Ana" },
    { id: YOU, name: "You" },
  ];
  const mentions = mentionsOf({ id: "s-jamie" }, pages);
  const none = () => undefined;

  it("link a page where the words first name it, once, with the citation after", () => {
    expect(runsOf("Her partner is Tom.[^n3] Tom works at Sorriso Clinic.", { targets: new Map() }, () => [3], undefined, mentions)).toEqual([
      { text: "Her partner is " },
      { text: "Tom", page: "s-tom" },
      { text: "." },
      { text: "[3]", cite: 3, refs: ["n3"] },
      { text: " Tom works at " },
      { text: "Sorriso Clinic", page: "s-sorriso" },
      { text: "." },
    ]);
  });

  it("leave out the page itself, yours, a name two pages share, a part of a longer word, and a page a wikilink already leads to", () => {
    const written = { targets: new Map([["person/tom", "s-tom"]]) };
    expect(runsOf("Jamie met Ana at Tomorrow. You and I.", written, none, undefined, mentions)).toEqual([{ text: "Jamie met Ana at Tomorrow. You and I." }]);
    expect(runsOf("See [[person/tom|Tom]] and Tom's friend", written, none, undefined, mentions)).toEqual([
      { text: "See " },
      { text: "Tom", page: "s-tom" },
      { text: " and Tom's friend" },
    ]);
  });

  it("name the person by their own name, on a page that is not theirs", () => {
    const named = mentionsOf({ id: "s-jamie" }, pages, "Maya");
    expect(runsOf("Jamie is Maya's sister.", { targets: new Map() }, none, undefined, named)).toEqual([
      { text: "Jamie is " },
      { text: "Maya", page: YOU },
      { text: "'s sister." },
    ]);
    expect(mentionsOf({ id: YOU }, pages, "Maya")?.byName.has("Maya")).toBe(false);
  });

  it("are none where there is no other page to name", () => {
    expect(mentionsOf({ id: "s-jamie" }, [{ id: "s-jamie", name: "Jamie" }])).toBeUndefined();
  });
});

describe("the links and the bold title of one article (Wikipedia's rules)", () => {
  const pages = [
    { id: "s-jamie", name: "Jamie" },
    { id: "s-tom", name: "Tom" },
    { id: "s-sorriso", name: "Sorriso Clinic" },
  ];
  const mentions = mentionsOf({ id: "s-jamie" }, pages);
  const none = () => undefined;
  const written = { targets: new Map([["person/tom", "s-tom"]]) };
  const linked = (blocks: ReturnType<typeof blocksOf>) =>
    blocks.flatMap((block) => ("runs" in block ? block.runs : [])).filter((run) => run.page !== undefined);

  it("links a page where it is first mentioned and once more at its first mention in a later part, never in every paragraph", () => {
    const linking = newLinking("s-jamie", "Jamie");
    const lead = blocksOf("Jamie knows Tom.\n\nTom lives near Sorriso Clinic.", written, none, undefined, mentions, linking);
    expect(linked(lead).map((run) => run.text)).toEqual(["Tom", "Sorriso Clinic"]);
    linking.section = 1;
    const first = blocksOf("Tom visits Sorriso Clinic.\n\nTom and Sorriso Clinic again.", written, none, undefined, mentions, linking);
    expect(linked(first).map((run) => run.text)).toEqual(["Tom", "Sorriso Clinic"]);
    linking.section = 2;
    const second = blocksOf("Tom is back at Sorriso Clinic.", written, none, undefined, mentions, linking);
    expect(linked(second)).toEqual([]);
  });

  it("counts the writer's own links the same way, so a name linked in every paragraph is a link once, and the page itself is never one", () => {
    const linking = newLinking("s-jamie", "Jamie");
    const blocks = blocksOf("See [[person/tom|Tom]].\n\nAsk [[person/tom|Tom]] again.", written, none, undefined, mentions, linking);
    expect(blocks.map((block) => ("runs" in block ? block.runs : []))).toEqual([
      [{ text: "See " }, { text: "Tom", page: "s-tom" }, { text: "." }],
      [{ text: "Ask Tom again." }],
    ]);
    const self = new Map([["person/jamie", "s-jamie"]]);
    expect(runsOf("[[person/jamie|Jamie]] is here.", { targets: self }, none, undefined, mentions, newLinking("s-jamie"))).toEqual([
      { text: "Jamie is here." },
    ]);
  });

  it("draws no link in a heading, and links the name in the prose under it", () => {
    const blocks = blocksOf("### Tom at Sorriso Clinic\nTom works at Sorriso Clinic.", written, none, undefined, mentions, newLinking("s-jamie"));
    expect(blocks[0]).toEqual({ kind: "heading", runs: [{ text: "Tom at Sorriso Clinic" }] });
    expect(linked(blocks).map((run) => run.text)).toEqual(["Tom", "Sorriso Clinic"]);
    expect(blocksOf("### See [[person/tom|Tom]]", written, none, undefined, mentions, newLinking())[0]).toEqual({
      kind: "heading",
      runs: [{ text: "See Tom" }],
    });
  });

  it("bolds the page's own title where the lead first says it, in the lead's words, and nowhere else", () => {
    const linking = newLinking("s-jamie", "Jamie");
    expect(runsOf("Jamie knows Tom. Jamie smiles.", written, none, undefined, mentions, linking)).toEqual([
      { text: "Jamie", bold: true },
      { text: " knows " },
      { text: "Tom", page: "s-tom" },
      { text: ". Jamie smiles." },
    ]);
    // the title is done: a section does not bold it, and a part past the lead never does
    linking.section = 1;
    expect(runsOf("Jamie again.", written, none, undefined, mentions, linking)).toEqual([{ text: "Jamie again." }]);
    expect(runsOf("Jamie again.", written, none, undefined, mentions, newLinking("s-jamie", "Jamie"))).toEqual([
      { text: "Jamie", bold: true },
      { text: " again." },
    ]);
    const later = newLinking("s-jamie", "Jamie");
    later.section = 1;
    expect(runsOf("Jamie again.", written, none, undefined, mentions, later)).toEqual([{ text: "Jamie again." }]);
  });

  it("never puts a title in: a lead that does not say it, a title with a disambiguating tail, a title the writer bolded, a title in a heading", () => {
    expect(runsOf("A friend of Tom.", written, none, undefined, mentions, newLinking("s-jamie", "Jamie"))).toEqual([
      { text: "A friend of " },
      { text: "Tom", page: "s-tom" },
      { text: "." },
    ]);
    expect(runsOf("Sylo is a personal AI.", { targets: new Map() }, none, undefined, undefined, newLinking("s-sylo", "Sylo (Product)"))).toEqual([
      { text: "Sylo", bold: true },
      { text: " is a personal AI." },
    ]);
    expect(runsOf("**Jamie** met Jamie.", written, none, undefined, mentions, newLinking("s-jamie", "Jamie"))).toEqual([
      { text: "Jamie", bold: true },
      { text: " met Jamie." },
    ]);
    expect(blocksOf("### About Jamie", written, none, undefined, mentions, newLinking("s-jamie", "Jamie"))[0]).toEqual({
      kind: "heading",
      runs: [{ text: "About Jamie" }],
    });
    // the title as a part of a longer word is not the title
    expect(runsOf("Jamieson is here.", written, none, undefined, mentions, newLinking("s-jamie", "Jamie"))).toEqual([{ text: "Jamieson is here." }]);
  });

  it("bolds the title in a link to the page itself, which is not drawn as one", () => {
    const self = new Map([["person/jamie", "s-jamie"]]);
    expect(runsOf("[[person/jamie|Jamie]] is here.", { targets: self }, none, undefined, mentions, newLinking("s-jamie", "Jamie"))).toEqual([
      { text: "Jamie", bold: true },
      { text: " is here." },
    ]);
  });
});
