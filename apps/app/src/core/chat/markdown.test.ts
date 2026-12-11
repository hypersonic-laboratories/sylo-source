import { describe, expect, it } from "vitest";
import { parseInline, parseMarkdown } from "./markdown.ts";

describe("parseInline", () => {
  it("reads bold, italic, code and links, earliest first", () => {
    expect(parseInline("Booked **Harbour Dental**, *11:00*, ref `HD-42`.")).toEqual([
      { kind: "text", text: "Booked " },
      { kind: "bold", spans: [{ kind: "text", text: "Harbour Dental" }] },
      { kind: "text", text: ", " },
      { kind: "italic", spans: [{ kind: "text", text: "11:00" }] },
      { kind: "text", text: ", ref " },
      { kind: "code", text: "HD-42" },
      { kind: "text", text: "." },
    ]);
  });

  it("makes links of web addresses only, and keeps a sentence's last stop out of a bare one", () => {
    expect(parseInline("See [their page](https://example.com/book) or https://example.com/hours.")).toEqual([
      { kind: "text", text: "See " },
      { kind: "link", text: "their page", url: "https://example.com/book" },
      { kind: "text", text: " or " },
      { kind: "link", text: "https://example.com/hours", url: "https://example.com/hours" },
      { kind: "text", text: "." },
    ]);
    expect(parseInline("[tap](javascript:alert(1))")).toEqual([{ kind: "text", text: "[tap](javascript:alert(1))" }]);
  });

  it("leaves a marker that isn't closed, as mid-stream, as text", () => {
    expect(parseInline("Booking **Harb")).toEqual([{ kind: "text", text: "Booking **Harb" }]);
    expect(parseInline("2 * 3 = 6")).toEqual([{ kind: "text", text: "2 * 3 = 6" }]);
    expect(parseInline("snake_case_names stay")).toEqual([{ kind: "text", text: "snake_case_names stay" }]);
  });

  it("nests italic inside bold", () => {
    expect(parseInline("**very *soon* now**")).toEqual([
      {
        kind: "bold",
        spans: [
          { kind: "text", text: "very " },
          { kind: "italic", spans: [{ kind: "text", text: "soon" }] },
          { kind: "text", text: " now" },
        ],
      },
    ]);
  });
});

describe("parseMarkdown", () => {
  it("splits paragraphs, lists and headings", () => {
    expect(parseMarkdown("## Saturday\nTwo options:\n\n- Bright Smiles, 9:30\n- Harbour Dental, 11:00\n\n1. Book\n2. Remind you")).toEqual([
      { kind: "heading", spans: [{ kind: "text", text: "Saturday" }] },
      { kind: "paragraph", spans: [{ kind: "text", text: "Two options:" }] },
      { kind: "list", ordered: false, items: [[{ kind: "text", text: "Bright Smiles, 9:30" }], [{ kind: "text", text: "Harbour Dental, 11:00" }]] },
      { kind: "list", ordered: true, items: [[{ kind: "text", text: "Book" }], [{ kind: "text", text: "Remind you" }]] },
    ]);
  });

  it("reads a figure before a full stop as a sentence, not a numbered list", () => {
    expect(parseMarkdown("144. anything else?")).toEqual([{ kind: "paragraph", spans: [{ kind: "text", text: "144. anything else?" }] }]);
    expect(parseMarkdown("12. twelve")).toEqual([{ kind: "list", ordered: true, items: [[{ kind: "text", text: "twelve" }]] }]);
  });

  it("keeps a paragraph's line breaks", () => {
    expect(parseMarkdown("line one\nline two")).toEqual([{ kind: "paragraph", spans: [{ kind: "text", text: "line one\nline two" }] }]);
  });

  it("reads plain text as one paragraph, and nothing as nothing", () => {
    expect(parseMarkdown("On it.")).toEqual([{ kind: "paragraph", spans: [{ kind: "text", text: "On it." }] }]);
    expect(parseMarkdown("")).toEqual([]);
  });
});
