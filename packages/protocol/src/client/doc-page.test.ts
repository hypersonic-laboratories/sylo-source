// biome-ignore-all lint/security/noSecrets: sample page text, which only looks random.

import { growth } from "@sylo/growth";
import { describe, expect, test } from "vitest";
import { excerptOf } from "./artifacts.ts";
import { fitPage, ledeParts, PAGE_LIMITS, pageParts, pageProblem, pageSections, readPage, startsAsPage } from "./doc-page.ts";

const HEAD = [
  ":::sylo-page",
  "template: story",
  "kicker: THIRD EYE BLIND · ELEKTRA RECORDS · 1997",
  "title: Semi-Charmed Life",
  "accent: Life",
  "lede: It sounded like the happiest song of the summer, and was *on purpose* about a crash.",
  "credits: Written by Stephan Jenkins",
  "tone: coral",
  "stat: No. 4 | Hot 100 peak",
  "stat: 43 weeks | on the chart",
  "ask: Go deeper on the credit dispute",
  "source: Wikipedia | https://en.wikipedia.org/wiki/Semi-Charmed_Life",
  ":::",
].join("\n");
const PAGE = `${HEAD}\n\n## The concert\n\nText.\n\n## The edits\n\nMore.\n`;

describe("readPage", () => {
  test("reads a whole page: the head's parts, the sources' hosts, and the body after it", () => {
    const read = readPage(PAGE);
    expect(read?.problems).toEqual([]);
    expect(read?.open).toBe(false);
    expect(read?.page).toEqual({
      template: "story",
      kicker: "THIRD EYE BLIND · ELEKTRA RECORDS · 1997",
      title: "Semi-Charmed Life",
      accent: "Life",
      lede: "It sounded like the happiest song of the summer, and was *on purpose* about a crash.",
      credits: "Written by Stephan Jenkins",
      tone: "coral",
      stats: [
        { value: "No. 4", label: "Hot 100 peak" },
        { value: "43 weeks", label: "on the chart" },
      ],
      asks: ["Go deeper on the credit dispute"],
      sources: [{ title: "Wikipedia", url: "https://en.wikipedia.org/wiki/Semi-Charmed_Life", host: "en.wikipedia.org" }],
    });
    expect(read?.body.startsWith("## The concert")).toBe(true);
    expect(pageSections(read?.body ?? "")).toEqual(["The concert", "The edits"]);
  });

  test("a text that doesn't open with the block, or whose block has no title, is not a page", () => {
    expect(readPage("# A report\n\nWords.")).toBeUndefined();
    expect(readPage("Intro\n:::sylo-page\ntitle: X\n:::\n## A")).toBeUndefined();
    expect(readPage(":::sylo-page\nkicker: Only\n:::\n## A")).toBeUndefined();
    expect(readPage("```js\ntitle: X\n```")).toBeUndefined();
  });

  test("a template or tone it doesn't know falls back, and is named", () => {
    const read = readPage(":::sylo-page\ntitle: X\ntemplate: poster\ntone: neon\n:::\n## A\n\nb");
    expect(read?.page.template).toBe("story");
    expect(read?.page.tone).toBeUndefined();
    expect(read?.problems).toEqual(["template is one of story, explain, compare, guide", "tone is one of coral, ocean, forest, plum, gold, slate"]);
  });

  test("an accent counts only when the title ends with it, whatever the case", () => {
    expect(readPage(":::sylo-page\ntitle: Heat pumps explained\naccent: EXPLAINED\n:::\n## A")?.page.accent).toBe("EXPLAINED");
    const read = readPage(":::sylo-page\ntitle: Heat pumps\naccent: Cold\n:::\n## A");
    expect(read?.page.accent).toBeUndefined();
    expect(read?.problems).toEqual(["accent is the last words of the title"]);
  });

  test("a source is https with a public-looking name: no http, no user-info, no port, no bare host, no javascript", () => {
    for (const url of ["http://a.com/x", "https://u:p@a.com/x", "https://a.com:8443/x", "https://localhost/x", "javascript:alert(1)", "a.com/x", ""]) {
      const read = readPage(`:::sylo-page\ntitle: X\nsource: A | ${url}\n:::\n## A`);
      expect(read?.page.sources, url).toEqual([]);
      expect(read?.problems.length, url).toBe(1);
    }
    expect(readPage(":::sylo-page\ntitle: X\nsource: A | B | https://www.a.com/x\n:::\n## A")?.page.sources).toEqual([
      { title: "A | B", url: "https://www.a.com/x", host: "a.com" },
    ]);
  });

  test("counts and lengths hold: a sixth stat, a fourth ask, a ninth source, and over-long words are named and left out", () => {
    const stats = Array.from({ length: 6 }, (_, i) => `stat: ${i} | l`).join("\n");
    expect(readPage(`:::sylo-page\ntitle: X\n${stats}\n:::\n## A`)?.page.stats).toHaveLength(PAGE_LIMITS.stats);
    const long = "x".repeat(PAGE_LIMITS.kicker + 1);
    const read = readPage(`:::sylo-page\ntitle: X\nkicker: ${long}\nkicker: again\n:::\n## A`);
    expect(read?.page.kicker).toBeUndefined();
    expect(read?.problems).toContain(`kicker is over ${PAGE_LIMITS.kicker} characters`);
    expect(read?.problems).toContain("kicker is given twice");
  });

  test("lengths are in code points, so emoji and accents count once", () => {
    const kicker = "😀".repeat(PAGE_LIMITS.kicker);
    expect(readPage(`:::sylo-page\ntitle: X\nkicker: ${kicker}\n:::\n## A`)?.page.kicker).toBe(kicker);
    expect(readPage(`:::sylo-page\ntitle: X\nkicker: ${kicker}😀\n:::\n## A`)?.page.kicker).toBeUndefined();
    const title = "😀".repeat(PAGE_LIMITS.title);
    expect(readPage(`:::sylo-page\ntitle: ${title}\n:::\n## A`)).toMatchObject({ page: { title }, problems: [] });
    const over = readPage(`:::sylo-page\ntitle: ${title}😀\n:::\n## A`);
    expect(over?.page.title).toBe(title);
    expect(over?.problems).toEqual([`title is over ${PAGE_LIMITS.title} characters`]);
  });

  test("a stat's label keeps everything after the first bar", () => {
    expect(readPage(":::sylo-page\ntitle: X\nstat: 3 | a | b\n:::\n## A")?.page.stats).toEqual([{ value: "3", label: "a | b" }]);
  });

  test("an excerpt cut inside the block reads as far as it goes", () => {
    const cut = excerptOf(PAGE);
    const read = readPage(cut.slice(0, 120));
    expect(read?.open).toBe(true);
    expect(read?.page.title).toBe("Semi-Charmed Life");
    expect(read?.body).toBe("");
  });

  test("unknown keys are ignored for a later minor, and hostile text does nothing", () => {
    const read = readPage(":::sylo-page\ntitle: <script>alert(1)</script>\nimage: https://x.example/a.png\nstyle: color:red\n:::\n## A");
    expect(read?.problems).toEqual([]);
    expect(read?.page.title).toBe("<script>alert(1)</script>");
    expect(Object.keys(read?.page ?? {})).not.toContain("image");
  });
});

describe("headings", () => {
  test("only closing marks after a space are dropped, as CommonMark has it", () => {
    expect(pageSections("## Learning C#\n\n## One ##\n\n## Two #")).toEqual(["Learning C#", "One", "Two"]);
  });

  test("a very long heading line costs no more than a short one to read", () => {
    // A wall-clock bound measures the runner's load, not the growth, so `growth` reads the line at a length (ten times over) and at ten times it, in the same process, which is the
    // same total work if the cost is linear: the ratio is about 1 for a linear read and about 10 for a quadratic one, and is bounded well between.
    for (const filler of [" ", "#", " #"]) {
      const { small, large, ratio } = growth((length) => {
        const markdown = `## a${filler.repeat(length)}b\n\n## B`;
        return () => {
          pageSections(markdown);
        };
      }, 8_000);
      expect(ratio, `filler "${filler}": 8,000 ten times over took ${small} ms, 80,000 took ${large} ms`).toBeLessThan(4);
    }
  }, 120_000);
});

describe("pageSections", () => {
  test("lists ## headings outside code fences, and not # or ###", () => {
    expect(pageSections("# T\n\n## One\n\n```\n## not\n```\n\n### Sub\n\n##  Two ##\n\ntext")).toEqual(["One", "Two"]);
  });
});

describe("ledeParts", () => {
  test("splits at *italic* marks", () => {
    expect(ledeParts("a *b* c")).toEqual([
      { text: "a ", em: false },
      { text: "b", em: true },
      { text: " c", em: false },
    ]);
    expect(ledeParts("plain")).toEqual([{ text: "plain", em: false }]);
  });
});

describe("pageProblem", () => {
  test("a plain document is none of its business", () => {
    expect(pageProblem("# Report\n\n## One\n\ntext")).toBeUndefined();
  });

  test("a whole page passes", () => {
    expect(pageProblem(PAGE)).toBeUndefined();
  });

  test("names the first thing to fix", () => {
    expect(pageProblem(":::sylo-page\nkicker: x\n:::\n## A")).toBe("A page needs a title: line in its sylo-page block.");
    expect(pageProblem(":::sylo-page\ntitle: x\n## A")).toBe("The sylo-page block has no closing line: end it with a line of :::.");
    expect(pageProblem(":::sylo-page\ntitle: x\ntone: neon\n:::\n## A")).toBe("The sylo-page block: tone is one of coral, ocean, forest, plum, gold, slate.");
    expect(pageProblem(":::sylo-page\ntitle: x\n:::\nJust words.")).toBe("A page needs sections: start each with a ## heading after the block.");
    const many = Array.from({ length: 13 }, (_, i) => `## S${i}\n\nx`).join("\n\n");
    expect(pageProblem(`:::sylo-page\ntitle: x\n:::\n${many}`)).toBe("A page holds at most 12 sections.");
  });
});

describe("startsAsPage", () => {
  test("is a doctype or an html tag first, after a byte order mark, white space and comments", () => {
    expect(startsAsPage("<!DOCTYPE html><title>x</title>")).toBe(true);
    expect(startsAsPage("\uFEFF\n <!-- a --> <html lang=en>")).toBe(true);
    expect(startsAsPage("# Heading\n<html>")).toBe(false);
    expect(startsAsPage("<div>a fragment</div>")).toBe(false);
    expect(startsAsPage("")).toBe(false);
  });
});

describe("fitPage (lab's page writes)", () => {
  const many = (count: number) => Array.from({ length: count }, (_each, index) => `## Part ${index + 1}\n\nWords ${index + 1}.\n`).join("\n");
  const head = ":::sylo-page\ntitle: Interest\n:::\n\n";

  test("a page that already fits comes back as it is, with nothing named", () => {
    expect(fitPage(PAGE)).toEqual({ text: PAGE, trimmed: [] });
    expect(fitPage("# not a page")).toEqual({ text: "# not a page", trimmed: [] });
  });

  test("closes the block where the head's lines end, keeping every line of the body", () => {
    const fitted = fitPage(":::sylo-page\ntitle: Interest\nlede: Money.\n\n## One\n\nWords.");
    expect(fitted.trimmed).toEqual(["the sylo-page block had no closing line, so it was closed"]);
    expect(pageProblem(fitted.text)).toBeUndefined();
    expect(readPage(fitted.text)?.page.lede).toBe("Money.");
    expect(readPage(fitted.text)?.body).toContain("Words.");
  });

  test("cuts a section title to its limit and merges the sections past the cap into the last, keeping their words", () => {
    const fitted = fitPage(`${head}## ${"T".repeat(90)}\n\nFirst.\n\n${many(PAGE_LIMITS.sections + 1)}`);
    expect(fitted.trimmed).toEqual([`1 section title was cut to 60 characters`, `2 sections past the 12 were merged into the last`]);
    expect(pageProblem(fitted.text)).toBeUndefined();
    const { sections } = pageParts(readPage(fitted.text)?.body ?? "");
    expect(sections).toHaveLength(PAGE_LIMITS.sections);
    expect(sections[0]?.title).toBe("T".repeat(60));
    expect(sections.at(-1)?.text).toContain(`Words ${PAGE_LIMITS.sections + 1}.`);
  });

  test("a body with no section is one, titled from the page title; headings in a code fence are no sections; an open fence is closed", () => {
    const bare = fitPage(`${head}Just words.`);
    expect(pageParts(readPage(bare.text)?.body ?? "").sections.map((each) => each.title)).toEqual(["Interest"]);
    const fenced = fitPage(`${head}## One\n\n\`\`\`\n## not a section\n\`\`\`\n\n${many(PAGE_LIMITS.sections - 1)}`);
    expect(fenced.trimmed).toEqual([]);
    const open = fitPage(`${head}## One\n\n\`\`\`\ncode`);
    expect(open.trimmed).toEqual(["a code fence was left open, so it was closed"]);
    expect(pageProblem(open.text)).toBeUndefined();
  });

  test("a head with no title takes the fallback title, and without one the text is left for pageProblem to refuse", () => {
    const untitled = ":::sylo-page\nlede: Money.\n:::\n\n## One\n\nWords.";
    expect(fitPage(untitled).text).toBe(untitled);
    const fitted = fitPage(untitled, "Interest");
    expect(readPage(fitted.text)?.page.title).toBe("Interest");
    expect(fitted.trimmed).toEqual(["the sylo-page block had no title: line, so the document's title is used"]);
  });
});
