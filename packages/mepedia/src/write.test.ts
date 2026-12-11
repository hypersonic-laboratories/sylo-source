import { describe, expect, test } from "vitest";
import { deriveArticle } from "./article.ts";
import {
  appendToArticle,
  forgetCitation,
  mergeMetaRows,
  removeFactRow,
  removeLinkRow,
  renameTarget,
  replaceSection,
  sectionTitle,
  type WriteResult,
} from "./write.ts";

const lines = (...text: string[]): string => text.join("\n");

const MIRA = lines(
  "[fact role]: <Product designer [^n1]>",
  "[fact based_in]: <Porto [^n2]>",
  "[link owns]: <pet/biscuit [^n3]>",
  "",
  "Mira Ostrova is a product designer.[^n1] She lives in Porto with [[pet/biscuit|Biscuit]].[^n2]",
  "",
  "## Career",
  "",
  "She joined [[org/lumen-works|Lumen Works]] in 2022.[^n4]",
  "",
  "## Home",
  "",
  "She moved from Lisbon in 2024.[^n2]",
);

function written(result: WriteResult): string {
  if (!result.ok) {
    throw new Error(`refused: ${result.code}`);
  }
  expect(result.derived.canonical).toBe(result.article);
  return result.article;
}

function refusedAs(result: WriteResult): string {
  return result.ok ? "written" : result.code;
}

describe("appendToArticle", () => {
  test("adds prose after what is there", () => {
    expect(written(appendToArticle(MIRA, "She sails on weekends.[^n5]"))).toBe(`${MIRA}\n\nShe sails on weekends.[^n5]`);
  });

  test("does not add prose the article already holds word for word", () => {
    expect(written(appendToArticle(MIRA, "She moved from Lisbon in 2024.[^n2]"))).toBe(MIRA);
    expect(written(appendToArticle("A.[^n1] B.[^n2]\n\nC.[^n3]", "B.[^n2]\n\nC.[^n3]"))).toBe("A.[^n1] B.[^n2]\n\nC.[^n3]");
  });

  test("does not add again the first sentence under a heading, or one after a paragraph with no full stop", () => {
    const article = "Mira is a designer.[^n1]\n\n## Career\n\nShe joined Lumen in 2022.[^n2] She leads the app team.[^n3]";
    expect(written(appendToArticle(article, "She joined Lumen in 2022.[^n2]"))).toBe(article);
    const unended = "Mira is a designer.[^n1]\n\nHer pets [^n4]\n\nShe sails.[^n5]";
    expect(written(appendToArticle(unended, "She sails.[^n5]"))).toBe(unended);
  });

  test("adds prose that only happens to appear inside a longer sentence", () => {
    // Skipped by a substring test, these words were lost: the article never said them.
    expect(written(appendToArticle("Mira paints boats on weekends.[^n1]", "Mira paints.[^n2]"))).toBe(
      "Mira paints boats on weekends.[^n1]\n\nMira paints.[^n2]",
    );
    expect(written(appendToArticle("She moved to Porto in 2019.[^n1]", "Porto"))).toBe("She moved to Porto in 2019.[^n1]\n\nPorto");
  });

  test("merges the rows it carries and adds its prose", () => {
    const article = written(appendToArticle(MIRA, "[fact role]: <Design lead [^n5]>\n\nShe now leads design.[^n5]"));
    expect(deriveArticle(article).facts[0]).toEqual({ predicate: "role", value: "Design lead", citations: ["n5"] });
    expect(article.endsWith("She now leads design.[^n5]")).toBe(true);
  });

  test("starts an empty article", () => {
    expect(written(appendToArticle("", "[fact role]: <Painter>\n\nMira paints."))).toBe("[fact role]: <Painter>\n\nMira paints.");
  });

  test("refuses text that does not parse, and an article that no longer does, writing nothing", () => {
    const patch = appendToArticle(MIRA, "[fact owns]: <a cat>");
    expect(refusedAs(patch)).toBe("patch_refused");
    expect(!patch.ok && patch.problems.map((problem) => problem.code)).toEqual(["relation_as_fact"]);
    expect(refusedAs(appendToArticle("[fact role]: <a <b>>", "More."))).toBe("article_refused");
  });
});

describe("mergeMetaRows", () => {
  test("replaces a stated predicate's row where it stood and adds a new one after the facts", () => {
    const article = written(mergeMetaRows(MIRA, "[fact based_in]: <Lisbon [^n9]> {2026..}\n[fact hobby]: <Sailing [^n9]>"));
    expect(deriveArticle(article).facts).toEqual([
      { predicate: "role", value: "Product designer", citations: ["n1"] },
      { predicate: "based_in", value: "Lisbon", citations: ["n9"], validFrom: "2026" },
      { predicate: "hobby", value: "Sailing", citations: ["n9"] },
    ]);
  });

  // No old words: the replaced value is gone from the article, not kept as a superseded row.
  test("keeps nothing of a replaced value", () => {
    expect(written(mergeMetaRows(MIRA, "[fact based_in]: <Lisbon [^n9]>"))).not.toContain("<Porto");
  });

  test("stamps an incoming row that cites nothing, and leaves one that cites something", () => {
    const article = written(mergeMetaRows(MIRA, "[fact hobby]: <Sailing>\n[fact pet_name]: <Biscuit [^n3]>", { citation: "n7" }));
    expect(article).toContain("[fact hobby]: <Sailing [^n7]>");
    expect(article).toContain("[fact pet_name]: <Biscuit [^n3]>");
  });

  test("adds a link, and gives a link already stated the incoming citations", () => {
    const article = written(mergeMetaRows(MIRA, "[link owns]: <pet/biscuit [^n8]>\n[link knows]: <person/tomas-reed [^n8]>"));
    expect(deriveArticle(article).links.filter((link) => link.origin === "row")).toEqual([
      { relation: "owns", target: { type: "pet", slug: "biscuit" }, citations: ["n8"], origin: "row" },
      { relation: "knows", target: { type: "person", slug: "tomas-reed" }, citations: ["n8"], origin: "row" },
    ]);
  });

  test("joins a key that named an item to a list kind's items instead of replacing them", () => {
    const start = written(mergeMetaRows(MIRA, "[fact severe_allergy_shellfish]: <true [^n5]>"));
    expect(start).toContain("[fact allergy]: <shellfish (severe) [^n5]>");
    const more = written(mergeMetaRows(start, "[fact allergy_peanuts]: <mild [^n6]>"));
    expect(deriveArticle(more).facts.find((fact) => fact.predicate === "allergy")?.value).toBe("shellfish (severe); peanuts (mild)");
  });

  test("replaces a list kind stated outright, and a single-valued kind however it is named", () => {
    const start = written(mergeMetaRows(MIRA, "[fact allergy]: <shellfish>\n[fact diet]: <vegetarian>"));
    const next = written(mergeMetaRows(start, "[fact allergy]: <peanuts>\n[fact is_vegan]: <yes>"));
    const facts = deriveArticle(next).facts;
    expect(facts.find((fact) => fact.predicate === "allergy")?.value).toBe("peanuts");
    expect(facts.find((fact) => fact.predicate === "diet")?.value).toBe("vegan");
  });

  test("keeps the citations of the items already stated when an addition joins them, so forgetting their note still cuts the row", () => {
    const start = written(mergeMetaRows("Lead.[^n1]", "[fact allergy]: <peanuts [^n1]>"));
    const more = written(mergeMetaRows(start, "[fact shellfish_allergy]: <yes [^n2]>"));
    expect(more).toContain("[fact allergy]: <peanuts; shellfish [^n1] [^n2]>");
    expect(deriveArticle(forgetCitation(more, "n1").article).facts).toEqual([]);
  });

  test("joins an addition to a list kind only when both state the same span, since one row has one span", () => {
    const start = written(mergeMetaRows(MIRA, "[fact allergy]: <shellfish> {2019..}"));
    expect(written(mergeMetaRows(start, "[fact allergy_peanuts]: <yes> {2019..}"))).toContain("[fact allergy]: <shellfish; peanuts> {2019..}");
    // Joined, the peanut allergy would be said to have held since 2019, or, after `{..2019}`, to have ended: neither was said.
    expect(refusedAs(mergeMetaRows(start, "[fact allergy_peanuts]: <yes>"))).toBe("span_conflict");
    expect(refusedAs(mergeMetaRows(start, "[fact allergy_peanuts]: <yes> {2021..}"))).toBe("span_conflict");
    expect(refusedAs(mergeMetaRows(written(mergeMetaRows(MIRA, "[fact allergy]: <shellfish>")), "[fact allergy_peanuts]: <yes> {..2019}"))).toBe(
      "span_conflict",
    );
  });

  test("leaves the prose exactly as it was", () => {
    expect(deriveArticle(written(mergeMetaRows(MIRA, "[fact hobby]: <Sailing>"))).lead).toBe(deriveArticle(MIRA).lead);
  });

  test("refuses anything that is not a row", () => {
    expect(refusedAs(mergeMetaRows(MIRA, "[fact hobby]: <Sailing>\n\nShe sails."))).toBe("not_rows");
    expect(refusedAs(mergeMetaRows(MIRA, "[fact hobby]: Sailing <weekends>"))).toBe("patch_refused");
  });
});

describe("replaceSection", () => {
  test("keeps the section's heading for a body that opens with a hashtag or a deeper heading", () => {
    const article = lines("Lead.", "", "## A", "", "x", "", "## B", "", "y");
    // Taken for a heading of its own, either replaced `## A` and the section vanished into the lead.
    expect(written(replaceSection(article, "A", "#hashtag opens it"))).toBe(lines("Lead.", "", "## A", "", "#hashtag opens it", "", "## B", "", "y"));
    expect(written(replaceSection(article, "A", "### Detail\n\nMore."))).toBe(lines("Lead.", "", "## A", "", "### Detail", "", "More.", "", "## B", "", "y"));
    expect(written(replaceSection(article, "C", "#hashtag"))).toBe(lines(article, "", "## C", "", "#hashtag"));
  });
  test("never finds a section inside a code fence", () => {
    const article = lines("Lead.", "", "```", "## Career", "old", "```");
    expect(written(replaceSection(article, "Career", "New.[^n1]"))).toBe(
      lines("Lead.", "", "```", "## Career", "old", "```", "", "## Career", "", "New.[^n1]"),
    );
    expect(written(replaceSection(article, "lead", "Fresh."))).toBe(lines("Fresh."));
  });

  test("replaces one section's body and keeps every other part", () => {
    const article = written(replaceSection(MIRA, "Career", "She leads design at [[org/lumen-works|Lumen Works]].[^n6]"));
    const derived = deriveArticle(article);
    expect(derived.sections).toEqual([
      { title: "Career", text: "She leads design at [[org/lumen-works|Lumen Works]].[^n6]" },
      { title: "Home", text: "She moved from Lisbon in 2024.[^n2]" },
    ]);
    expect(derived.lead).toBe(deriveArticle(MIRA).lead);
    expect(derived.citations).not.toContain("n4");
  });

  test("finds the section whatever its case, keeping its heading as written, and takes `## Career` for `Career`", () => {
    expect(sectionTitle("## Career ")).toBe("Career");
    const article = written(replaceSection(MIRA, "## career", "New.[^n6]"));
    expect(deriveArticle(article).sections.map((section) => section.title)).toEqual(["Career", "Home"]);
  });

  test("adds a section the article lacks at the end", () => {
    const article = written(replaceSection(MIRA, "Hobbies", "She sails.[^n7]"));
    expect(article.endsWith("## Hobbies\n\nShe sails.[^n7]")).toBe(true);
  });

  test("takes a body's own heading as the section's new heading", () => {
    const article = written(replaceSection(MIRA, "Career", "## Work\n\nShe leads design.[^n6]"));
    expect(deriveArticle(article).sections.map((section) => section.title)).toEqual(["Work", "Home"]);
  });

  test("replaces the lead when named as the lead, keeping every section", () => {
    const article = written(replaceSection(MIRA, "Introduction", "Mira Ostrova is a painter.[^n6]"));
    const derived = deriveArticle(article);
    expect(derived.lead).toBe("Mira Ostrova is a painter.[^n6]");
    expect(derived.summary).toBe("Mira Ostrova is a painter.");
    expect(derived.sections).toEqual(deriveArticle(MIRA).sections);
  });

  test("means a section called Introduction when the article has one", () => {
    const withIntro = written(appendToArticle(MIRA, "## Introduction\n\nOld.[^n1]"));
    const derived = deriveArticle(written(replaceSection(withIntro, "introduction", "New.[^n6]")));
    expect(derived.lead).toBe(deriveArticle(MIRA).lead);
    expect(derived.sections.at(-1)).toEqual({ title: "Introduction", text: "New.[^n6]" });
  });

  test("refuses a lead with a heading in it", () => {
    expect(refusedAs(replaceSection(MIRA, "lead", "New lead.\n\n## Extra\n\nMore."))).toBe("lead_with_heading");
  });

  test("merges rows in the body, and leaves the prose when the body is only rows", () => {
    const article = written(replaceSection(MIRA, "Career", "[fact role]: <Design lead [^n6]>"));
    const derived = deriveArticle(article);
    expect(derived.facts[0]?.value).toBe("Design lead");
    expect(derived.sections).toEqual(deriveArticle(MIRA).sections);
  });

  test("appends when no section is named", () => {
    expect(written(replaceSection(MIRA, "  ", "More.[^n6]"))).toBe(`${MIRA}\n\nMore.[^n6]`);
  });
});

describe("removeFactRow", () => {
  test("takes the row out and leaves the links and prose", () => {
    const article = written(removeFactRow(MIRA, "role"));
    const derived = deriveArticle(article);
    expect(derived.facts.map((fact) => fact.predicate)).toEqual(["based_in"]);
    expect(derived.links).toEqual(deriveArticle(MIRA).links);
    expect(derived.lead).toBe(deriveArticle(MIRA).lead);
  });

  test("says so when the article never stated it", () => {
    expect(refusedAs(removeFactRow(MIRA, "birthday"))).toBe("fact_not_stated");
  });
});

describe("removeLinkRow", () => {
  test("takes the row out, and a wikilink to the same page still links it", () => {
    const article = written(removeLinkRow(MIRA, "owns", { type: "pet", slug: "biscuit" }));
    expect(article).not.toContain("[link owns]");
    expect(deriveArticle(article).links[0]).toEqual({ relation: "relates-to", target: { type: "pet", slug: "biscuit" }, citations: [], origin: "wikilink" });
  });

  test("says so when the article has no such link", () => {
    expect(refusedAs(removeLinkRow(MIRA, "knows", { type: "pet", slug: "biscuit" }))).toBe("link_not_stated");
    expect(refusedAs(removeLinkRow(MIRA, "owns", { type: "pet", slug: "pip" }))).toBe("link_not_stated");
  });
});

describe("renameTarget", () => {
  const from = { type: "pet", slug: "biscuit" } as const;
  const to = { type: "pet", slug: "biscuit-the-cat" } as const;

  test("points every row and wikilink at the new page, labels kept", () => {
    const article = written(renameTarget(MIRA, from, to));
    expect(article).toContain("[link owns]: <pet/biscuit-the-cat [^n3]>");
    expect(article).toContain("[[pet/biscuit-the-cat|Biscuit]]");
    expect(article).not.toMatch(/pet\/biscuit[^-]/);
  });

  test("renames wikilinks without a label and inside fact values, and nothing that only starts the same", () => {
    const start = written(appendToArticle(MIRA, "[fact best_friend]: <[[pet/biscuit]]>\n\nSee [[pet/biscuit]] and [[pet/biscuits|others]]."));
    const article = written(renameTarget(start, from, to));
    expect(article).toContain("[fact best_friend]: <[[pet/biscuit-the-cat]]>");
    expect(article).toContain("See [[pet/biscuit-the-cat]] and [[pet/biscuits|others]].");
  });

  test("makes two rows that become the same one, with both rows' citations", () => {
    const start = written(mergeMetaRows(MIRA, "[link owns]: <pet/biscuit-the-cat [^n9]>"));
    const article = written(renameTarget(start, from, to));
    expect(deriveArticle(article).links.filter((link) => link.origin === "row")).toEqual([
      { relation: "owns", target: to, citations: ["n3", "n9"], origin: "row" },
    ]);
  });

  test("can change a page's type", () => {
    const article = written(renameTarget(MIRA, from, { type: "person", slug: "biscuit" }));
    expect(article).toContain("[[person/biscuit|Biscuit]]");
  });

  test("refuses an address that is not one, writing nothing", () => {
    const result = renameTarget(MIRA, from, { type: "pet", slug: "Biscuit Cat" });
    expect(refusedAs(result)).toBe("result_refused");
    expect(!result.ok && result.problems.map((problem) => problem.code)).toEqual(["link_target_invalid"]);
  });

  test("renames a wikilink whose label runs onto the next line, as the reader reads it as a link", () => {
    const start = lines("Mira lives with [[pet/biscuit|Biscuit", "the cat]] in Porto.[^n2]");
    expect(deriveArticle(start).wikilinks).toEqual([{ target: from, label: "Biscuit\nthe cat" }]);
    const article = written(renameTarget(start, from, to));
    expect(article).toContain("[[pet/biscuit-the-cat|Biscuit\nthe cat]]");
    expect(deriveArticle(article).wikilinks).toEqual([{ target: to, label: "Biscuit\nthe cat" }]);
  });

  test("is undone by renaming back", () => {
    expect(written(renameTarget(written(renameTarget(MIRA, from, to)), to, from))).toBe(MIRA);
  });
});

describe("appending after a code fence never closed", () => {
  // A fence never closed runs to the end of the text (CommonMark), so words added after it would be code: the fence is closed first.
  test("closes the fence, with its own marker, before the words added, which are prose and not code", () => {
    const start = lines("Mira keeps a log.[^n1]", "", "~~~~ text", "day one");
    const article = written(appendToArticle(start, "She moved to Porto.[^n2]"));
    expect(article).toContain(lines("~~~~ text", "day one", "~~~~", "", "She moved to Porto.[^n2]"));
    expect(deriveArticle(article).citations).toContain("n2");
  });

  test("so does a section added after it", () => {
    const start = lines("Mira keeps a log.[^n1]", "", "```", "day one");
    const article = written(replaceSection(start, "Home", "She moved to Porto.[^n2]"));
    expect(article).toContain(lines("```", "day one", "```", "", "## Home", "", "She moved to Porto.[^n2]"));
    expect(deriveArticle(article).sections.map((section) => section.title)).toEqual(["Home"]);
  });
});

describe("renameTarget, and code", () => {
  test("leaves a wikilink inside a code fence as written: it is code, not a reference", () => {
    const article = lines("See [[person/ann|Ann]].", "", "```", "[[person/ann]]", "```");
    expect(written(renameTarget(article, { type: "person", slug: "ann" }, { type: "person", slug: "anna" }))).toBe(
      lines("See [[person/anna|Ann]].", "", "```", "[[person/ann]]", "```"),
    );
  });
});

describe("forgetCitation", () => {
  test("cuts every row and sentence that cites the note, in one write", () => {
    const { article, cut } = forgetCitation(MIRA, "n2");
    expect(article).toBe(
      lines(
        "[fact role]: <Product designer [^n1]>",
        "[link owns]: <pet/biscuit [^n3]>",
        "",
        "Mira Ostrova is a product designer.[^n1]",
        "",
        "## Career",
        "",
        "She joined [[org/lumen-works|Lumen Works]] in 2022.[^n4]",
      ),
    );
    expect(cut).toEqual({ rows: 1, sentences: 2, sections: 0 });
    expect(deriveArticle(article).citations).not.toContain("n2");
  });

  test("cuts a sentence that cites the note beside others, whole", () => {
    const { article } = forgetCitation("Mira paints.[^n1][^n2] She sails.[^n3]", "n2");
    expect(article).toBe("She sails.[^n3]");
  });

  test("cuts an uncited sentence with the cited one it leans on, and only within its paragraph", () => {
    const article = lines("Mira grew up by the sea. She learned to sail at six.[^n2] She still sails.[^n3]", "", "An uncited line.", "", "Later.[^n2]");
    expect(forgetCitation(article, "n2").article).toBe("She still sails.[^n3]\n\nAn uncited line.");
  });

  test("keeps an uncited sentence that leans on a sentence citing something else", () => {
    expect(forgetCitation("Mira paints. She sells her work.[^n3] She sails.[^n2]", "n2").article).toBe("Mira paints. She sells her work.[^n3]");
  });

  test("cuts list items and table rows one by one, an uncited one leaning on its list as a sentence leans on its paragraph", () => {
    const article = lines(
      "Her pets:",
      "",
      "- Biscuit, a cat.[^n2]",
      "- Pip, a dog.[^n3]",
      "",
      "| Pet | Kind |",
      "|---|---|",
      "| Pip | dog |[^n2]",
      "| Bo | cat |[^n3]",
    );
    expect(forgetCitation(article, "n2")).toEqual({
      article: lines("Her pets:", "", "- Pip, a dog.[^n3]", "", "| Pet | Kind |", "|---|---|", "| Bo | cat |[^n3]"),
      cut: { rows: 0, sentences: 2, sections: 0 },
    });
  });

  test("cuts a section whose heading cites the note, whole, and drops a heading left with nothing under it", () => {
    const article = lines("Lead.[^n1]", "", "## Trip to Porto[^n2]", "", "Lovely.[^n5]", "", "## Home", "", "Moved in 2024.[^n2]", "", "## Notes");
    expect(forgetCitation(article, "n2")).toEqual({ article: "Lead.[^n1]\n\n## Notes", cut: { rows: 0, sentences: 1, sections: 1 } });
  });

  test("keeps the rows that sat under a section it cuts, unless they cite the note too", () => {
    const article = lines("Lead.[^n1]", "", "## Trip[^n2]", "[fact hobby]: <Sailing [^n5]>", "[fact mood]: <Calm [^n2]>", "", "Lovely.[^n5]");
    const hobby = "[fact hobby]: <Sailing [^n5]>";
    expect(forgetCitation(article, "n2")).toEqual({ article: lines(hobby, "", "Lead.[^n1]"), cut: { rows: 1, sentences: 0, sections: 1 } });
  });

  test("leaves every paragraph that does not cite the note byte for byte", () => {
    const article = lines("Line one\nwraps here.[^n1]", "", "Other.[^n2]");
    expect(forgetCitation(article, "n2").article).toBe("Line one\nwraps here.[^n1]");
    // In a paragraph that loses a sentence, the sentences kept keep their own words and line breaks.
    expect(forgetCitation("Line one\nwraps here.[^n1] Gone.[^n2]\nLast\nline.[^n3]", "n2").article).toBe("Line one\nwraps here.[^n1] Last\nline.[^n3]");
  });

  test("leaves an article that never cited the note as it was, in canonical form", () => {
    expect(forgetCitation(MIRA, "n99")).toEqual({ article: MIRA, cut: { rows: 0, sentences: 0, sections: 0 } });
  });

  test("cuts an article that no longer parses, line by line, and never refuses", () => {
    const broken = lines("[fact role]: <a <b>> [^n2]", "[fact x]: <y <z>>", "", "Kept.[^n1] Gone.[^n2]");
    expect(forgetCitation(broken, "n2")).toEqual({ article: lines("[fact x]: <y <z>>", "", "Kept.[^n1]"), cut: { rows: 1, sentences: 1, sections: 0 } });
  });

  test("leaves the article alone for a reference no citation could carry", () => {
    expect(forgetCitation(MIRA, "n 2").cut).toEqual({ rows: 0, sentences: 0, sections: 0 });
    expect(forgetCitation(MIRA, "").article).toBe(MIRA);
  });

  test("cuts a link row and the wikilink sentence, so the page is no longer linked", () => {
    const { article } = forgetCitation(MIRA, "n3");
    expect(deriveArticle(article).links.find((link) => link.origin === "row")).toBeUndefined();
    const again = forgetCitation(article, "n2").article;
    expect(deriveArticle(again).links.some((link) => link.target.slug === "biscuit")).toBe(false);
  });
});

// The forget cascade is a privacy promise: whatever carried a forgotten note's words leaves with it. Where what a line leans on is unclear,
// it goes too: cutting a line too many is the safe failure, leaving one is not.
describe("forgetCitation, in every construction", () => {
  const forget = (article: string, ref = "n1"): string => forgetCitation(article, ref).article;
  const kept = "Kept.[^n9]";

  test("an uncited sentence after the last cited one leans back on it", () => {
    expect(forget(lines(kept, "", "She was diagnosed in May.[^n1] It changed everything for her."))).toBe(kept);
    expect(forget(lines(kept, "", "Other.[^n2] She was diagnosed in May.[^n1] It changed everything."))).toBe(lines(kept, "", "Other.[^n2]"));
  });

  test("a list, table, quote or code block with no citation leans on the sentence that introduces it", () => {
    expect(forget(lines(kept, "", "Her medications:[^n1]", "", "- metformin", "- insulin"))).toBe(kept);
    expect(forget(lines(kept, "", "She takes these daily.[^n1]", "- metformin", "- insulin"))).toBe(kept);
    expect(forget(lines(kept, "", "She told me this.[^n1]", "", "> I have been ill.", "> It was hard."))).toBe(kept);
    expect(forget(lines(kept, "", "Her doses:[^n1]", "", "| Drug | Dose |", "|---|---|", "| metformin | 500 |"))).toBe(kept);
    expect(forget(lines(kept, "", "Her login script:[^n1]", "", "```", "secret", "```"))).toBe(kept);
    // Introduced by a sentence citing another note, it stays.
    expect(forget(lines(kept, "", "Her pets:[^n2]", "", "- Pip"))).toBe(lines(kept, "", "Her pets:[^n2]", "", "- Pip"));
  });

  test("a nested item leans on its parent, and goes when its parent goes", () => {
    const article = lines(kept, "", "- Allergies [^n1]", "  - peanuts", "  - shellfish [^n2]", "- Job [^n2]");
    expect(forget(article)).toBe(lines(kept, "", "- Job [^n2]"));
    // An uncited item over cited ones is a label: it stays while anything under it does.
    const labelled = lines(kept, "", "- Health:", "  - asthma [^n1]", "  - diabetes [^n2]");
    expect(forget(labelled)).toBe(lines(kept, "", "- Health:", "  - diabetes [^n2]"));
    expect(forget(labelled, "n2")).toBe(lines(kept, "", "- Health:", "  - asthma [^n1]"));
    expect(forget(forget(labelled), "n2")).toBe(kept);
  });

  test("a wrapped line that starts with a number and a dot continues its paragraph, as only a list from 1 can cut one", () => {
    expect(forget(lines(kept, "", "Her cancer diagnosis came in March", "2019. She told only her sister.[^n1]"))).toBe(kept);
    expect(forget(lines(kept, "", "Her cancer diagnosis came in March", "2019) and she told her sister.[^n1]"))).toBe(kept);
    // A list that starts at 1 or with a bullet still starts its own block, and leans on the sentence that introduces it.
    expect(forget(lines(kept, "", "Her pets:[^n2]", "1. Pip [^n1]", "2. Rex"))).toBe(lines(kept, "", "Her pets:[^n2]"));
  });

  test("an item's continuation lines go with it", () => {
    expect(forget(lines(kept, "", "- She has asthma [^n1]", "  and uses an inhaler daily.", "- Other [^n2]"))).toBe(lines(kept, "", "- Other [^n2]"));
    expect(forget(lines(kept, "", "1. asthma [^n1]", "", "   A long paragraph about it.", "", "2. other [^n2]"))).toBe(lines(kept, "", "2. other [^n2]"));
  });

  test("a quote is one block", () => {
    expect(forget(lines(kept, "", "> She said she was ill.[^n1]", "> It was hard to hear.", "lazily continued"))).toBe(kept);
  });

  test("a footnote definition for the note goes, with its continuation lines", () => {
    expect(forget(lines(`${kept} She is ill.[^n1]`, "", "[^n1]: From her diary. She wrote about lupus."))).toBe(kept);
    expect(forget(lines(kept, "", "[^n1]: From her diary.", "    She wrote about lupus.", "", "[^n9]: Fine."))).toBe(lines(kept, "", "[^n9]: Fine."));
  });

  test("a heading at any level that cites the note takes everything under it, down to the next heading as high", () => {
    const article = lines(
      kept,
      "",
      "## Health",
      "",
      "### Lupus [^n1]",
      "",
      "She manages it with rest.",
      "",
      "#### Treatment",
      "",
      "Rest.",
      "",
      "### Other",
      "",
      "Fine.[^n2]",
    );
    expect(forget(article)).toBe(lines(kept, "", "## Health", "", "### Other", "", "Fine.[^n2]"));
    // A first-level heading is taken as a section's: it never reaches past the next `##`.
    expect(forget(lines("# Lupus [^n1]", "", "Private details here.", "", "## Other", "", kept))).toBe(lines("## Other", "", kept));
  });

  test("a heading left with nothing under it goes, with the empty headings beneath it", () => {
    expect(forget(lines(kept, "", "## Health", "", "### Lupus", "", "Diagnosed in May.[^n1]", "", "### Notes"))).toBe(kept);
  });

  test("a code block that mentions the note goes whole, and a `##` inside one is not a section", () => {
    expect(forget(lines(kept, "", "```", "lupus [^n1]", "more code", "```"))).toBe(kept);
    expect(forget(lines(kept, "", "```", "[fact condition]: <lupus [^n1]>", "```"))).toBe(kept);
    const fenced = lines(kept, "", "```", "## Code heading [^n2]", "```", "", "After the fence.[^n3]");
    expect(forget(fenced, "n2")).toBe(lines(kept, "", "After the fence.[^n3]"));
  });

  test("CRLF line endings are read as line endings", () => {
    const article = ["Kept.[^n9]", "She has lupus.[^n1]", "", "## Health [^n1]", "Secret stuff.", ""].join("\r\n");
    expect(forget(article)).not.toMatch(/lupus|Secret|Health/);
    expect(forget(["- lupus [^n1]", "  more about it", "- kept [^n9]"].join("\r\n"))).not.toMatch(/lupus|more about/);
  });

  test("a citation spelled loosely, or in another case, still cites the note", () => {
    for (const mark of ["[ ^n1 ]", "[^ n1]", "[^n1 ]", "[^N1]"]) {
      // A loose mark is no footnote to the sentence reader, so the sentence after it may go too: too much, never too little.
      expect(forget(`${kept} She has lupus.${mark} Next.[^n2]`)).toMatch(/^Kept\.\[\^n9\](?: Next\.\[\^n2\])?$/);
      expect(forget(lines(`[fact condition]: <lupus ${mark}>`, "", kept))).toBe(kept);
    }
    // Only the note itself: a longer reference that starts the same is another note.
    expect(forget(`${kept} Other.[^n10]`)).toBe(`${kept} Other.[^n10]`);
  });

  test("a citation glued to punctuation, or inside a row with several, is the note's", () => {
    expect(forget(`${kept} She has lupus,[^n1] and more`)).toBe(kept);
    expect(forget(lines("[fact condition]: <lupus [^n2] [^n1] [^n3]>", "", kept))).toBe(kept);
  });
});

describe("forgetCitation, beyond English punctuation", () => {
  test("cuts one sentence of a paragraph in another script and keeps its neighbours", () => {
    // biome-ignore lint/security/noSecrets: Chinese and Japanese prose, which reads as random to the check.
    expect(forgetCitation("她住在里斯本。[^n2]她有狼疮。[^n1]", "n1").article).toBe("她住在里斯本。[^n2]");
    expect(forgetCitation("वह लिस्बन में रहती है।[^n2] उसे ल्यूपस है।[^n1]", "n1").article).toBe("वह लिस्बन में रहती है।[^n2]");
    expect(forgetCitation("She works at Acme Inc.[^n1] She lives in Lisbon.[^n2]", "n1").article).toBe("She lives in Lisbon.[^n2]");
  });
});

// Each of these pins a rule that a deliberate break of the code once passed every other test.
describe("forgetCitation, rule by rule", () => {
  const forget = (article: string, ref = "n1"): string => forgetCitation(article, ref).article;
  const kept = "Kept.[^n9]";

  test("a footnote definition is one block, even when a later sentence in it cites another note", () => {
    expect(forget(lines(kept, "", "[^n1]: Her diary says lupus. Compare [^n9]."))).toBe(kept);
  });

  test("an uncited nested item leans on its parent before the next item of the list", () => {
    const article = lines(kept, "", "- Allergies [^n2]", "  - peanuts", "- Job [^n1]");
    expect(forget(article)).toBe(lines(kept, "", "- Allergies [^n2]", "  - peanuts"));
  });

  test("a tab indents an item as four spaces", () => {
    expect(forget(lines(kept, "", "- a [^n1]", "\t- under a", "- c [^n9]"))).toBe(lines(kept, "", "- c [^n9]"));
  });

  test("a table whose header cites the note goes whole, rows citing other notes too", () => {
    expect(forget(lines(kept, "", "| Drug [^n1] | Dose |", "|---|---|", "| x | 1 [^n9] |"))).toBe(kept);
  });

  test("uncited table rows lean on the header's citation before the sentence introducing the table", () => {
    const table = lines("| Drug [^n2] | Dose |", "|---|---|", "| x | 1 |");
    expect(forget(lines("Doses:[^n1]", "", table))).toBe(table);
  });

  test("items separated by blank lines are one list", () => {
    expect(forget(lines(kept, "", "- a", "", "- b [^n1]"))).toBe(kept);
  });

  test("a block after a heading leans on nothing before the heading", () => {
    expect(forget(lines("Intro.[^n1]", "", "## Other", "", "- item"))).toBe(lines("## Other", "", "- item"));
  });

  test("the reference is read as the citations are, trimmed and in any case", () => {
    expect(forget(`${kept} Gone.[^n1]`, " N1 ")).toBe(kept);
  });
});

describe("web sources through a write", () => {
  const Source = '[web w1]: <https://www.sickkids.ca/en/about/> "About SickKids | sickkids.ca | 2026-10-19"';
  const Page = lines(
    "[fact based_in]: <Toronto [^n1]>",
    Source,
    "",
    "SickKids Hospital is in Toronto.[^n1]",
    "",
    "## About",
    "",
    "It is a paediatric hospital.[^w1]",
  );

  test("ride along a write that doesn't touch them", () => {
    expect(written(mergeMetaRows(Page, "[fact phone]: <416 [^n2]>"))).toContain(Source);
    expect(written(appendToArticle(Page, "Maya stayed a week.[^n2]"))).toContain(Source);
    expect(written(removeFactRow(Page, "based_in"))).toContain(Source);
  });

  test("go with the About section that cited them", () => {
    const after = written(replaceSection(Page, "About", "Maya was born there.[^n1]"));
    expect(after).not.toContain("[web ");
    expect(deriveArticle(after).sources).toEqual([]);
  });

  test("go when what cites them is forgotten", () => {
    const after = forgetCitation(Page, "w1").article;
    expect(after).toBe(lines("[fact based_in]: <Toronto [^n1]>", "", "SickKids Hospital is in Toronto.[^n1]"));
  });
});
