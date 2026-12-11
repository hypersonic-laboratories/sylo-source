/**
 * The fonts a made PDF sets its words in, and what they measure: the 14 standard fonts need no file in the PDF, and their advance widths (1/1000 em)
 * come from the standard AFMs, so a line is wrapped here exactly as a reader sets it. Text is WinAnsi: what the standard fonts cannot show becomes
 * its nearest plain form ("→" "->"). A character with no plain form (Chinese, Japanese, Korean, Cyrillic, Greek) is set in a fallback font when one
 * is registered (`setFallbackFonts`; the app loads them only for a document that needs them, ./pdf-fallback.ts), and is the mark "?" when none is.
 *
 *   textWidth("sans-bold", 11, "Total")      // points
 *   pdfString("Café (1)", "sans")            // "(Caf\351 \(1\))"
 */

import type { Ttf } from "./pdf-ttf";

export type FontKey = "sans" | "sans-bold" | "sans-italic" | "sans-bold-italic" | "serif" | "serif-italic" | "mono" | "mono-bold";

/** The PDF's name for each font, and the resource name a page uses it by. */
export const FONTS: Record<FontKey, { base: string; res: string }> = {
  sans: { base: "Helvetica", res: "F1" },
  "sans-bold": { base: "Helvetica-Bold", res: "F2" },
  "sans-italic": { base: "Helvetica-Oblique", res: "F3" },
  "sans-bold-italic": { base: "Helvetica-BoldOblique", res: "F4" },
  serif: { base: "Times-Roman", res: "F5" },
  "serif-italic": { base: "Times-Italic", res: "F6" },
  mono: { base: "Courier", res: "F7" },
  "mono-bold": { base: "Courier-Bold", res: "F8" },
};

// Helvetica, Helvetica-Bold, Times-Roman and Times-Italic advance widths, ASCII 32-126 (Oblique shares Helvetica's, BoldOblique Bold's; Courier is 600)
const HELV = [
  278, 278, 355, 556, 556, 889, 667, 191, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 278, 278, 584, 584, 584,
  556, 1015, 667, 667, 722, 722, 667, 611, 778, 722, 278, 500, 667, 556, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 278, 278, 278,
  469, 556, 333, 556, 556, 500, 556, 556, 278, 556, 556, 222, 222, 500, 222, 833, 556, 556, 556, 556, 333, 500, 278, 556, 500, 722, 500, 500, 500, 334, 260,
  334, 584,
];
const HELV_BOLD = [
  278, 333, 474, 556, 556, 889, 722, 238, 333, 333, 389, 584, 278, 333, 278, 278, 556, 556, 556, 556, 556, 556, 556, 556, 556, 556, 333, 333, 584, 584, 584,
  611, 975, 722, 722, 722, 722, 667, 611, 778, 722, 278, 556, 722, 611, 833, 722, 778, 667, 778, 722, 667, 611, 722, 667, 944, 667, 667, 611, 333, 278, 333,
  584, 556, 333, 556, 611, 556, 611, 556, 333, 611, 611, 278, 278, 556, 278, 889, 611, 611, 611, 611, 389, 556, 333, 611, 556, 778, 556, 556, 500, 389, 280,
  389, 584,
];
const TIMES = [
  250, 333, 408, 500, 500, 833, 778, 180, 333, 333, 500, 564, 250, 333, 250, 278, 500, 500, 500, 500, 500, 500, 500, 500, 500, 500, 278, 278, 564, 564, 564,
  444, 921, 722, 667, 667, 722, 611, 556, 722, 722, 333, 389, 722, 611, 889, 722, 722, 556, 722, 667, 556, 611, 722, 722, 944, 722, 722, 611, 333, 278, 333,
  469, 500, 333, 444, 500, 444, 500, 444, 333, 500, 500, 278, 278, 500, 278, 778, 500, 500, 500, 500, 333, 389, 278, 500, 500, 722, 500, 500, 444, 480, 200,
  480, 541,
];
const TIMES_ITALIC = [
  250, 333, 420, 500, 500, 833, 778, 214, 333, 333, 500, 675, 250, 333, 250, 278, 500, 500, 500, 500, 500, 500, 500, 500, 500, 500, 333, 333, 675, 675, 675,
  500, 920, 611, 611, 667, 722, 611, 611, 722, 722, 333, 444, 667, 556, 833, 667, 722, 611, 722, 611, 500, 556, 722, 611, 833, 611, 556, 556, 389, 278, 389,
  422, 500, 333, 500, 500, 444, 500, 444, 278, 500, 500, 278, 278, 444, 278, 722, 500, 500, 500, 500, 389, 389, 278, 500, 444, 667, 444, 444, 389, 400, 275,
  400, 541,
];

const TABLE: Record<FontKey, readonly number[] | 600> = {
  sans: HELV,
  "sans-bold": HELV_BOLD,
  "sans-italic": HELV,
  "sans-bold-italic": HELV_BOLD,
  serif: TIMES,
  "serif-italic": TIMES_ITALIC,
  mono: 600,
  "mono-bold": 600,
};

const isBold = (font: FontKey) => font === "sans-bold" || font === "sans-bold-italic" || font === "mono-bold";

/** Windows-1252 codes for the typographic characters the copy uses (the rest of Latin-1 maps to itself): [code, regular width, bold width]. */
const WIN: Record<string, [number, number, number]> = {
  "€": [0x80, 556, 556],
  "‚": [0x82, 222, 278],
  "„": [0x84, 333, 500],
  "†": [0x86, 556, 556],
  "‡": [0x87, 556, 556],
  "‰": [0x89, 1000, 1000],
  "‹": [0x8b, 333, 333],
  "›": [0x9b, 333, 333],
  "™": [0x99, 1000, 1000],
  "’": [0x92, 222, 278],
  "‘": [0x91, 222, 278],
  "“": [0x93, 333, 500],
  "”": [0x94, 333, 500],
  "–": [0x96, 556, 556],
  "\u2014": [0x97, 1000, 1000],
  "…": [0x85, 1000, 1000],
  "•": [0x95, 350, 350],
  "·": [0xb7, 278, 278],
  "×": [0xd7, 584, 584],
  "\u00a0": [0xa0, 278, 278],
};
const PLAIN: Record<string, string> = {
  "→": "->",
  "←": "<-",
  "↑": "^",
  "↓": "v",
  "−": "-",
  "≈": "~",
  "≥": ">=",
  "≤": "<=",
  "≠": "!=",
  "✓": "+",
  "✔": "+",
  "✗": "x",
  "✘": "x",
  "☐": "[ ]",
  "☑": "[x]",
  "◦": "-",
  "▪": "-",
  "\u2009": " ",
  "\u202f": " ",
  "\u200b": "",
  "\ufe0f": "",
};

/** `fb`: set in this fallback font (an index into the registered fonts) as this glyph, not in the standard font by `code`. */
export type Glyph = { code: number; w: number; fb?: { font: number; gid: number; cp: number } };

let fallbacks: readonly Ttf[] = [];

/** The fonts that set what the standard fonts cannot, first choice first. Replaces the last set; none puts the "?" back. */
export function setFallbackFonts(fonts: readonly Ttf[]): void {
  fallbacks = fonts;
}

export const fallbackFonts = (): readonly Ttf[] => fallbacks;

/** The fallback glyph for a character, if a registered font has one. */
function fallbackGlyph(ch: string): Glyph | undefined {
  const cp = ch.codePointAt(0) ?? 0;
  for (let font = 0; font < fallbacks.length; font++) {
    const f = fallbacks[font] as Ttf;
    const gid = f.gid(cp);
    if (gid > 0) return { code: 63, w: f.advance(gid), fb: { font, gid, cp } };
  }
  return undefined;
}

/** One character as WinAnsi: its code and width in this font (an accented letter takes its base's width). */
export function glyphs(ch: string, font: FontKey): Glyph[] {
  const table = TABLE[font];
  const at = (i: number) => (table === 600 ? 600 : (table[i] ?? 556));
  const c = ch.charCodeAt(0);
  if (c >= 32 && c <= 126) return [{ code: c, w: at(c - 32) }];
  const win = WIN[ch];
  if (win) return [{ code: win[0], w: table === 600 ? 600 : isBold(font) ? win[2] : win[1] }];
  const plain = PLAIN[ch];
  if (plain !== undefined) return [...plain].flatMap((x) => glyphs(x, font));
  if (c >= 0xa0 && c <= 0xff) {
    const base = ch.normalize("NFD")[0] ?? "?";
    const b = base.charCodeAt(0);
    return [{ code: c, w: b >= 32 && b <= 126 ? at(b - 32) : 556 }];
  }
  // a compatibility form with a plain spelling ("CO₂" "ﬁ" "①"), then a picture (no glyph to set), else the mark for a letter the fonts do not have
  const compat = ch.normalize("NFKD");
  if (compat !== ch && /^[\x20-\x7e]+$/.test(compat)) return [...compat].flatMap((x) => glyphs(x, font));
  if (/\p{Extended_Pictographic}|\p{Emoji_Modifier}|\u200d/u.test(ch)) return [];
  const fallback = fallbackGlyph(ch);
  if (fallback) return [fallback];
  return [{ code: 63, w: at(63 - 32) }];
}

/** The width of a string in points at a size. */
export function textWidth(font: FontKey, size: number, s: string): number {
  let w = 0;
  for (const ch of s) for (const g of glyphs(ch, font)) w += g.w;
  return (w * size) / 1000;
}

/** A PDF string: WinAnsi bytes, escaped, everything past ASCII as octal (so the file stays 7-bit). */
export function pdfString(s: string, font: FontKey): string {
  let out = "(";
  for (const ch of s)
    for (const g of glyphs(ch, font)) {
      if (g.code === 40 || g.code === 41 || g.code === 92) out += `\\${String.fromCharCode(g.code)}`;
      else if (g.code < 32 || g.code > 126) out += `\\${g.code.toString(8).padStart(3, "0")}`;
      else out += String.fromCharCode(g.code);
    }
  return `${out})`;
}

/** A string's glyphs in runs that share a face: the standard font (`font` undefined) or one fallback font. */
export function glyphRuns(s: string, font: FontKey): { font: number | undefined; glyphs: Glyph[] }[] {
  const runs: { font: number | undefined; glyphs: Glyph[] }[] = [];
  for (const ch of s)
    for (const g of glyphs(ch, font)) {
      const last = runs[runs.length - 1];
      if (last && last.font === g.fb?.font) last.glyphs.push(g);
      else runs.push({ font: g.fb?.font, glyphs: [g] });
    }
  return runs;
}

/** A WinAnsi string of standard-font glyphs, escaped as `pdfString` does. */
export function literal(run: readonly Glyph[]): string {
  let out = "(";
  for (const g of run) {
    if (g.code === 40 || g.code === 41 || g.code === 92) out += `\\${String.fromCharCode(g.code)}`;
    else if (g.code < 32 || g.code > 126) out += `\\${g.code.toString(8).padStart(3, "0")}`;
    else out += String.fromCharCode(g.code);
  }
  return `${out})`;
}
