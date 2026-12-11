// The Kit's PDF: a well-formed one-page file (every cross-reference points at its object), holding the 24 words numbered and nothing else of the
// person's.
import { ENGLISH_WORDS } from "@sylo/protocol/recovery-words";
import { describe, expect, it } from "vitest";

import { kitPdf } from "./kitPdf";

const WORDS = ENGLISH_WORDS.slice(40, 64);
const text = (bytes: Uint8Array) => new TextDecoder("latin1").decode(bytes);

describe("the Kit as a PDF", () => {
  it("is a PDF whose cross-reference table points at each object", () => {
    const pdf = text(kitPdf(WORDS));
    expect(pdf.startsWith("%PDF-1.4\n")).toBe(true);
    expect(pdf.trimEnd().endsWith("%%EOF")).toBe(true);
    const table = pdf.slice(Number(/startxref\n(\d+)/.exec(pdf)?.[1]));
    expect(table.startsWith("xref\n0 9\n")).toBe(true);
    const offsets = [...table.matchAll(/(\d{10}) 00000 n /g)].map((match) => Number(match[1]));
    expect(offsets).toHaveLength(8);
    offsets.forEach((offset, index) => expect(pdf.slice(offset).startsWith(`${index + 1} 0 obj\n`)).toBe(true));
  });

  it("states a stream length that is the stream's", () => {
    const pdf = text(kitPdf(WORDS));
    const declared = Number(/\/Length (\d+)/.exec(pdf)?.[1]);
    const stream = /stream\n([\s\S]*)\nendstream/.exec(pdf)?.[1] ?? "";
    expect(stream).toHaveLength(declared);
  });

  it("holds all 24 words, numbered, in order, and the words alone", () => {
    const pdf = text(kitPdf(WORDS));
    const drawn = [...pdf.matchAll(/\/MB 19 Tf [\d.]+ g [\d.]+ [\d.]+ Td \(([a-z]+)\) Tj/g)].map((match) => match[1]);
    expect(drawn).toEqual(WORDS);
    const numbers = [...pdf.matchAll(/\/M 13 Tf [\d.]+ g [\d.]+ [\d.]+ Td \(([ \d]+)\) Tj/g)].map((match) => Number(match[1]));
    expect(numbers).toEqual(Array.from({ length: 24 }, (_, i) => i + 1));
    expect(pdf).not.toMatch(/@|https?:/);
  });

  it("is never made from anything but 24 words of lowercase letters", () => {
    expect(() => kitPdf(WORDS.slice(1))).toThrow();
    expect(() => kitPdf([...WORDS.slice(1), "(bad)"])).toThrow();
  });
});
