/**
 * What a message says when it is read, copied or quoted comes from the very blocks and spans the chat draws it from (`plainWords`), never from a
 * second pass over the Markdown. The owner's web check found the screen reader saying "Also the docs) or ab)." and a table "Python docs)" for a
 * link whose address holds a bracket pair, while the screen showed "the docs": a regex that ended an address at the first `)`.
 */
import { describe, expect, it } from "vitest";
import { type Block, isTextBlock, parseBlocks, plainWords, type Span } from "./markdown.ts";

const wiki = "https://en.wikipedia.org/wiki/Python_(programming_language)";
const ab = "https://example.com/a_b_(c)";

/** The words the chat draws for a block: its spans (or a table's cells) joined, as the renderer lays them out. */
const drawn = (b: Block): string[] => {
  const words = (spans: Span[]) => spans.map((s) => s.text).join("");
  if (isTextBlock(b)) return [words(b.spans)];
  return b.kind === "table" ? [b.head, ...b.rows].map((row) => row.map(words).join(" | ")) : [];
};

describe("a message read aloud is the message as drawn", () => {
  it("reads a link whose address holds a bracket pair as its label, in a paragraph", () => {
    const text = `Read ${wiki} and ${ab}. Also [the docs](${wiki}) or [ab](${ab}).`;
    expect(plainWords(text)).toBe(`Read ${wiki} and ${ab}. Also the docs or ab.`);
  });

  it("reads it the same inside a table cell", () => {
    const text = `| Name | Link |\n| --- | --- |\n| Docs | [Python docs](${wiki}) |\n| Ab | [ab](${ab}) |`;
    expect(plainWords(text)).toBe("Name | Link\nDocs | Python docs\nAb | ab");
  });

  it("keeps the punctuation the sentence owns, after a label or a bare address", () => {
    expect(plainWords(`(see [the page](${wiki})), and "[a](${ab})".`)).toBe('(see the page), and "a".');
    expect(plainWords(`Go to (https://example.org/inparen), then https://example.com/x?y=1!`)).toBe(
      "Go to (https://example.org/inparen), then https://example.com/x?y=1!",
    );
  });

  it("reads bold, italic and code in a label, and a bracket in the label itself, as the chat draws them", () => {
    expect(plainWords(`[**bold** and \`code\`](${ab}) then [one [two]](${ab})`)).toBe(
      drawn(parseBlocks(`[**bold** and \`code\`](${ab}) then [one [two]](${ab})`)[0]).join(""),
    );
    expect(plainWords(`[**bold** and \`code\`](${ab})`)).toBe("bold and code");
  });

  it("reads a list as bullets and numbers with the link's label, and a heading as its words", () => {
    const text = `## Where\n- [the docs](${wiki}) first\n- ${ab}\n\n1. [one](${ab})\n2. two`;
    expect(plainWords(text)).toBe(`Where\n• the docs first\n• ${ab}\n\n1. one\n2. two`);
  });

  it("shows a table's long address in full: shortened on the screen for the width, never in the words", () => {
    const long = "https://example.com/a/very/long/path/that/does/not/fit/in/a/cell";
    const text = `| Page | Link |\n| --- | --- |\n| Long | ${long} |`;
    expect(plainWords(text)).toBe(`Page | Link\nLong | ${long}`);
  });

  it("is said as it is shown to a screen reader, and whole to Copy: a table cell's bare address (owner-ui-polish-3: the label read https:// where the screen showed example.com/…)", () => {
    const text = `| Page | Link |\n| --- | --- |\n| Bare | https://example.com/bare_(x) |`;
    // what is drawn: the address without its scheme, in the cell
    expect(parseBlocks(text).flatMap(drawn).join("\n")).toBe("Page | Link\nBare | example.com/bare_(x)");
    expect(plainWords(text, true)).toBe("Page | Link\nBare | example.com/bare_(x)");
    // and what Copy and a quote hand over is the address whole
    expect(plainWords(text)).toBe("Page | Link\nBare | https://example.com/bare_(x)");
    // a paragraph and a list draw the address whole, so the two readings are one
    const para = `See https://example.com/bare_(x) and:\n- https://example.com/bare_(x)`;
    expect(plainWords(para, true)).toBe(plainWords(para));
  });

  it("equals the chat's own blocks for every shape of link, so the two can never differ", () => {
    const shapes = [
      `[the docs](${wiki}).`,
      `([the docs](${wiki}))`,
      `[a](${ab}), [b](${ab})!`,
      `[x](https://e.com/a_(b_(c)))`,
      `[x](javascript:alert(1)) and [y](${ab})`,
      `[arriving](https://exa`,
      `**[bold link](${ab})** and *[italic](${wiki})*`,
      `\\[not a link](${ab})`,
    ];
    for (const shape of shapes) {
      const blocks = parseBlocks(shape);
      expect(plainWords(shape), shape).toBe(blocks.flatMap(drawn).join("\n"));
    }
  });
});
