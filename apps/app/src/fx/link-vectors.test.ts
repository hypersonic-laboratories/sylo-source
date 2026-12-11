import { describe, expect, test } from "vitest";

import { linkAt, linkSpans, parseInline, type Span } from "./markdown";

/** The links a text holds, as [words, address] pairs, read the way the chat's paragraphs, table cells, bubbles and the composer read it. */
const linked = (spans: Span[]): [string, string][] => spans.filter((s) => s.href !== undefined).map((s) => [s.text, s.href as string]);

type Vector = { name: string; text: string; links: [string, string][] };
const own = (url: string): [string, string] => [url, url];

const WIKI = "https://en.wikipedia.org/wiki/Python_(programming_language)";
const UNDERSCORE = "https://example.com/a_b_(c)";

/** Common real cases: where a written address ends. Balanced brackets belong to it; punctuation that closes the sentence, a bracket or a quote around it does not. */
const VECTORS: Vector[] = [
  { name: "a plain address", text: "see https://example.com/a for more", links: [own("https://example.com/a")] },
  { name: "a closing bracket that belongs to the address (Wikipedia)", text: WIKI, links: [own(WIKI)] },
  { name: "the same in a sentence, full stop after", text: `Read ${WIKI}.`, links: [own(WIKI)] },
  { name: "the same in brackets of its own", text: `(see ${WIKI})`, links: [own(WIKI)] },
  { name: "the same in brackets, then a comma", text: `(${WIKI}), then`, links: [own(WIKI)] },
  { name: "an underscore path with a bracketed part", text: UNDERSCORE, links: [own(UNDERSCORE)] },
  { name: "an underscore path in brackets and a full stop", text: `Two things: see (${UNDERSCORE}).`, links: [own(UNDERSCORE)] },
  { name: "a bracket that only wraps the address", text: "(see https://example.com/a)", links: [own("https://example.com/a")] },
  { name: "a bracket that wraps the address, a full stop after it", text: "(https://example.com/a).", links: [own("https://example.com/a")] },
  { name: "a square bracket that wraps the address", text: "[https://example.com/a]", links: [own("https://example.com/a")] },
  { name: "a curly bracket that wraps the address", text: "{https://example.com/a}", links: [own("https://example.com/a")] },
  { name: "balanced square brackets in a query", text: "https://example.com/?ids[]=1&ids[]=2", links: [own("https://example.com/?ids[]=1&ids[]=2")] },
  { name: "balanced square brackets at the end", text: "https://example.com/?f=[a]", links: [own("https://example.com/?f=[a]")] },
  { name: "a full stop", text: "Go to https://example.com/a.", links: [own("https://example.com/a")] },
  { name: "a comma", text: "https://example.com/a, https://example.org/b", links: [own("https://example.com/a"), own("https://example.org/b")] },
  { name: "a semicolon", text: "https://example.com/a; then", links: [own("https://example.com/a")] },
  { name: "a colon", text: "Try https://example.com/a: it works", links: [own("https://example.com/a")] },
  { name: "an exclamation mark", text: "Wow https://example.com/a!", links: [own("https://example.com/a")] },
  { name: "a question mark", text: "Have you seen https://example.com/a?", links: [own("https://example.com/a")] },
  { name: "a question mark that starts a query", text: "https://example.com/a?b=1", links: [own("https://example.com/a?b=1")] },
  { name: "several marks in a row", text: "Really, https://example.com/a?!.", links: [own("https://example.com/a")] },
  { name: "a bracket, then a full stop", text: "(https://example.com/a).", links: [own("https://example.com/a")] },
  { name: "a bracket, then a comma and a mark", text: "(https://example.com/a),!", links: [own("https://example.com/a")] },
  { name: "straight double quotes", text: 'He said "https://example.com/a" twice', links: [own("https://example.com/a")] },
  { name: "a quote, then a comma", text: 'the link "https://example.com/a", then', links: [own("https://example.com/a")] },
  { name: "straight single quotes", text: "open 'https://example.com/a' now", links: [own("https://example.com/a")] },
  { name: "curly quotes", text: "open “https://example.com/a” now", links: [own("https://example.com/a")] },
  { name: "a curly apostrophe", text: "‘https://example.com/a’", links: [own("https://example.com/a")] },
  { name: "an ellipsis", text: "see https://example.com/a…", links: [own("https://example.com/a")] },
  { name: "bold around it", text: "**https://example.com/a**", links: [own("https://example.com/a")] },
  { name: "a fullwidth bracket and full stop after it", text: "（https://example.com/a）。", links: [own("https://example.com/a")] },
  { name: "a trailing slash is the address", text: "https://example.com/", links: [own("https://example.com/")] },
  { name: "a fragment", text: "https://example.com/a#b-1.", links: [own("https://example.com/a#b-1")] },
  {
    name: "a percent-encoded bracket",
    text: "https://en.wikipedia.org/wiki/Python_%28language%29.",
    links: [own("https://en.wikipedia.org/wiki/Python_%28language%29")],
  },
  { name: "a bare site", text: "visit example.com.", links: [["example.com", "https://example.com"]] },
  {
    name: "a bare site with a bracketed path",
    text: "en.wikipedia.org/wiki/Python_(programming_language)",
    links: [["en.wikipedia.org/wiki/Python_(programming_language)", WIKI]],
  },
  {
    name: "a bare site with a bracketed path, brackets around it",
    text: "(en.wikipedia.org/wiki/Python_(programming_language))",
    links: [["en.wikipedia.org/wiki/Python_(programming_language)", WIKI]],
  },
  { name: "a bare site in brackets", text: "(example.com/a)", links: [["example.com/a", "https://example.com/a"]] },
  { name: "a bare site, then a mark", text: "is it example.com/a?", links: [["example.com/a", "https://example.com/a"]] },
  { name: "nothing after the scheme yet", text: "see https://", links: [] },
  { name: "only brackets after the scheme", text: "see https://)", links: [] },
  { name: "an address with a port and a path", text: "http://localhost:8080/a/b.", links: [own("http://localhost:8080/a/b")] },
];

describe("where a written address ends", () => {
  test.each(VECTORS)("$name: $text", ({ text, links }) => {
    expect(linked(linkSpans(text))).toEqual(links);
    expect(linked(parseInline(text))).toEqual(links);
  });

  test("the words around the address stay words, brackets and marks included", () => {
    expect(linkSpans(`(see ${WIKI}).`).map((s) => s.text)).toEqual(["(see ", WIKI, ")."]);
    expect(parseInline(`(see ${WIKI}).`).map((s) => s.text)).toEqual(["(see ", WIKI, ")."]);
  });

  test("linkAt covers the address to its last bracket that belongs to it, and no more", () => {
    expect(linkAt(`${WIKI}).`, 0)).toEqual({ len: WIKI.length, href: WIKI });
    expect(linkAt(`${UNDERSCORE}`, 0)).toEqual({ len: UNDERSCORE.length, href: UNDERSCORE });
  });
});

describe("a written link whose address holds brackets", () => {
  test("[label](address) takes the address's own brackets, and the one that closes the link", () => {
    expect(linked(linkSpans(`[Python](${WIKI}) is a language`))).toEqual([["Python", WIKI]]);
    expect(linkSpans(`[Python](${WIKI}) is a language`).map((s) => s.text)).toEqual(["Python", " is a language"]);
    expect(linked(parseInline(`see [Python](${WIKI}), and more`))).toEqual([["Python", WIKI]]);
    expect(parseInline(`see [Python](${WIKI}), and more`).map((s) => s.text)).toEqual(["see ", "Python", ", and more"]);
    expect(linked(parseInline(`[the docs](${UNDERSCORE})`))).toEqual([["the docs", UNDERSCORE]]);
  });

  test("an address with a bracket and no title still ends at the bracket that closes the link", () => {
    expect(linked(parseInline("[a](https://example.com/x) and (b)"))).toEqual([["a", "https://example.com/x"]]);
  });

  test("a link still arriving shows its label alone, whether or not the address has a bracket of its own yet", () => {
    for (const partial of [
      "[Python](",
      "[Python](https://en.wikipedia.org/wiki/Python_",
      "[Python](https://en.wikipedia.org/wiki/Python_(programming_language",
      `[Python](${WIKI}`,
    ]) {
      expect(parseInline(partial).map((s) => s.text)).toEqual(["Python"]);
    }
  });
});
