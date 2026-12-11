// Inputs nobody would write on purpose, held to what the write gate will rely on: every function answers, quickly, the same way twice, and a
// citation is read the same way wherever it sits. Each case is as large as an article may be (`ARTICLE_MAX_BYTES`).

import { growth } from "@sylo/growth";
import { describe, expect, test } from "vitest";
import { deriveArticle, wikilinksIn } from "./article.ts";
import { ARTICLE_MAX_BYTES, articleSize, utf8Length } from "./limits.ts";
import { citationsIn, plainSentence, splitSentences } from "./sentences.ts";
import { appendToArticle, forgetCitation, renameTarget } from "./write.ts";

/** A pattern repeated to `bytes`, which is the largest article allowed unless a smaller one is asked for. */
const filled = (unit: string) => (bytes: number) => unit.repeat(Math.floor(bytes / unit.length));
/** `count` rows at the largest article, fewer in proportion for a smaller one. */
const rows = (count: number, row: (index: number) => string) => (bytes: number) =>
  Array.from({ length: Math.max(1, Math.floor((count * bytes) / ARTICLE_MAX_BYTES)) }, (_, index) => row(index)).join("\n");

// Each of these once took seconds, some tens of seconds: a character class that could run over the next `[` made every opening bracket
// scan to the end of the article.
const LARGEST: Record<string, (bytes: number) => string> = {
  "wikilink openers": filled("[["),
  "half wikilinks": filled("[[person/"),
  "wikilinks with an open label": filled("[[a/b|"),
  "citation openers": filled("[^"),
  "sentences with an unclosed citation": filled("a.[^n1"),
  // A lazy prefix beside `\s*` before the span's `{` backtracked over every space of a row's interior (10 to 20 s); so did `\s+` beside a
  // key that could itself be spaces.
  "a row with a long run of spaces inside": (bytes) => `[fact x]: <y>${" ".repeat(bytes - 20)}z`,
  "an unbracketed row with a long run of spaces inside": (bytes) => `[fact x]: y${" ".repeat(bytes - 20)}z`,
  "a row opener followed by spaces": (bytes) => `[fact${" ".repeat(bytes - 10)}x`,
  // An uncited sentence looked for the next cited one by copying the rest of its paragraph (9 s for 64K one-character sentences).
  "uncited sentences": filled(". "),
  "uncited words": filled("Word. "),
  // One value per predicate was checked against every fact before it (300 ms for 7000 rows).
  "distinct rows": rows(7000, (index) => `[fact p${index}]: <v>`),
  "distinct links": rows(4000, (index) => `[link knows]: <person/p${index}>`),
  // Spreading every kept line into one call overflowed the stack: forgetting threw on an article of blank lines.
  "blank lines": filled("\n"),
  "short lines": filled("a.\n"),
  // A web source's address is read by a pattern of its own: a host of many labels and a long path stay linear.
  "web rows": rows(1500, (index) => `[web w${(index % 999) + 1}]: <https://${"a.".repeat(20)}org/${index}> "T | s | 2026-10-01"`),
  "a web row with a long host": (bytes) => `[web w1]: <https://${"a-".repeat(bytes / 4)}> "T | s | 2026-10-01"\n\nLead.[^w1]`,
};

// A wall-clock budget on one read measures the runner's load, not the growth, so each shape is read at a tenth of the largest article and at the largest (ten times it), in the same
// process. `growth` reads the tenth ten times over, so both sides do the same total work: a linear read gives a ratio near 1, a quadratic one near 10 (what this catches
// took 100x or more the time for ten times the article).
const Tenth = Math.floor(ARTICLE_MAX_BYTES / 10);
const MostRatio = 5;

/** Expects `work` to cost at the largest article no more than the article's growth, with room for noise, over its cost at a tenth of it. */
function grows(what: string, work: (article: string) => unknown, build: (bytes: number) => string): void {
  const { small, large, ratio } = growth(
    (bytes) => {
      const article = build(bytes);
      return () => {
        work(article);
      };
    },
    Tenth,
    10,
    7,
  );
  expect(ratio, `${what}: ${small} ms for the tenth ten times, ${large} ms for the largest`).toBeLessThan(MostRatio);
}

describe("the largest adversarial articles", () => {
  test.for(Object.keys(LARGEST))("%s: derived, forgotten and written in time linear in the article", { timeout: 120_000 }, (name) => {
    const build = LARGEST[name] ?? (() => "");
    grows("derived", (article) => deriveArticle(article), build);
    grows("forgotten", (article) => forgetCitation(article, "n1"), build);
    grows("renamed", (article) => renameTarget(article, { type: "person", slug: "a" }, { type: "pet", slug: "b" }), build);
    grows("appended", (article) => appendToArticle(article, "More.[^n2]"), build);
  });
});

describe("a citation after a stray opener", () => {
  test("is read as itself, not swallowed into the opener before it", () => {
    expect(citationsIn("She works at Acme [^Inc.[^n2] now.")).toEqual(["n2"]);
    expect(splitSentences("One [^x two.[^n1] Three.")).toEqual(["One [^x two.[^n1]", "Three."]);
    expect(plainSentence("Kept [^stray[^n1] here.")).toBe("Kept [^stray here.");
  });

  test("is cut when its note is forgotten", () => {
    const { article } = forgetCitation("Kept.[^n9] She works at Acme [^Inc.[^n2] now. Fine.[^n3]", "n2");
    expect(article).not.toContain("[^n2]");
    expect(article).toContain("Kept.[^n9]");
  });

  test("a wikilink after a stray opener still links", () => {
    expect(wikilinksIn("[[[[person/ann]] and [[a [[pet/biscuit|B]]")).toEqual([
      { target: { type: "person", slug: "ann" } },
      { target: { type: "pet", slug: "biscuit" }, label: "B" },
    ]);
  });
});

/** A small seeded generator, so a failure names the seed that reproduces it. */
function generator(seed: number): { int: (below: number) => number; pick: <T>(list: readonly T[]) => T } {
  let state = seed >>> 0;
  const next = (): number => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (below: number): number => Math.floor(next() * below);
  return { int, pick: (list) => list[int(list.length)] as (typeof list)[number] };
}

// Pieces of Markdown that the grammar and the cascade must survive in any order: rows half written, brackets left open, control and bidi
// characters, lone surrogates, fences, quotes, nested items, tables, footnote definitions, headings at every level, CRLF.
const ATOMS = [
  "[fact ",
  "[link ",
  "]: ",
  "<",
  ">",
  "[^n1]",
  "[^n2]",
  "[ ^n1 ]",
  "[^N1]",
  "[[",
  "]]",
  "|",
  "/",
  "person/ann",
  "{",
  "}",
  "..",
  "2020",
  "\n",
  "\r\n",
  "\n\n",
  "## ",
  "### ",
  "# ",
  "```",
  "~~~",
  "- ",
  "  - ",
  "1. ",
  "> ",
  "| ",
  "|---|",
  "[^n1]: ",
  "    ",
  ".",
  "!",
  "?",
  "。",
  "। ",
  "… ",
  " ",
  "\t",
  "\u0000",
  "\u202e",
  "\u200f",
  "\ud800",
  "\udc00",
  "\u{1F994}",
  "é",
  "e\u0301",
  "role",
  "based_in",
  "is_vegan",
  "allergy",
  "severe_allergy_shellfish",
  "owns",
  "knows",
  "pet/biscuit",
  "[^",
  "]",
  "[",
  "\\",
  "*",
  "Dr.",
  "e.g.",
  "Inc.",
  "A.",
  "\u2028",
  "\u00a0",
  "\ufeff",
  "She has lupus",
  "text ",
];

function adversarialArticle(seed: number): string {
  const random = generator(seed);
  return Array.from({ length: 1 + random.int(60) }, () => random.pick(ATOMS)).join("");
}

/** A loose mention of a note, in any spelling the cascade promises to treat as a citation of it. */
const mentions = (ref: string): RegExp => new RegExp(String.raw`\[\s*\^\s*${ref}\s*\]`, "i");

const ADVERSARIAL_SEEDS = Array.from({ length: 3000 }, (_, index) => index + 1);

describe("adversarial articles, generated", () => {
  test("derive never throws, gives the same page twice, and its canonical article derives the same page with nothing to repair", () => {
    for (const seed of ADVERSARIAL_SEEDS) {
      const article = adversarialArticle(seed);
      const first = deriveArticle(article);
      expect(deriveArticle(article), `seed ${seed}`).toEqual(first);
      if (first.canonical !== null) {
        const again = deriveArticle(first.canonical);
        const { problems: _first, ...page } = first;
        const { problems, ...rebuilt } = again;
        expect(rebuilt, `seed ${seed}`).toEqual(page);
        expect(problems, `seed ${seed}`).toEqual([]);
        expect(again.canonical, `seed ${seed}`).toBe(first.canonical);
      }
    }
  });

  test("forgetting a note leaves no mention of it in any spelling, and forgetting it again cuts nothing", () => {
    for (const seed of ADVERSARIAL_SEEDS) {
      const article = adversarialArticle(seed);
      for (const ref of ["n1", "n2"]) {
        const { article: after } = forgetCitation(article, ref);
        expect(after, `seed ${seed}, ${ref}`).not.toMatch(mentions(ref));
        expect(forgetCitation(after, ref).cut, `seed ${seed}, ${ref}`).toEqual({ rows: 0, sentences: 0, sections: 0 });
      }
    }
  });

  test("every writer answers rather than throws", () => {
    for (const seed of ADVERSARIAL_SEEDS.slice(0, 500)) {
      const article = adversarialArticle(seed);
      expect(() => renameTarget(article, { type: "person", slug: "ann" }, { type: "pet", slug: "biscuit" })).not.toThrow();
      expect(() => appendToArticle(article, adversarialArticle(seed + 10_000))).not.toThrow();
    }
  });
});

describe("sizes at the edges", () => {
  test("count a surrogate pair as four bytes and a lone surrogate as the three its replacement takes", () => {
    // biome-ignore lint/security/noSecrets: escaped surrogates, which read as random to the check.
    for (const text of ["\ud800", "\udc00\ud800", "a\ud800b", "\u{1F994}\ud800", "\u{10FFFF}"]) {
      expect(utf8Length(text)).toBe(Buffer.byteLength(text, "utf8"));
    }
  });

  test("put an article ending in a four-byte character exactly at the ceiling, and one byte more over it", () => {
    const atCeiling = `${"a".repeat(ARTICLE_MAX_BYTES - 4)}\u{1F994}`;
    expect(articleSize(atCeiling)).toEqual({ bytes: ARTICLE_MAX_BYTES, long: true, tooLarge: false });
    expect(articleSize(`${atCeiling}a`).tooLarge).toBe(true);
  });
});
