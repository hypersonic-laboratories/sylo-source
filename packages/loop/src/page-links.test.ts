import { describe, expect, it } from "vitest";
import { linkMentions } from "./page-links.ts";

const PAGES = [
  { address: "person/ana-souza", name: "Ana Souza" },
  { address: "person/ana", name: "Ana" },
  { address: "org/harbour-works", name: "Harbour Works" },
  { address: "place/lisbon", name: "Lisbon" },
];

const ARTICLE = [
  "[fact founded]: 2023[^n1]",
  "",
  "Kestrel is a firm in Lisbon that Ana Souza founded with Ana.[^n2] It buys from Harbour Works.[^n3]",
  "",
  "## History",
  "",
  "Ana Souza opened the first office in Lisbon in 2023.[^n4] Harbour Works supplied the rigs.[^n5] Later Harbour Works and Lisbon appear again.[^n6]",
].join("\n");

describe("the link pass", () => {
  it("links the first mention of each page in the lead and the first after it, longest names first", () => {
    const { article, report } = linkMentions(ARTICLE, PAGES, "org/kestrel");
    const [, , lead, , , , body] = article.split("\n");
    expect(lead).toBe(
      "Kestrel is a firm in [[place/lisbon|Lisbon]] that [[person/ana-souza|Ana Souza]] founded with [[person/ana|Ana]].[^n2] It buys from [[org/harbour-works|Harbour Works]].[^n3]",
    );
    expect(body).toBe(
      "[[person/ana-souza|Ana Souza]] opened the first office in [[place/lisbon|Lisbon]] in 2023.[^n4] [[org/harbour-works|Harbour Works]] supplied the rigs.[^n5] Later Harbour Works and Lisbon appear again.[^n6]",
    );
    expect(report).toEqual({ kept: 0, dropped: 0, added: 7 });
  });

  it("leaves fact rows, headings and citations alone", () => {
    const { article } = linkMentions("[fact city]: Lisbon[^n1]\n\nIt is a firm.[^n2]\n\n## Lisbon\n\nThe office is in Lisbon.[^n3]", PAGES);
    expect(article).toBe("[fact city]: Lisbon[^n1]\n\nIt is a firm.[^n2]\n\n## Lisbon\n\nThe office is in [[place/lisbon|Lisbon]].[^n3]");
  });

  it("keeps the writer's good links, and unlinks a dead link, a link to the page itself and a repeat in the same part", () => {
    const written =
      "Kestrel is a firm in [[place/lisbon|Lisbon]] and [[place/porto|Porto]] with [[org/kestrel|Kestrel]] and [[place/lisbon|Lisbon]] again.[^n1]";
    const { article, report } = linkMentions(written, [PAGES[3] as (typeof PAGES)[number], { address: "org/kestrel", name: "Kestrel" }], "org/kestrel");
    expect(article).toBe("Kestrel is a firm in [[place/lisbon|Lisbon]] and Porto with Kestrel and Lisbon again.[^n1]");
    expect(report).toEqual({ kept: 1, dropped: 3, added: 0 });
  });

  it("turns a dead link with no label, or an empty one, into its address's words", () => {
    const { article, report } = linkMentions("Ana met [[person/bob]] and [[person/zed-smith|]] in Faro.", [{ address: "person/ana", name: "Ana" }]);
    expect(article).toBe("[[person/ana|Ana]] met bob and zed smith in Faro.");
    expect(report).toEqual({ kept: 0, dropped: 2, added: 1 });
  });

  it("finds a name whole only: not inside a longer word, and a possessive counts", () => {
    const { article } = linkMentions("Analysis of Lisbonne and Lisbon's port.[^n1]", [PAGES[1] as (typeof PAGES)[number], PAGES[3] as (typeof PAGES)[number]]);
    expect(article).toBe("Analysis of Lisbonne and [[place/lisbon|Lisbon]]'s port.[^n1]");
  });

  it("is the same on a second run and never links a name shorter than three letters", () => {
    const once = linkMentions(ARTICLE, [...PAGES, { address: "org/ox", name: "Ox" }]).article;
    expect(linkMentions(once, [...PAGES, { address: "org/ox", name: "Ox" }]).article).toBe(once);
    expect(once).not.toContain("org/ox");
  });

  it('never links Sylo inside "Sylo\'s main user", whether the writer linked it or the pass would', () => {
    const pages = [{ address: "concept/sylo", name: "Sylo" }];
    const writer = linkMentions("Kestrel is a firm.\n\n## Notes\n\n[[concept/sylo|Sylo]]'s main user designs libraries.[^n1]", pages);
    expect(writer.article).toContain("Sylo's main user designs");
    expect(writer.article).not.toContain("[[concept/sylo");
    const pass = linkMentions("Kestrel is a firm.\n\n## Notes\n\nSylo's main user designs libraries.[^n1] Sylo helps.[^n2]", pages);
    expect(pass.article).toContain("Sylo's main user designs");
    expect(pass.article).toContain("[[concept/sylo|Sylo]] helps");
  });
});
