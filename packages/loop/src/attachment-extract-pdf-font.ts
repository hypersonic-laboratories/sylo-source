// PDF fonts reduced to what text extraction needs: how a string's codes become Unicode, and roughly how wide each glyph is. Simple fonts
// use their encoding (plus Differences glyph names), composite fonts use the font's ToUnicode map; a composite font without one says nothing.

import { latin1Char } from "./attachment-extract-core.ts";
import { arrayOf, type Doc, decodeStream, deref, dictOf, nameOf, numberOf, objectAt } from "./attachment-extract-pdf-doc.ts";
import { isArray, isName, isOp, isRef, newLexer, type PdfDict, type PdfValue, readValue, strBytes, type Work } from "./attachment-extract-pdf-lex.ts";

const CMAP_ENTRIES_MAX = 70_000;

export interface Shown {
  readonly text: string;
  /** Sum of glyph widths in thousandths of an em. */
  readonly width: number;
  readonly glyphs: number;
  readonly spaces: number;
  /** True when the widths came from the font itself rather than a guess, so positions can be compared. */
  readonly exact: boolean;
}

export interface PdfFont {
  show(codes: Uint8Array): Shown;
}

const LIGATURES: ReadonlyMap<string, string> = new Map([
  ["ﬀ", "ff"],
  ["ﬁ", "fi"],
  ["ﬂ", "fl"],
  ["ﬃ", "ffi"],
  ["ﬄ", "ffl"],
  ["ﬅ", "st"],
  ["ﬆ", "st"],
]);

function expandLigatures(text: string): string {
  return text.replace(/[ﬀ-ﬆ]/g, (char) => LIGATURES.get(char) ?? char);
}

// --- encodings -------------------------------------------------------------------------------------------------------------------------

// biome-ignore lint/security/noSecrets: a character table, not a secret.
const MAC_ROMAN_HIGH = "ÄÅÇÉÑÖÜáàâäãåçéèêëíìîïñóòôöõúùûü†°¢£§•¶ß®©™´¨≠ÆØ∞±≤≥¥µ∂∑∏π∫ªºΩæø¿¡¬√ƒ≈∆«»… ÀÃÕŒœ–—“”‘’÷◊ÿŸ⁄€‹›ﬁﬂ‡·‚„‰ÂÊÁËÈÍÎÏÌÓÔÒÚÛÙıˆ˜¯˘˙˚¸˝˛ˇ";

const ASCII_NAMES = [
  "space exclam quotedbl numbersign dollar percent ampersand quotesingle parenleft parenright asterisk plus comma hyphen period slash",
  "zero one two three four five six seven eight nine colon semicolon less equal greater question at",
  "A B C D E F G H I J K L M N O P Q R S T U V W X Y Z bracketleft backslash bracketright asciicircum underscore grave",
  "a b c d e f g h i j k l m n o p q r s t u v w x y z braceleft bar braceright asciitilde",
]
  .join(" ")
  .split(" ");

const LATIN1_NAMES = [
  "space exclamdown cent sterling currency yen brokenbar section dieresis copyright ordfeminine guillemotleft logicalnot hyphen registered macron",
  "degree plusminus twosuperior threesuperior acute mu paragraph periodcentered cedilla onesuperior ordmasculine guillemotright onequarter onehalf",
  "threequarters questiondown Agrave Aacute Acircumflex Atilde Adieresis Aring AE Ccedilla Egrave Eacute Ecircumflex Edieresis Igrave Iacute",
  "Icircumflex Idieresis Eth Ntilde Ograve Oacute Ocircumflex Otilde Odieresis multiply Oslash Ugrave Uacute Ucircumflex Udieresis Yacute Thorn",
  "germandbls agrave aacute acircumflex atilde adieresis aring ae ccedilla egrave eacute ecircumflex edieresis igrave iacute icircumflex idieresis",
  "eth ntilde ograve oacute ocircumflex otilde odieresis divide oslash ugrave uacute ucircumflex udieresis yacute thorn ydieresis",
]
  .join(" ")
  .split(" ");

const WINDOWS_NAMES = (
  "Euro,,quotesinglbase,florin,quotedblbase,ellipsis,dagger,daggerdbl,circumflex,perthousand,Scaron,guilsinglleft,OE,,Zcaron,,,quoteleft,quoteright," +
  "quotedblleft,quotedblright,bullet,endash,emdash,tilde,trademark,scaron,guilsinglright,oe,,zcaron,Ydieresis"
).split(",");

const EXTRA_GLYPHS: readonly (readonly [string, string])[] = [
  ["fi", "fi"],
  ["fl", "fl"],
  ["ff", "ff"],
  ["ffi", "ffi"],
  ["ffl", "ffl"],
  ["minus", "−"],
  ["fraction", "⁄"],
  ["dotlessi", "ı"],
  ["Lslash", "Ł"],
  ["lslash", "ł"],
  ["nbspace", " "],
  ["sfthyphen", "-"],
];

function buildGlyphs(): ReadonlyMap<string, string> {
  const glyphs = new Map<string, string>();
  const tables: readonly (readonly [readonly string[], number])[] = [
    [ASCII_NAMES, 0x20],
    [WINDOWS_NAMES, 0x80],
    [LATIN1_NAMES, 0xa0],
  ];
  for (const [names, first] of tables) {
    for (const [index, name] of names.entries()) {
      if (name.length > 0 && !glyphs.has(name)) {
        glyphs.set(name, latin1Char(first + index));
      }
    }
  }
  for (const [name, text] of EXTRA_GLYPHS) {
    glyphs.set(name, text);
  }
  return glyphs;
}

const GLYPHS = buildGlyphs();

function glyphText(name: string): string | undefined {
  const known = GLYPHS.get(name);
  if (known !== undefined) {
    return known;
  }
  const hex = name.match(/^uni([0-9A-Fa-f]{4})$/)?.[1] ?? name.match(/^u([0-9A-Fa-f]{4,6})$/)?.[1];
  const code = hex === undefined ? Number.NaN : Number.parseInt(hex, 16);
  const valid = code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff);
  return valid ? String.fromCodePoint(code) : undefined;
}

function baseTable(encoding: string | undefined): string[] {
  const table: string[] = [];
  for (let code = 0; code < 256; code++) {
    if (code < 32) {
      table.push("");
    } else {
      table.push(encoding === "MacRomanEncoding" && code >= 128 ? (MAC_ROMAN_HIGH[code - 128] ?? "") : latin1Char(code));
    }
  }
  return table;
}

function applyDifferences(doc: Doc, table: string[], differences: readonly PdfValue[]): void {
  let code = 0;
  for (const entry of differences) {
    const resolved = deref(doc, entry);
    if (typeof resolved === "number") {
      code = resolved;
    } else if (isName(resolved)) {
      if (code >= 0 && code < 256) {
        table[code] = glyphText(resolved.v) ?? "";
      }
      code++;
    }
  }
}

function simpleTable(doc: Doc, font: PdfDict): string[] {
  const encoding = deref(doc, font.get("Encoding"));
  const dict = dictOf(doc, encoding);
  const table = baseTable(dict === undefined ? nameOf(doc, encoding) : nameOf(doc, dict.get("BaseEncoding")));
  const differences = dict === undefined ? undefined : arrayOf(doc, dict.get("Differences"));
  if (differences !== undefined) {
    applyDifferences(doc, table, differences);
  }
  return table;
}

// --- ToUnicode -------------------------------------------------------------------------------------------------------------------------

interface CharMap {
  readonly space: { readonly length: number; readonly lo: number; readonly hi: number }[];
  readonly map: Map<number, string>;
}

function codeOf(bytes: Uint8Array): number {
  let code = 0;
  for (const byte of bytes) {
    code = code * 256 + byte;
  }
  return code;
}

function utf16Text(bytes: Uint8Array): string {
  if (bytes.length === 1) {
    return String.fromCharCode(bytes[0] ?? 0);
  }
  let text = "";
  for (let i = 0; i + 1 < bytes.length; i += 2) {
    text += String.fromCharCode((bytes[i] ?? 0) * 256 + (bytes[i + 1] ?? 0));
  }
  return text;
}

/** The text a range maps `step` codes past its start to: the target with its last UTF-16 unit advanced. */
function advanced(text: string, step: number): string {
  return step === 0 || text.length === 0 ? text : text.slice(0, -1) + String.fromCharCode(text.charCodeAt(text.length - 1) + step);
}

function addChar(cmap: CharMap, from: Uint8Array, to: Uint8Array): void {
  if (cmap.map.size < CMAP_ENTRIES_MAX) {
    cmap.map.set(codeOf(from), utf16Text(to));
  }
}

function addSpace(cmap: CharMap, lo: Uint8Array, hi: Uint8Array): void {
  cmap.space.push({ length: lo.length, lo: codeOf(lo), hi: codeOf(hi) });
}

function addRange(cmap: CharMap, loBytes: Uint8Array, hiBytes: Uint8Array, target: PdfValue | undefined): void {
  const lo = codeOf(loBytes);
  const hi = Math.min(codeOf(hiBytes), lo + CMAP_ENTRIES_MAX);
  const list = isArray(target) ? target.v : undefined;
  const base = strBytes(target);
  for (let code = lo; code <= hi && cmap.map.size < CMAP_ENTRIES_MAX; code++) {
    const item = list === undefined ? base : strBytes(list[code - lo]);
    if (item !== undefined) {
      const text = utf16Text(item);
      cmap.map.set(code, list === undefined ? advanced(text, code - lo) : text);
    }
  }
}

type CharMapEntry = (cmap: CharMap, first: Uint8Array, second: Uint8Array, third: PdfValue | undefined) => void;

const CMAP_MODES: ReadonlyMap<string, string> = new Map([
  ["beginbfchar", "char"],
  ["beginbfrange", "range"],
  ["begincodespacerange", "space"],
]);

const CMAP_ENTRIES: ReadonlyMap<string, { readonly operands: number; readonly add: CharMapEntry }> = new Map([
  ["char", { operands: 2, add: addChar }],
  ["space", { operands: 2, add: addSpace }],
  ["range", { operands: 3, add: addRange }],
]);

/** Adds an entry once its operands are all in; true means the operands were used up. */
function applyEntry(cmap: CharMap, mode: string, pending: readonly PdfValue[]): boolean {
  const entry = CMAP_ENTRIES.get(mode);
  if (entry === undefined || pending.length < entry.operands) {
    return false;
  }
  const first = strBytes(pending[0]);
  const second = strBytes(pending[1]);
  if (first !== undefined && second !== undefined) {
    entry.add(cmap, first, second, pending[2]);
  }
  return true;
}

function parseCharMap(data: Uint8Array, work: Work): CharMap {
  const cmap: CharMap = { space: [], map: new Map() };
  const lx = newLexer(data, 0, data.length, work);
  let mode = "";
  let pending: PdfValue[] = [];
  for (let value = readValue(lx, 0, false); value !== undefined; value = readValue(lx, 0, false)) {
    if (isOp(value)) {
      mode = CMAP_MODES.get(value.v) ?? (value.v.startsWith("end") ? "" : mode);
      pending = [];
    } else if (mode !== "") {
      pending.push(value);
      pending = applyEntry(cmap, mode, pending) ? [] : pending;
    }
  }
  return cmap;
}

async function toUnicode(doc: Doc, font: PdfDict): Promise<CharMap | undefined> {
  const reference = font.get("ToUnicode");
  if (!isRef(reference)) {
    return undefined;
  }
  const data = await decodeStream(doc, objectAt(doc, reference.n));
  return data === undefined ? undefined : parseCharMap(data, doc.work);
}

/** How many bytes the code at `at` takes: the length of the codespace range it falls in, else the shortest one (two without any). */
function codeLength(cmap: CharMap, bytes: Uint8Array, at: number): number {
  for (const range of cmap.space) {
    const code = at + range.length <= bytes.length ? codeOf(bytes.subarray(at, at + range.length)) : -1;
    if (code >= range.lo && code <= range.hi) {
      return range.length;
    }
  }
  return cmap.space.length === 0 ? 2 : Math.min(...cmap.space.map((range) => range.length));
}

// --- widths ----------------------------------------------------------------------------------------------------------------------------

interface WidthTable {
  readonly single: Map<number, number>;
  readonly spans: { readonly lo: number; readonly hi: number; readonly width: number }[];
  readonly fallback: number;
}

/** One entry of a /W array (`c [w ...]` or `first last w`); returns how many items it used. */
function widthEntry(doc: Doc, list: readonly PdfValue[], at: number, table: WidthTable): number {
  const start = numberOf(doc, list[at]);
  const next = deref(doc, list[at + 1]);
  if (start !== undefined && isArray(next)) {
    for (const [offset, width] of next.v.entries()) {
      table.single.set(start + offset, numberOf(doc, width) ?? table.fallback);
    }
    return 2;
  }
  if (start !== undefined && typeof next === "number") {
    table.spans.push({ lo: start, hi: next, width: numberOf(doc, list[at + 2]) ?? table.fallback });
    return 3;
  }
  return 1;
}

function cidWidths(doc: Doc, descendant: PdfDict | undefined): (code: number) => number {
  const table: WidthTable = { single: new Map(), spans: [], fallback: numberOf(doc, descendant?.get("DW")) ?? 1000 };
  const list = arrayOf(doc, descendant?.get("W")) ?? [];
  for (let at = 0; at < list.length && table.single.size < CMAP_ENTRIES_MAX; ) {
    at += widthEntry(doc, list, at, table);
  }
  return (code) => table.single.get(code) ?? table.spans.find((span) => code >= span.lo && code <= span.hi)?.width ?? table.fallback;
}

function simpleWidths(doc: Doc, font: PdfDict): (code: number) => number {
  const first = numberOf(doc, font.get("FirstChar")) ?? 0;
  const widths = arrayOf(doc, font.get("Widths")) ?? [];
  return (code) => numberOf(doc, widths[code - first]) ?? 500;
}

// --- fonts -----------------------------------------------------------------------------------------------------------------------------

const NOTHING: Shown = { text: "", width: 0, glyphs: 0, spaces: 0, exact: false };

function compositeFont(cmap: CharMap | undefined, width: (code: number) => number, exact: boolean): PdfFont {
  return {
    show(codes) {
      if (cmap === undefined) {
        return NOTHING;
      }
      let text = "";
      let total = 0;
      let glyphs = 0;
      for (let at = 0; at < codes.length; glyphs++) {
        const length = Math.max(1, Math.min(codeLength(cmap, codes, at), codes.length - at));
        const code = codeOf(codes.subarray(at, at + length));
        text += cmap.map.get(code) ?? "";
        total += width(code);
        at += length;
      }
      return { text: expandLigatures(text), width: total, glyphs, spaces: 0, exact };
    },
  };
}

function simpleFont(cmap: CharMap | undefined, table: readonly string[], width: (code: number) => number, exact: boolean): PdfFont {
  return {
    show(codes) {
      let text = "";
      let total = 0;
      let spaces = 0;
      for (const code of codes) {
        text += cmap?.map.get(code) ?? table[code] ?? "";
        total += width(code);
        spaces += code === 32 ? 1 : 0;
      }
      return { text: expandLigatures(text), width: total, glyphs: codes.length, spaces, exact };
    },
  };
}

export async function buildFont(doc: Doc, font: PdfDict): Promise<PdfFont> {
  const cmap = await toUnicode(doc, font);
  if (nameOf(doc, font.get("Subtype")) === "Type0") {
    const descendant = dictOf(doc, arrayOf(doc, font.get("DescendantFonts"))?.[0]);
    const exact = descendant?.has("W") === true || descendant?.has("DW") === true;
    return compositeFont(cmap, cidWidths(doc, descendant), exact);
  }
  return simpleFont(cmap, simpleTable(doc, font), simpleWidths(doc, font), arrayOf(doc, font.get("Widths")) !== undefined);
}

/** Used when a content stream names a font its resources do not have: Latin-1 bytes, half an em each. */
export const FALLBACK_FONT: PdfFont = {
  show(codes) {
    let text = "";
    for (const code of codes) {
      text += code >= 32 ? latin1Char(code) : "";
    }
    return { text, width: codes.length * 500, glyphs: codes.length, spaces: 0, exact: false };
  },
};
