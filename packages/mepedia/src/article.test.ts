import { describe, expect, test } from "vitest";
import {
  canonicalRow,
  type DerivedArticle,
  deriveArticle,
  formatFactRow,
  formatLinkRow,
  formatWebRow,
  isWebUrl,
  outline,
  parseValidity,
  predicateLabel,
  rowsOf,
  summaryOf,
  webText,
} from "./article.ts";
import { INFOBOX_ROW_LIMIT } from "./limits.ts";

const MIRA = [
  "[fact role]: <Product designer [^n1]>",
  "[fact based_in]: <Porto [^n2]> {2024-08..}",
  "[link owns]: <pet/biscuit [^n3]>",
  "[link works-at]: <org/lumen-works [^n1]>",
  "",
  "Mira Ostrova is a product designer at [[org/lumen-works|Lumen Works]].[^n1] She lives in Porto with [[pet/biscuit|Biscuit]].[^n2]",
  "",
  "## Career",
  "",
  "She joined Lumen Works in 2022 after five years at [[org/tidewater|Tidewater]].[^n4]",
  "",
  "## Home",
  "",
  "She moved from Lisbon in 2024.[^n2]",
].join("\n");

function refusals(derived: DerivedArticle): string[] {
  return derived.problems.flatMap((problem) => (problem.kind === "refusal" ? [problem.code] : []));
}

function repairs(derived: DerivedArticle): string[] {
  return derived.problems.flatMap((problem) => (problem.kind === "repair" ? [problem.code] : []));
}

describe("deriveArticle", () => {
  const derived = deriveArticle(MIRA);

  test("reads facts with their citations and when they held", () => {
    expect(derived.ok).toBe(true);
    expect(derived.facts).toEqual([
      { predicate: "role", value: "Product designer", citations: ["n1"] },
      { predicate: "based_in", value: "Porto", citations: ["n2"], validFrom: "2024-08" },
    ]);
  });

  test("reads typed links first, then a relates-to link for each wikilinked page no row links", () => {
    expect(derived.links).toEqual([
      { relation: "owns", target: { type: "pet", slug: "biscuit" }, citations: ["n3"], origin: "row" },
      { relation: "works-at", target: { type: "org", slug: "lumen-works" }, citations: ["n1"], origin: "row" },
      { relation: "relates-to", target: { type: "org", slug: "tidewater" }, citations: [], origin: "wikilink" },
    ]);
  });

  test("lists every page the prose links, once, with its label", () => {
    expect(derived.wikilinks).toEqual([
      { target: { type: "org", slug: "lumen-works" }, label: "Lumen Works" },
      { target: { type: "pet", slug: "biscuit" }, label: "Biscuit" },
      { target: { type: "org", slug: "tidewater" }, label: "Tidewater" },
    ]);
  });

  test("lays the facts out as the infobox, labelled from the predicate", () => {
    expect(derived.infobox).toEqual([
      { predicate: "role", label: "Role", value: "Product designer" },
      { predicate: "based_in", label: "Based in", value: "Porto", validFrom: "2024-08" },
    ]);
  });

  test("splits the prose into the lead and the ## sections", () => {
    expect(derived.lead).toBe(
      "Mira Ostrova is a product designer at [[org/lumen-works|Lumen Works]].[^n1] She lives in Porto with [[pet/biscuit|Biscuit]].[^n2]",
    );
    expect(derived.sections).toEqual([
      { title: "Career", text: "She joined Lumen Works in 2022 after five years at [[org/tidewater|Tidewater]].[^n4]" },
      { title: "Home", text: "She moved from Lisbon in 2024.[^n2]" },
    ]);
  });

  test("takes the summary from the lead's first sentence, without footnotes or brackets", () => {
    expect(derived.summary).toBe("Mira Ostrova is a product designer at Lumen Works.");
  });

  test("lists every citation once, rows first", () => {
    expect(derived.citations).toEqual(["n1", "n2", "n3", "n4"]);
  });

  test("answers an article already canonical as itself, with nothing to report", () => {
    expect(derived.canonical).toBe(MIRA);
    expect(derived.problems).toEqual([]);
  });

  test("derives an empty article as an empty page", () => {
    expect(deriveArticle("")).toEqual({
      ok: true,
      canonical: "",
      facts: [],
      links: [],
      wikilinks: [],
      infobox: [],
      lead: "",
      summary: "",
      sections: [],
      citations: [],
      sources: [],
      problems: [],
    });
  });
});

describe("rows", () => {
  test("are taken from anywhere and put back on top, facts before links", () => {
    const derived = deriveArticle("Mira paints.[^n1]\n\n[link knows]: <person/tomas-reed>\n[fact role]: <Painter [^n1]>");
    expect(derived.ok).toBe(true);
    expect(derived.canonical).toBe("[fact role]: <Painter [^n1]>\n[link knows]: <person/tomas-reed>\n\nMira paints.[^n1]");
    expect(repairs(derived)).toEqual(["row_moved", "row_moved"]);
  });

  // A row demoted to text can't be told from one never written.
  test("are never demoted to prose: a line that means to be a row parses or is refused, naming the line", () => {
    const derived = deriveArticle("Lead.\n\n[fact role]: <Founder of <Lumen>>");
    expect(derived.ok).toBe(false);
    expect(derived.canonical).toBeNull();
    expect(derived.problems).toEqual([
      expect.objectContaining({ kind: "refusal", code: "row_unparseable", line: 3, text: "[fact role]: <Founder of <Lumen>>" }),
    ]);
    expect(derived.problems[0]?.kind === "refusal" && derived.problems[0].message).toContain("own delimiters");
  });

  test("are read whatever the case of `fact` or `link`, and respelled: a renderer hides `[Fact role]: <x>` as it hides a row", () => {
    const derived = deriveArticle(["[Fact role]: <Painter [^n1]>", "[LINK knows]: <person/ann>", "", "Lead."].join("\n"));
    expect(derived.facts).toEqual([{ predicate: "role", value: "Painter", citations: ["n1"] }]);
    expect(derived.links[0]).toEqual({ relation: "knows", target: { type: "person", slug: "ann" }, citations: [], origin: "row" });
    expect(derived.canonical).toBe(["[fact role]: <Painter [^n1]>", "[link knows]: <person/ann>", "", "Lead."].join("\n"));
    expect(repairs(derived)).toEqual(["row_spacing", "row_spacing"]);
  });

  test("are only lines that start [fact or [link", () => {
    const prose = ["[factory]: <not a row>", "[linkage] is prose too"].join("\n");
    const derived = deriveArticle(prose);
    expect(derived.ok).toBe(true);
    expect(derived.facts).toEqual([]);
    expect(derived.lead).toBe(prose);
  });

  test("still read a stored article that no longer parses, so a reader shows what it can", () => {
    const derived = deriveArticle("[fact role]: <Painter>\n[fact owns]: <a cat>\n\nMira paints.");
    expect(derived.ok).toBe(false);
    expect(derived.facts).toEqual([{ predicate: "role", value: "Painter", citations: [] }]);
    expect(derived.lead).toBe("Mira paints.");
  });
});

describe("repairs", () => {
  // Neither invents, drops or reinterprets a claim: the same predicate, value and citation, in one canonical spelling.
  test.for([
    ["[fact latest_sketchbook]: <Harbour studies>[^a]", "[fact latest_sketchbook]: <Harbour studies [^a]>", "citation_folded"],
    ["[fact role]: <Painter> [^a] [^b]", "[fact role]: <Painter [^a] [^b]>", "citation_folded"],
    ["[fact role]: Founder and product lead", "[fact role]: <Founder and product lead>", "brackets_added"],
    ["[fact based_in]: <Lisbon>[^r] {2025..}", "[fact based_in]: <Lisbon [^r]> {2025..}", "citation_folded"],
    ["[fact based_in]: Porto {2026-01..}", "[fact based_in]: <Porto> {2026-01..}", "brackets_added"],
    ["  [fact\trole]:<Painter>  ", "[fact role]: <Painter>", "row_spacing"],
  ])("%s is read as %s", ([written = "", canonical = "", code]) => {
    expect(canonicalRow(written)).toEqual({ row: canonical, repair: code });
    const derived = deriveArticle(written);
    expect(derived.ok).toBe(true);
    expect(derived.canonical).toBe(canonical);
    expect(repairs(derived)).toEqual([code]);
  });

  test("leave a canonical row alone", () => {
    expect(canonicalRow("[fact role]: <Painter [^a]> {2020..}")).toEqual({ row: "[fact role]: <Painter [^a]> {2020..}" });
  });

  test("refuse a value that holds the row's own delimiters, or no value at all", () => {
    for (const line of ["[fact role]: Founder of <Lumen>", "[fact role]: <a> b>", "[fact role]:", "[fact  ]: <x>", "[fact role] <Painter>"]) {
      expect(canonicalRow(line), line).toBeUndefined();
    }
  });

  test("rewrite a key that names its value into the kind and the value", () => {
    const derived = deriveArticle("[fact severe_allergy_shellfish]: <true [^n1]>\n[fact is_vegetarian]: <yes>\n\nMira.");
    expect(derived.ok).toBe(true);
    expect(derived.facts).toEqual([
      { predicate: "allergy", value: "shellfish (severe)", citations: ["n1"] },
      { predicate: "diet", value: "vegetarian", citations: [] },
    ]);
    expect(derived.problems).toEqual([
      {
        kind: "repair",
        code: "key_rewritten",
        line: 1,
        from: "[fact severe_allergy_shellfish]: <true [^n1]>",
        to: "[fact allergy]: <shellfish (severe) [^n1]>",
      },
      { kind: "repair", code: "key_rewritten", line: 2, from: "[fact is_vegetarian]: <yes>", to: "[fact diet]: <vegetarian>" },
    ]);
  });

  test("fold rows that land on one list kind through keys that named an item, the row stating the kind leading", () => {
    const derived = deriveArticle("[fact allergy_peanuts]: <true [^a]> {2019..}\n[fact role]: <Painter>\n[fact allergy]: <shellfish [^b]> {2019..}");
    expect(derived.ok).toBe(true);
    expect(derived.facts).toEqual([
      { predicate: "allergy", value: "shellfish; peanuts", citations: ["a", "b"], validFrom: "2019" },
      { predicate: "role", value: "Painter", citations: [] },
    ]);
    expect(repairs(derived)).toEqual(["key_rewritten", "rows_folded"]);
  });

  test.for([
    ["[fact allergy_peanuts]: <true>", "[fact allergy]: <shellfish> {2019..}"],
    ["[fact allergy_peanuts]: <true> {2020..}", "[fact allergy]: <shellfish> {..2019}"],
    ["[fact allergy_peanuts]: <true> {..2019}", "[fact allergy_shellfish]: <true>"],
  ])("refuse to fold %s and %s, whose spans differ: folded, one item would take the other's span", ([first = "", second = ""]) => {
    const derived = deriveArticle(`${first}\n${second}`);
    expect(refusals(derived)).toEqual(["fact_repeated"]);
    const last = derived.problems.at(-1);
    expect(last?.kind === "refusal" && last.message).toContain("span");
  });
});

describe("refusals", () => {
  test.for([
    ["[fact Role]: <Painter>", "predicate_invalid"],
    ["[fact based in]: <Porto>", "predicate_invalid"],
    ["[fact owns]: <a cat named Pip>", "relation_as_fact"],
    ["[fact owned_by]: <Lumen>", "relation_as_fact"],
    ["[fact role]: <[^n1]>", "fact_empty"],
    ["[link befriends]: <person/tomas-reed>", "relation_unknown"],
    ["[link knows]: <Tomas Reed>", "link_target_invalid"],
    ["[link knows]: <robot/tomas>", "link_target_invalid"],
    ["[link knows]: <person/tomas/reed>", "link_target_invalid"],
    ["[link works-at]: <org/lumen-works> {2019..}", "link_with_span"],
  ])("%s is refused as %s", ([line = "", code]) => {
    const derived = deriveArticle(line);
    expect(derived.ok).toBe(false);
    expect(refusals(derived)).toEqual([code]);
  });

  test("name the row that was meant when a relation is written as a fact", () => {
    const [problem] = deriveArticle("[fact owns]: <a cat named Pip>").problems;
    expect(problem?.kind === "refusal" && problem.message).toContain("[link owns]: <type/slug>");
  });

  test("are listed with the repairs in the order of the lines they name", () => {
    const derived = deriveArticle("[fact owns]: <a cat>\n[fact role]: Painter\n[fact role]: <Teacher>");
    expect(derived.problems.map((problem) => [problem.line, problem.code])).toEqual([
      [1, "relation_as_fact"],
      [2, "brackets_added"],
      [3, "fact_repeated"],
    ]);
  });

  test("hold an article to one value per predicate", () => {
    const derived = deriveArticle("[fact role]: <Painter>\n[fact role]: <Teacher>");
    expect(refusals(derived)).toEqual(["fact_repeated"]);
    expect(derived.problems[0]).toMatchObject({ line: 2 });
  });

  test("hold a single-valued kind to one value even when a key named it", () => {
    expect(refusals(deriveArticle("[fact diet]: <vegetarian>\n[fact is_vegan]: <yes>"))).toEqual(["fact_repeated"]);
  });

  test("hold a list kind stated twice outright to one row", () => {
    expect(refusals(deriveArticle("[fact allergy]: <shellfish>\n[fact allergy]: <peanuts>"))).toEqual(["fact_repeated"]);
  });

  test("refuse a link stated twice, and let the same page be linked by two relations", () => {
    expect(refusals(deriveArticle("[link knows]: <person/tomas-reed>\n[link knows]: <person/tomas-reed [^a]>"))).toEqual(["link_repeated"]);
    expect(deriveArticle("[link knows]: <person/tomas-reed>\n[link partner-of]: <person/tomas-reed>").ok).toBe(true);
  });
});

describe("validity spans", () => {
  test.for([
    ["[fact based_in]: <Porto [^r]> {2024-08..}", "2024-08", undefined],
    ["[fact based_in]: <Seoul> {2019..2021-03}", "2019", "2021-03"],
    ["[fact employer]: <Tidewater> { ..2025-06-30 }", undefined, "2025-06-30"],
    ["[fact based_in]: <Porto> {2021-03..2021}", "2021-03", "2021"],
  ])("%s held from %s to %s", ([row = "", from, to]) => {
    const [fact] = deriveArticle(row).facts;
    expect(fact?.validFrom).toBe(from);
    expect(fact?.validTo).toBe(to);
    expect(fact?.value).not.toContain("{");
    // Written back, the row says it again, so a rebuild derives the same span.
    expect(fact && deriveArticle(formatFactRow(fact)).facts).toEqual([fact]);
  });

  test.for(["{2024-13..}", "{..}", "{2021..2019}", "{since 2019}", "{2019-02-30x..}", "{19..}"])("%s is refused by name", (span) => {
    const derived = deriveArticle(`[fact based_in]: <Porto> ${span}`);
    expect(refusals(derived)).toEqual(["span_invalid"]);
    expect(derived.problems[0]?.kind === "refusal" && derived.problems[0].message).toContain("validity span");
  });

  // The pattern alone let a day that no month has through, so the page would state a date that never was.
  test.for(["{2023-02-29..}", "{2024-02-30..}", "{..2021-04-31}", "{2021-06-31..2022}"])("%s names a day no calendar has, and is refused", (span) => {
    expect(refusals(deriveArticle(`[fact based_in]: <Porto> ${span}`))).toEqual(["span_invalid"]);
  });

  test("accept the last day of each month, a leap day in a leap year", () => {
    expect(parseValidity("2024-02-29..2025-12-31")).toEqual({ from: "2024-02-29", to: "2025-12-31" });
    expect(parseValidity("2000-02-29..")).toEqual({ from: "2000-02-29" });
    expect(typeof parseValidity("1900-02-29..")).toBe("string");
  });

  test("parse into their ends, or the reason they are not one", () => {
    expect(parseValidity("2019..")).toEqual({ from: "2019" });
    expect(parseValidity("..2020-01")).toEqual({ to: "2020-01" });
    expect(parseValidity("2019")).toBe("separate the two ends with `..`");
  });
});

describe("the infobox", () => {
  test("stops at its row limit, and the facts do not", () => {
    const rows = Array.from({ length: INFOBOX_ROW_LIMIT + 5 }, (_, index) => `[fact p${String(index).padStart(2, "0")}]: <v>`);
    const derived = deriveArticle(rows.join("\n"));
    expect(derived.infobox).toHaveLength(INFOBOX_ROW_LIMIT);
    expect(derived.facts).toHaveLength(INFOBOX_ROW_LIMIT + 5);
    expect(derived.infobox.at(-1)?.predicate).toBe(`p${INFOBOX_ROW_LIMIT - 1}`);
  });

  test("keeps the order the article states the facts in, and marks how the subject relates to the person", () => {
    const derived = deriveArticle("[fact role]: <Painter>\n[fact subject_connection]: <Your sister>\n[fact based_in]: <Porto>");
    expect(derived.infobox.map((row) => row.predicate)).toEqual(["role", "subject_connection", "based_in"]);
    expect(derived.infobox[1]).toEqual({ predicate: "subject_connection", label: "Subject connection", value: "Your sister", callout: true });
    expect(derived.infobox.filter((row) => row.callout)).toHaveLength(1);
  });

  test("labels a predicate in sentence case", () => {
    expect(predicateLabel("based_in")).toBe("Based in");
    expect(predicateLabel("role")).toBe("Role");
  });
});

describe("prose", () => {
  test("links only the wikilinks a reader could follow, once each", () => {
    const derived = deriveArticle("See [[robot/r2]], [[person/Tomas Reed]], [[person/tomas-reed]] and [[person/tomas-reed|Tomas]].");
    expect(derived.wikilinks).toEqual([{ target: { type: "person", slug: "tomas-reed" } }]);
    expect(derived.links).toEqual([{ relation: "relates-to", target: { type: "person", slug: "tomas-reed" }, citations: [], origin: "wikilink" }]);
  });

  test("finds a wikilink after brackets that open nothing", () => {
    expect(deriveArticle("A stray [[ bracket and [[person/tomas-reed]].").wikilinks).toEqual([{ target: { type: "person", slug: "tomas-reed" } }]);
  });

  test("gives way to a typed row for the same page, whatever its relation", () => {
    const derived = deriveArticle("[link partner-of]: <person/tomas-reed>\n\nShe lives with [[person/tomas-reed|Tomas]].");
    expect(derived.links.map((link) => link.relation)).toEqual(["partner-of"]);
    expect(derived.wikilinks).toHaveLength(1);
  });

  test("is a lead and ## sections; a deeper heading belongs to its section and a bare ## is text", () => {
    expect(outline("Lead one.\n\n## A\n\nBody.\n\n### Deeper\n\nMore.\n##\n## B\nLast.")).toEqual({
      lead: "Lead one.",
      sections: [
        { title: "A", text: "Body.\n\n### Deeper\n\nMore.\n##" },
        { title: "B", text: "Last." },
      ],
    });
    expect(outline("## Only\n\nText.").lead).toBe("");
  });

  test("collapses runs of blank lines", () => {
    expect(deriveArticle("One.\n\n\n\nTwo.").canonical).toBe("One.\n\nTwo.");
  });
});

describe("the summary", () => {
  test.for([
    ["Mira Ostrova is a painter.[^n1] She lives in Porto.", "Mira Ostrova is a painter."],
    ["Dr. Ines Vale is a vet, e.g. for [[pet/biscuit|Biscuit]].[^n2] More.", "Dr. Ines Vale is a vet, e.g. for Biscuit."],
    ["One sentence without a stop", "One sentence without a stop"],
    ["", ""],
  ])("of %j is %j", ([lead = "", summary]) => {
    expect(summaryOf(lead)).toBe(summary);
  });

  test("is the lead's, never a section's", () => {
    expect(deriveArticle("## Career\n\nShe paints.").summary).toBe("");
  });
});

describe("row formatting", () => {
  test("writes facts and links back in canonical form", () => {
    expect(formatFactRow({ predicate: "role", value: "Painter", citations: ["a", "b"], validTo: "2020" })).toBe("[fact role]: <Painter [^a] [^b]> {..2020}");
    expect(formatLinkRow({ relation: "knows", target: { type: "person", slug: "tomas-reed" }, citations: [] })).toBe("[link knows]: <person/tomas-reed>");
  });
});

describe("code fences", () => {
  const lines = (...text: string[]): string => text.join("\n");
  // Sylo 3 has no rule for them (its derive reads every line); CommonMark does: a fenced block is code, so a `[fact ` line in one is shown
  // as code and can't be a row, and `## ` in one can't start a section. Read as a row, it was lifted out of the fence to the top.
  const fenced = lines(
    "[fact role]: <Painter [^n1]>",
    "",
    "She keeps a template.[^n1]",
    "",
    "```md",
    "[fact role]: <Sculptor [^n2]>",
    "## Not a section",
    "```",
    "",
    "~~~~",
    "[link knows]: <person/ann>",
    "~~~",
    "still code",
    "~~~~",
    "",
    "## Real",
    "",
    "Text.[^n3]",
  );

  test("a row or a heading inside a fence is code, and the article is already canonical", () => {
    const derived = deriveArticle(fenced);
    expect(derived.problems).toEqual([]);
    expect(derived.facts).toEqual([{ predicate: "role", value: "Painter", citations: ["n1"] }]);
    expect(derived.links).toEqual([]);
    expect(derived.sections.map((section) => section.title)).toEqual(["Real"]);
    expect(derived.canonical).toBe(fenced);
    // A reference in code still counts, so the write gate checks it and a forget finds it.
    expect(derived.citations).toEqual(["n1", "n2", "n3"]);
  });

  test("a fence never closed runs to the end, and a backtick fence's info string holds no backtick", () => {
    expect(deriveArticle(lines("Lead.", "", "```", "[fact role]: <x>", "## Code")).facts).toEqual([]);
    expect(deriveArticle(lines("Lead.", "", "``` a`b", "[fact role]: <x>")).facts).toEqual([{ predicate: "role", value: "x", citations: [] }]);
  });

  test("a wikilink inside a fence is code, so it links nothing", () => {
    // Sylo 3's rule for wikilinks: an edge the reader cannot click is not one the graph should claim, and in a fence it shows as code.
    const derived = deriveArticle(lines("See [[pet/biscuit]].", "", "```", "[[person/ann|Ann]]", "```"));
    expect(derived.wikilinks).toEqual([{ target: { type: "pet", slug: "biscuit" } }]);
    expect(derived.links.map((link) => link.target.slug)).toEqual(["biscuit"]);
  });

  test("a fence with CRLF line endings is a fence", () => {
    expect(deriveArticle(["Lead.", "", "```", "[fact role]: <x>", "```", ""].join("\r\n")).facts).toEqual([]);
  });

  test("a value with braces that are not a trailing span is a value", () => {
    expect(deriveArticle("[fact motto]: a} {b").facts[0]?.value).toBe("a} {b");
    expect(deriveArticle("[fact motto]: x {a}b}").facts[0]?.value).toBe("x {a}b}");
  });

  test("rows before and after a fence are rows", () => {
    const derived = deriveArticle(lines("Lead.", "", "```", "code", "```", "[fact role]: <x>"));
    expect(derived.facts).toEqual([{ predicate: "role", value: "x", citations: [] }]);
    expect(derived.canonical).toBe(lines("[fact role]: <x>", "", "Lead.", "", "```", "code", "```"));
  });
});

describe("web sources", () => {
  const lines = (...text: string[]): string => text.join("\n");
  const Sickkids = lines(
    "[fact based_in]: <Toronto [^n1]>",
    '[web w1]: <https://www.sickkids.ca/en/about/> "About SickKids | sickkids.ca | 2026-10-19"',
    "",
    "SickKids Hospital is where Maya was treated.[^n1]",
    "",
    "## About",
    "",
    "The Hospital for Sick Children is a paediatric hospital in Toronto.[^w1]",
  );

  test("reads a source's address, title, site and day, and keeps its row last among the rows", () => {
    const derived = deriveArticle(Sickkids);
    expect(derived.ok).toBe(true);
    expect(derived.sources).toEqual([
      { ref: "w1", url: "https://www.sickkids.ca/en/about/", title: "About SickKids", site: "sickkids.ca", fetchedAt: "2026-10-19" },
    ]);
    expect(derived.citations).toEqual(["n1", "w1"]);
    expect(derived.canonical).toBe(Sickkids);
    // a source's row is never prose: nothing of it reaches the lead or a section
    expect(derived.lead).toBe("SickKids Hospital is where Maya was treated.[^n1]");
    expect(derived.sections).toEqual([{ title: "About", text: "The Hospital for Sick Children is a paediatric hospital in Toronto.[^w1]" }]);
  });

  test("drops a source nothing cites, so cutting what cited it takes its row", () => {
    const derived = deriveArticle(lines('[web w2]: <https://example.org/a> "A | example.org | 2026-10-01"', "", "Lead.[^n1]"));
    expect(derived.ok).toBe(true);
    expect(derived.sources).toEqual([]);
    expect(derived.canonical).toBe("Lead.[^n1]");
    expect(repairs(derived)).toEqual(["source_unused"]);
  });

  test("refuses a row that isn't one exactly: http, a port, a quote, a bar, a bad day, a ref twice", () => {
    const bad = [
      '[web w1]: <http://example.org/a> "A | example.org | 2026-10-01"',
      '[web w1]: <https://example.org:8443/a> "A | example.org | 2026-10-01"',
      '[web w1]: <https://192.168.0.1/a> "A | example.org | 2026-10-01"',
      '[web w1]: <https://-bad.example.org/a> "A | example.org | 2026-10-01"',
      '[web w1]: <https://user@example.org/a> "A | example.org | 2026-10-01"',
      '[web w1]: <https://example.org/[^n1]> "A | example.org | 2026-10-01"',
      '[web w1]: <https://example.org/a> "A | B | example.org | 2026-10-01"',
      '[web w1]: <https://example.org/a> "A | example.org | 2026-02-30"',
      '[web w1]: <https://example.org/a> " A | example.org | 2026-10-01"',
      '[web w0]: <https://example.org/a> "A | example.org | 2026-10-01"',
      '[web n1]: <https://example.org/a> "A | example.org | 2026-10-01"',
      "[web w1]: <https://example.org/a>",
    ];
    for (const row of bad) {
      expect(refusals(deriveArticle(lines(row, "", "Lead.[^w1]"))), row).toEqual(["source_invalid"]);
    }
    const twice = lines(
      '[web w1]: <https://example.org/a> "A | example.org | 2026-10-01"',
      '[web w1]: <https://example.org/b> "B | example.org | 2026-10-01"',
      "",
      "Lead.[^w1]",
    );
    expect(refusals(deriveArticle(twice))).toEqual(["source_repeated"]);
  });

  test("checks an address as the app opens one: https, a host name, nothing that could close a row or open a citation", () => {
    expect(isWebUrl("https://en.wikipedia.org/wiki/The_Hospital_for_Sick_Children")).toBe(true);
    expect(isWebUrl("https://example.org")).toBe(true);
    expect(isWebUrl("https://example.org/a?b=c#d")).toBe(true);
    for (const url of [
      "http://example.org",
      "https://localhost/a",
      "https://EXAMPLE.org",
      "https://example.org/a b",
      "https://example.org/<x>",
      "javascript:alert(1)",
      `https://example.org/${"a".repeat(600)}`,
    ]) {
      expect(isWebUrl(url), url).toBe(false);
    }
  });

  test("counts an address's length in code points, as the grammar counts every length, not in UTF-16 units", () => {
    const base = "https://example.org/";
    expect(isWebUrl(`${base}${"🌍".repeat(600 - base.length)}`)).toBe(true);
    expect(isWebUrl(`${base}${"🌍".repeat(601 - base.length)}`)).toBe(false);
    expect(isWebUrl(`${base}${"é".repeat(600 - base.length)}`)).toBe(true);
  });

  test("makes a title or a site safe to keep: no delimiter, one line, cut short", () => {
    expect(webText('  About "SickKids" | Toronto <b>[x]</b>\n', 120)).toBe("About SickKids Toronto b x /b");
    expect(Array.from(webText("é".repeat(200), 120))).toHaveLength(120);
  });

  test("writes a row back as it reads, and rowsOf puts sources after links", () => {
    const source = { ref: "w3", url: "https://example.org/a", title: "A", site: "example.org", fetchedAt: "2026-10-01" };
    expect(formatWebRow(source)).toBe('[web w3]: <https://example.org/a> "A | example.org | 2026-10-01"');
    expect(rowsOf({ facts: [], links: [], sources: [source] })).toEqual([formatWebRow(source)]);
  });
});
