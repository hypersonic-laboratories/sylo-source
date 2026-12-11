import { describe, expect, it } from "vitest";

import { colors } from "../../design/tokens";
import { artOf } from "../chat/cards/artifacts/page/art";
import { paletteOf } from "../chat/cards/artifacts/page/tones";
import { documentPdf, layoutDocument } from "./document-pdf";
import { PLAIN_REPORT, PODCAST_PAGE } from "./document-pdf.fixture";
import { textWidth } from "./pdf-fonts";
import { readPdf } from "./pdf-read.testing";

const allText = (bytes: Uint8Array) => readPdf(bytes).pages.flatMap((p) => p.text);
const MARGIN_RIGHT = 612 - 54;

describe("a page as a PDF", () => {
  const read = readPdf(documentPdf({ title: "Sleep", body: PODCAST_PAGE }));
  const text = read.pages.flatMap((p) => p.text);

  it("is a well formed file with the page's title and more than one page", () => {
    expect(read.wellFormed).toBe(true);
    expect(read.title).toBe("Sleep");
    expect(read.pages.length).toBeGreaterThan(1);
  });

  it("draws the page's head, and not the header's source (the old file printed the `key: value` lines as text)", () => {
    const joined = text.map((t) => t.text).join("\n");
    expect(joined).not.toMatch(/sylo-page|template:|kicker:|stat:|source:|ask:|accent:|tone:/);
    expect(text.some((t) => t.text === "PODCAST SUMMARY" && t.font === "Courier")).toBe(true);
    expect(joined).toContain("WHAT THE GUESTS SAID");
    expect(joined).toContain("The Long Game, episode 214.");
  });

  it("sets the title in capitals at the display size, its last words in the tone's accent and the rest in ink", () => {
    const tone = paletteOf("light", "ocean");
    const title = text.filter((t) => t.size === 31.5);
    expect(title.map((t) => t.text).join(" ")).toBe("WHAT THE GUESTS SAID ABOUT SLEEP");
    expect(title.filter((t) => t.color === tone.text).map((t) => t.text)).toEqual(["ABOUT SLEEP"]);
    expect(title.filter((t) => t.color === colors.light.text.primary).map((t) => t.text)).toEqual(["WHAT THE GUESTS SAID"]);
  });

  it("sets the lede in a serif with its starred words in the accent's italic", () => {
    const lede = text.filter((t) => t.font.startsWith("Times"));
    expect(lede.some((t) => t.font === "Times-Italic" && t.color === paletteOf("light", "ocean").text && t.text.includes("cheapest"))).toBe(true);
    expect(lede.map((t) => t.text).join("")).not.toContain("*");
  });

  it("draws the stats, the numbered index and sections, the asks and the sources, each once", () => {
    const joined = text.map((t) => t.text);
    for (const word of [
      "90 min",
      "LENGTH",
      "3",
      "GUESTS",
      "12",
      "CLAIMS CHECKED",
      "IN THIS PAGE",
      "GO FURTHER",
      "SOURCES",
      "example.com",
      "www.example.org".replace("www.", ""),
    ]) {
      expect(joined.filter((t) => t === word).length, word).toBe(1);
    }
    // 01 02 03 once in the index and once at each section
    for (const n of ["01", "02", "03"]) expect(joined.filter((t) => t === n)).toHaveLength(2);
  });

  it("draws the page's own drawing: every shape the art function gives, in the tone's colours", () => {
    const canvas = layoutDocument({ title: "Sleep", body: PODCAST_PAGE });
    const ops = canvas.pages.flatMap((p) => p.ops);
    const shapes = artOf("explain", 0).length;
    expect(shapes).toBeGreaterThan(5);
    const circles = ops.filter((o) => o.k === "circle").length;
    // the art's circles, plus the bullets' discs and rings
    expect(circles).toBeGreaterThanOrEqual(artOf("explain", 0).filter((s) => s.kind === "circle").length - 1);
    expect(ops.some((o) => o.k === "clip")).toBe(true);
    expect(ops.some((o) => o.k === "rect" && o.fill?.toUpperCase() === paletteOf("light", "ocean").a.toUpperCase())).toBe(true);
  });

  it("links the sources, with the full address, and nothing else that is not a link", () => {
    expect(read.pages.flatMap((p) => p.links)).toEqual(["https://example.com/podcast/214", "https://www.example.org/papers/sleep-memory"]);
  });

  it("keeps every word inside the margins and a heading with the words that follow it", () => {
    for (const t of text) expect(t.x + textWidth(t.font === "Helvetica-Bold" ? "sans-bold" : "sans", t.size, t.text)).toBeLessThan(MARGIN_RIGHT + 14);
    for (const p of read.pages) {
      const body = p.text.filter((t) => t.y < 740);
      const last = body[body.length - 1];
      // a section's title is never the last thing on a page
      expect(last && last.font === "Helvetica-Bold" && last.size === 15).toBe(false);
    }
  });
});

describe("dark and light", () => {
  it("sets a light page on the light canvas and a dark page on the dark canvas, in each scheme's ink", () => {
    for (const scheme of ["light", "dark"] as const) {
      const pdf = readPdf(documentPdf({ title: "Sleep", body: PODCAST_PAGE, scheme }));
      const c = colors[scheme];
      for (const p of pdf.pages) expect(p.background).toBe(c.bg.canvas.toUpperCase());
      const ink = pdf.pages.flatMap((p) => p.text).filter((t) => t.font === "Helvetica" && t.size === 11.25);
      expect(ink.length).toBeGreaterThan(5);
      // ink for the words, the secondary grey for a list's numbers: never the other scheme's
      for (const t of ink) expect([c.text.primary.toUpperCase(), c.text.secondary.toUpperCase()]).toContain(t.color);
      expect(ink.some((t) => t.color === c.text.primary.toUpperCase())).toBe(true);
      const accent = pdf.pages.flatMap((p) => p.text).find((t) => t.text === "ABOUT SLEEP");
      expect(accent?.color).toBe(paletteOf(scheme, "ocean").text.toUpperCase());
    }
  });
});

describe("a plain document as a PDF", () => {
  const bytes = documentPdf({ title: "Quarterly notes", body: PLAIN_REPORT });
  const text = allText(bytes);

  it("sets headings in four sizes of the screen's scale, bold, and body text in the body size", () => {
    expect(text.find((t) => t.text === "Quarterly notes")).toMatchObject({ font: "Helvetica-Bold", size: 16.5 });
    expect(text.find((t) => t.text === "Numbers")).toMatchObject({ font: "Helvetica-Bold", size: 15 });
    const h = documentPdf({ title: "x", body: "# a\n\n## b\n\n### c\n\n#### d\n\ntext" });
    expect(
      allText(h)
        .filter((t) => t.font === "Helvetica-Bold" && t.size > 11.25)
        .map((t) => t.size),
    ).toEqual([16.5, 15, 13.5, 12.75]);
  });

  it("gives a document without a first heading its title, and one with a first heading no second", () => {
    expect(
      allText(documentPdf({ title: "Notes", body: "just words" }))
        .filter((t) => t.size === 16.5)
        .map((t) => t.text),
    ).toEqual(["Notes"]);
    expect(
      allText(documentPdf({ title: "Notes", body: "# Mine\n\nwords" }))
        .filter((t) => t.size === 16.5)
        .map((t) => t.text),
    ).toEqual(["Mine"]);
  });

  it("sets bold, italic and inline code in their own faces, a link underlined in the link colour and linked", () => {
    const pdf = readPdf(
      documentPdf({ title: "x", body: "a **bold** and *italic* and `code` and [here](https://example.com/x) and [bad](javascript:alert(1))" }),
    );
    const t = pdf.pages[0]?.text ?? [];
    expect(t.find((s) => s.text === "bold")?.font).toBe("Helvetica-Bold");
    expect(t.find((s) => s.text === "italic")?.font).toBe("Helvetica-Oblique");
    expect(t.find((s) => s.text === "code")).toMatchObject({ font: "Courier" });
    expect(t.find((s) => s.text === "here")?.color).toBe(colors.light.text.link.toUpperCase());
    expect(pdf.pages[0]?.links).toEqual(["https://example.com/x"]);
  });

  it("breaks a word wider than the line instead of running off the page", () => {
    const long = `https://example.com/${"segment/".repeat(40)}end`;
    for (const t of allText(documentPdf({ title: "x", body: long }))) expect(t.x + textWidth("sans", t.size, t.text)).toBeLessThanOrEqual(MARGIN_RIGHT + 0.5);
  });

  it("sets fenced code in a mono face on a shaded box, wrapped", () => {
    const canvas = layoutDocument({ title: "x", body: "```ts\nconst a = 1;\n```" });
    const ops = canvas.pages[0]?.ops ?? [];
    expect(ops.some((o) => o.k === "rect" && o.fill === colors.light.bg.sunken && (o.radius ?? 0) > 0)).toBe(true);
    expect(ops.some((o) => o.k === "text" && o.font === "mono" && o.text === "const a = 1;")).toBe(true);
  });

  it("is a file a viewer opens for an empty document, one with only a table, and text the standard fonts cannot show", () => {
    expect(readPdf(documentPdf({ title: "Empty", body: "" })).wellFormed).toBe(true);
    expect(readPdf(documentPdf({ title: "T", body: "| a | b |\n| - | - |" })).wellFormed).toBe(true);
    const odd =
      readPdf(documentPdf({ title: "Café", body: "naïve → café, 5 ≥ 3 and 日本語 © €" }))
        .pages[0]?.text.map((t) => t.text)
        .join(" ") ?? "";
    expect(odd).toContain("naïve -> café, 5 >= 3");
    expect(odd).toContain("€");
  });
});

describe("the fonts", () => {
  it("measure as the standard fonts do", () => {
    expect(textWidth("sans", 10, "Hello")).toBeCloseTo(((722 + 556 + 222 + 222 + 556) * 10) / 1000);
    expect(textWidth("sans-bold", 10, "Hello")).toBeCloseTo(((722 + 556 + 278 + 278 + 611) * 10) / 1000);
    expect(textWidth("serif", 10, "Hello")).toBeCloseTo(((722 + 444 + 278 + 278 + 500) * 10) / 1000);
    expect(textWidth("mono", 10, "abc")).toBeCloseTo(18);
  });
});
