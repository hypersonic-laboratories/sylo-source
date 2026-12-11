import { describe, expect, it } from "vitest";

import { guideMarkdown, markdownBlocks, plainProse } from "./guide-article";

describe("the guide's articles as a preview", () => {
  it("drops footnote marks and page links, keeping the words", () => {
    expect(plainProse("A Sylo runs in its person's own [[concept/pod|pod]].[^n7] Next.[^n8]")).toBe("A Sylo runs in its person's own pod. Next.");
    expect(plainProse("See [[concept/pod]] too.")).toBe("See pod too.");
  });

  it("is the one guide article under its title, with its sections under headings", () => {
    const blocks = markdownBlocks(guideMarkdown());
    const titles = blocks.filter((block) => block.kind === "title").map((block) => block.text);
    expect(titles).toEqual(["Sylo"]);
    const headings = blocks.filter((block) => block.kind === "heading").map((block) => block.text);
    expect(headings).toEqual(["Core features", "Privacy", "How it differs from other AI apps"]);
    expect(blocks[0]).toEqual({ kind: "title", text: "Sylo" });
    expect(blocks[1]?.kind).toBe("para");
  });

  it("leaves no footnote mark or link syntax behind", () => {
    const text = guideMarkdown();
    expect(text).not.toMatch(/\[\^|\[\[|\]\]/);
    expect(text.length).toBeGreaterThan(500);
  });

  it("reads Markdown into titles, headings and paragraphs, joining a paragraph's lines", () => {
    expect(markdownBlocks("# One\n\nfirst\nsecond\n\n## Two\n\nthird")).toEqual([
      { kind: "title", text: "One" },
      { kind: "para", text: "first second" },
      { kind: "heading", text: "Two" },
      { kind: "para", text: "third" },
    ]);
  });
});
