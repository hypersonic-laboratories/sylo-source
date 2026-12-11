import { describe, expect, it } from "vitest";

import { parseBlocks } from "@/fx/markdown";

import { opensList, pillLabel, pillText, siteName, sourceGroups, sourceLabel, sourceRowLines, sourceRows } from "./source-chips";

/** The links of a line as the run a reply's closing paragraph of only links makes, after a short label and a colon at most: no word is read. */
const sourceRun = (md: string) => sourceGroups(parseBlocks(`Answer.\n\n${md}`), false)[0]?.run ?? null;

describe("siteName", () => {
  it("is the main label of the host", () => {
    expect(siteName("thenewstack.io")).toBe("thenewstack");
    expect(siteName("www.skiplagged.com")).toBe("skiplagged");
    expect(siteName("securitybrief.com.au")).toBe("securitybrief");
    expect(siteName("news.bbc.co.uk")).toBe("bbc");
    expect(siteName("github.com")).toBe("github");
    expect(siteName("192.0.2.1")).toBe("192.0.2.1");
    expect(siteName("example.com.")).toBe("example.com.");
  });
});

describe("sourceRun", () => {
  it("reads a sources line, naming each site from its address", () => {
    const run = sourceRun(
      "[The New Stack](https://thenewstack.io/a), [OpenCode issue #3281](https://github.com/sst/opencode/issues/3281), [x](https://thenewstack.io/a)",
    );
    expect(run?.lead).toBe("Sources");
    expect(run?.sources.map((s) => [s.site, s.title, s.n])).toEqual([
      ["thenewstack", "The New Stack", 1],
      ["github", "OpenCode issue #3281", 2],
    ]);
  });
  it("reads one inline source", () => {
    expect(sourceRun("[SFO to JFK on Skiplagged](https://skiplagged.com/x)")?.sources[0]?.host).toBe("skiplagged.com");
  });
  it("says the site the address is at, not the words written for it", () => {
    expect(sourceRun("[paypal.com](https://evil.example.net/login)")?.sources[0]?.site).toBe("example");
  });
  it("is not a run when no link is in it, whatever it starts with", () => {
    expect(sourceRun("Sources: none")).toBeNull();
  });
});

describe("the same site twice", () => {
  it("keeps two pages of one site", () => {
    const run = sourceRun("[one](https://github.com/a/1), [two](https://github.com/a/2)");
    expect(run?.sources.map((s) => s.site)).toEqual(["github", "github"]);
  });
});

describe("labels", () => {
  it("says a count to a screen reader, and a source by its title then its host", () => {
    const run = sourceRun("[A page](https://a.com/x), [B](https://b.org/y)");
    expect(run && pillLabel(run)).toBe("2 sources");
    expect(run && sourceLabel(run.sources[0] as never)).toBe("A page, a.com");
    const one = sourceRun("[A page](https://a.com/x)");
    expect(one && pillLabel(one)).toBe("1 source");
  });
});

describe("a source's row", () => {
  const run = (md: string) => sourceRun(md)?.sources ?? [];

  it("is the page's title over the host it opens at", () => {
    expect(sourceRowLines(run("[Node.js Download](https://nodejs.org/en/download)")[0] as never)).toEqual({
      title: "Node.js Download",
      sub: "nodejs.org",
    });
  });

  it("is the host over the page's path in words when the title only repeats the site", () => {
    const [a, b, c] = run(
      "[nodejs](https://nodejs.org/en/download), [nodejs.org](https://www.nodejs.org/docs/getting-started.html), [Nodejs](https://nodejs.org/)",
    );
    expect(sourceRowLines(a as never)).toEqual({ title: "nodejs.org", sub: "Download" });
    expect(sourceRowLines(b as never)).toEqual({ title: "nodejs.org", sub: "Getting started" });
    expect(sourceRowLines(c as never)).toEqual({ title: "nodejs.org", sub: "" });
  });

  it("never reads the same on two lines of a row, or on two rows", () => {
    const rows = sourceRows(run("[A page](https://a.com/x/one), [A page](https://a.com/x/two), [a](https://a.com/x/three), [a.com](https://a.com/)"));
    for (const row of rows) expect(row.title.toLowerCase()).not.toBe(row.sub.toLowerCase());
    expect(new Set(rows.map((r) => `${r.title}|${r.sub}`)).size).toBe(rows.length);
  });

  it("is one row for one address, whatever its scheme, www, slash or fragment", () => {
    const l = run("[A](https://a.com/x), [A again](http://www.a.com/x/#top), [B](https://b.com/y)");
    expect(l.map((s) => s.href)).toEqual(["https://a.com/x", "https://b.com/y"]);
  });
});

describe("sourceGroups", () => {
  const groups = (md: string, streaming = false) => sourceGroups(parseBlocks(md), streaming);
  it("makes the pill only once the reply has stopped streaming", () => {
    const md = "Answer.\n\n[A](https://a.com/x), [B](https://b.org/y)";
    expect(groups(md, true)).toEqual([]);
    const [g] = groups(md);
    expect(g?.run.sources).toHaveLength(2);
    expect(g && pillText(g.run)).toBe("Sources · 2");
  });
  it("reads a closing list under any heading, or none, and takes the heading's words for nothing", () => {
    const [g] = groups("Here you go.\n\n- [A page](https://a.com/x)\n- [B](https://b.org/y)\n- [C](https://c.net/z)\n");
    expect(g?.start).toBe(1);
    expect(g?.run.sources.map((s) => s.host)).toEqual(["a.com", "b.org", "c.net"]);
    expect(groups("Answer.\n\n1. [A](https://a.com/x) -\n2. [B](https://b.org/y)")[0]?.run.sources).toHaveLength(2);
  });
  it("does not read a Sources line or heading in the middle of a reply", () => {
    expect(groups("[A](https://a.com/x), [B](https://b.org/y)\n\nAnd then more words.")).toEqual([]);
    expect(groups("**Sources**\n\n- [A](https://a.com/x)\n- [B](https://b.org/y)\n\nAnd then more words.")).toEqual([]);
  });
  it("reads a links-only list that closes the reply, and a closing paragraph of links", () => {
    const [g] = groups("Answer text.\n\n- [A](https://a.com/x)\n- [B](https://b.org/y)");
    expect([g?.start, g?.end, g?.run.lead]).toEqual([1, 3, "Sources"]);
    expect(groups("Answer.\n\n[A](https://a.com/x) · [B](https://b.org/y)")[0]?.run.sources).toHaveLength(2);
  });
  it("leaves ordinary lists, one stray link and links in the middle of the reply as they are", () => {
    expect(groups("Try these:\n\n- [A](https://a.com/x) is fast\n- [B](https://b.org/y) is slow")).toEqual([]);
    expect(groups("Answer.\n\n**Sources:** [A](https://a.com/x), [B](https://b.org/y)")).toEqual([]);
    expect(groups("- [A](https://a.com/x)\n- [B](https://b.org/y)\n\nAnd then more words.")).toEqual([]);
    expect(groups("Answer.\n\n- none yet")).toEqual([]);
  });
});

describe("one source", () => {
  it("is the same Sources pill as several, and expands", () => {
    const one = sourceRun("[A page](https://a.com/x)");
    expect(one && pillText(one)).toBe("Sources · 1");
    expect(one && opensList(one)).toBe(true);
  });
});
