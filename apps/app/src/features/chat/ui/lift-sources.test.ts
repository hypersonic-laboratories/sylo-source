import { describe, expect, it } from "vitest";

import { parseBlocks, type Span } from "@/fx/markdown";
import { splitWalls } from "@/fx/paragraphs";

import { holdBackLink, liftSources } from "./source-chips";

const lift = (md: string, streaming = false) => liftSources(parseBlocks(md), streaming);
const texts = (md: string) => lift(md).blocks.map((b) => ("spans" in b ? (b.spans as Span[]).map((s) => s.text).join("") : ""));

describe("liftSources", () => {
  it("leaves a link in the words as a link and lifts nothing from it", () => {
    const md = "Most places ban it ([Wikipedia](https://en.wikipedia.org/wiki/X)). See the [guide](https://example.com/g) for steps.";
    const l = lift(md);
    expect(l.run).toBeNull();
    expect(texts(md)).toEqual(["Most places ban it (Wikipedia). See the guide for steps."]);
    const hrefs = l.blocks.flatMap((b) => ("spans" in b ? (b.spans as Span[]).filter((s) => s.href !== undefined).map((s) => s.href) : []));
    expect(hrefs).toEqual(["https://en.wikipedia.org/wiki/X", "https://example.com/g"]);
  });
  it("takes only the closing links-only paragraph, and leaves the inline links", () => {
    const l = lift("Answer ([A](https://a.example.com/x)).\n\n[B](https://b.example.com/y), [C](https://c.example.com/z)");
    expect(l.run?.sources.map((s) => s.href)).toEqual(["https://b.example.com/y", "https://c.example.com/z"]);
    expect(l.blocks).toHaveLength(1);
    expect(l.blocks[0]).toMatchObject({ spans: expect.arrayContaining([expect.objectContaining({ href: "https://a.example.com/x" })]) });
  });
  it("takes the closing list of only links as the run whatever its heading says, in any language, and a heading is no cue", () => {
    const h = lift("Answer.\n\n- [B](https://b.example.com/y)\n- [C](https://c.example.com/z)");
    expect(h.run?.sources).toHaveLength(2);
    expect(h.blocks).toHaveLength(1);
    const ko = lift("답변입니다.\n\n출처\n- [B](https://b.example.com/y)\n- [C](https://c.example.com/z)");
    expect(ko.run?.sources).toHaveLength(2);
    // a "Sources:" paragraph in the middle of a reply is a paragraph: the word is not read
    const mid = lift("Answer.\n\n[B](https://b.example.com/y), [C](https://c.example.com/z)\n\nMore words follow.");
    expect(mid.blocks).toHaveLength(3);
  });
  it("keeps a links list the person asked for in the words when the one closing paragraph of sources follows it", () => {
    const l = lift(
      "Here are the pairs:\n\n- [Wool](https://a.example.com/p)\n- [Tree](https://a.example.com/q)\n\n[Wool](https://a.example.com/p), [Tree](https://a.example.com/q)",
    );
    expect(l.blocks).toHaveLength(3);
    expect(l.run?.sources).toHaveLength(2);
  });
  it("leaves tel: and in-app links as they are, and code untouched", () => {
    const tel = lift("Call [988](tel:988).");
    expect(tel.run).toBeNull();
    expect(tel.blocks[0]).toMatchObject({ spans: expect.arrayContaining([expect.objectContaining({ href: "tel:988" })]) });
    expect(lift("```sylo-ui\n[x](https://a.example.com)\n```").run).toBeNull();
  });
  it("keeps a finished block's object between calls (no extra render per delta)", () => {
    const a = parseBlocks("First ([A](https://a.example.com/x)).\n\nSecond words");
    const b = parseBlocks("First ([A](https://a.example.com/x)).\n\nSecond words more");
    const first = liftSources(a, true).blocks[0];
    expect(liftSources([a[0]!, ...b.slice(1)], true).blocks[0]).toBe(first);
  });
});

describe("holdBackLink", () => {
  it("holds an unfinished link and its opening bracket, nothing else", () => {
    expect(holdBackLink("It is so ([Wiki](https://en.wiki")).toBe("It is so");
    expect(holdBackLink("It is so ([Wik")).toBe("It is so");
    expect(holdBackLink("It is so ([Wiki](https://en.wikipedia.org/x))")).toBe("It is so ([Wiki](https://en.wikipedia.org/x))");
    expect(holdBackLink("Plain words only")).toBe("Plain words only");
  });
});

describe("splitWalls", () => {
  const wall = `${"This is a sentence that runs on for a while. ".repeat(15)}`.trim();
  it("splits a wall at sentence ends, three at most together", () => {
    const out = splitWalls(parseBlocks(wall)).blocks;
    expect(out.length).toBeGreaterThanOrEqual(3);
  });
  it("splits a wall of three long sentences too", () => {
    const long = `${"A sentence with enough words in it to take a good part of a line. ".repeat(3).trim()} ${"Another set of words that goes on a while longer still. ".repeat(3).trim()}`;
    expect(splitWalls(parseBlocks(long)).blocks.length).toBeGreaterThanOrEqual(2);
  });
  it("puts a bold head that is followed by a line break on a line of its own", () => {
    const out = splitWalls(parseBlocks("**Whose law is it?**\nIt is state law.")).blocks;
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ leadIn: true });
  });
  it("keeps a one-liner and a short paragraph whole", () => {
    expect(splitWalls(parseBlocks("Closes at 5.")).blocks).toHaveLength(1);
    expect(splitWalls(parseBlocks("One. Two. Three. Four.")).blocks).toHaveLength(1);
  });
  it("moves a run-in question head onto a line of its own", () => {
    const out = splitWalls(parseBlocks("**Whose law is it?** It is state law.")).blocks;
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ leadIn: true });
  });
});
