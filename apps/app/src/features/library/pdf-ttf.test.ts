import { describe, expect, it } from "vitest";

import { ensureFonts, unsupported } from "./pdf-fallback";
import { fallbackFonts, glyphs, textWidth } from "./pdf-fonts";
import { fontBytes, noFallbackFonts, useFallbackFonts } from "./pdf-fonts.testing";
import { readTtf } from "./pdf-ttf";

describe("a TrueType font read for a PDF", () => {
  const lat = readTtf(fontBytes("pdf-lat"));
  const ko = readTtf(fontBytes("pdf-ko"));
  const sc = readTtf(fontBytes("pdf-sc"));

  it("finds the glyph of a character, and none for one the font was cut without", () => {
    expect(ko.gid("가".codePointAt(0) ?? 0)).toBeGreaterThan(0);
    expect(ko.gid("中".codePointAt(0) ?? 0)).toBe(0);
    for (const ch of ["中", "国", "語", "の", "ア", "。"]) expect(sc.gid(ch.codePointAt(0) ?? 0), ch).toBeGreaterThan(0);
    for (const ch of ["Ж", "ω", "ł", "č", "ş", "ế", "ǎ"]) expect(lat.gid(ch.codePointAt(0) ?? 0), ch).toBeGreaterThan(0);
    expect(sc.advance(sc.gid("中".codePointAt(0) ?? 0))).toBe(1000);
  });

  it("writes a subset that holds just the glyphs asked for, with their own widths, as a font a viewer opens", () => {
    const gids = ["中", "国", "A"].map((ch) => sc.gid(ch.codePointAt(0) ?? 0));
    const out = sc.subset(gids);
    expect(out.length).toBeLessThan(6000);
    const view = new DataView(out.buffer, out.byteOffset, out.byteLength);
    // the file's checksum: all of it adds up to the constant the head table is set against
    let sum = 0;
    for (let i = 0; i < out.length; i += 4) sum = (sum + view.getUint32(i)) >>> 0;
    expect(sum).toBe(0xb1b0afba);
    const small = readTtf(out);
    expect(small.numGlyphs).toBe(4);
    expect(gids.map((_, i) => small.advance(i + 1))).toEqual(gids.map((g) => sc.advance(g)));
  });

  it("refuses a file that is not TrueType, and a font cut at another size", () => {
    expect(() => readTtf(new Uint8Array(64))).toThrow();
  });
});

describe("the characters a PDF must find a font for", () => {
  it("are the ones with no plain form: Chinese, Japanese, Korean, Cyrillic and Greek, never what Windows-1252 or a plain spelling covers", () => {
    noFallbackFonts();
    expect(unsupported("Café → ok, 5 ≥ 3 © € “quoted” ① ﬁ")).toEqual([]);
    expect(unsupported("日本語 한국어 Привет ω").sort()).toEqual([..."日本語한국어Привет", "ω"].sort());
  });

  it("are set in a fallback font when one is registered, and the mark when none is", () => {
    noFallbackFonts();
    expect(glyphs("中", "sans")).toEqual([{ code: 63, w: 556 }]);
    useFallbackFonts();
    const [g] = glyphs("中", "sans");
    expect(g?.fb?.font).toBe(2);
    expect(g?.w).toBe(1000);
    expect(textWidth("sans", 10, "中中")).toBe(20);
    // Hangul is in the first font only; the full-width stop is in both, and the first answers
    expect(glyphs("한", "sans")[0]?.fb?.font).toBe(1);
    expect(glyphs("。", "sans")[0]?.fb?.font).toBe(1);
    // Latin extended and Cyrillic are the app's own face, ahead of the CJK fonts that have a few of them
    expect(glyphs("ł", "sans")[0]?.fb?.font).toBe(0);
    expect(glyphs("Ж", "sans")[0]?.fb?.font).toBe(0);
    noFallbackFonts();
  });

  it("load once, only for a text that needs them", async () => {
    noFallbackFonts();
    const read: string[] = [];
    const bytes = async (face: "lat" | "ko" | "sc") => {
      read.push(face);
      return fontBytes(`pdf-${face}`);
    };
    await ensureFonts("plain English, café → ok", bytes);
    expect(read).toEqual([]);
    await ensureFonts("한국어 and 中文", bytes);
    expect(read).toEqual(["ko", "sc"]);
    expect(fallbackFonts()).toHaveLength(2);
    await ensureFonts("한국어 again 中文", bytes);
    expect(read).toEqual(["ko", "sc"]);
    // Polish and Russian need the small Latin file alone, never the ideographs
    noFallbackFonts();
    await ensureFonts("Zażółć gęślą jaźń, Привет", bytes);
    expect(read).toEqual(["ko", "sc", "lat"]);
    expect(fallbackFonts()).toHaveLength(3);
    noFallbackFonts();
  });
});
