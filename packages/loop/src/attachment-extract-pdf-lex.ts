// The PDF lexer: values (names, numbers, strings, arrays, dictionaries, references) and bare keywords, read from a byte range that is never
// exceeded. Every token counts against a shared work budget, so hostile input ends in a bound rather than in a long loop.

import { Bytes, ExtractFail } from "./attachment-extract-core.ts";

const TOKENS_MAX = 3_000_000;
const NESTING_MAX = 32;
const WORD_MAX = 256;

export type PdfName = { readonly t: "name"; readonly v: string };
export type PdfStr = { readonly t: "str"; readonly v: Uint8Array };
export type PdfRef = { readonly t: "ref"; readonly n: number };
export type PdfOp = { readonly t: "op"; readonly v: string };
export type PdfArray = { readonly t: "array"; readonly v: readonly PdfValue[] };
export type PdfDictValue = { readonly t: "dict"; readonly v: ReadonlyMap<string, PdfValue> };
export type PdfValue = null | boolean | number | PdfName | PdfStr | PdfRef | PdfOp | PdfArray | PdfDictValue;
export type PdfDict = ReadonlyMap<string, PdfValue>;

export interface Work {
  tokens: number;
}

export interface Lexer {
  readonly b: Uint8Array;
  pos: number;
  readonly end: number;
  readonly work: Work;
}

export function newLexer(b: Uint8Array, pos: number, end: number, work: Work): Lexer {
  return { b, pos, end, work };
}

export const isName = (v: PdfValue | undefined): v is PdfName => typeof v === "object" && v !== null && v.t === "name";
export const isRef = (v: PdfValue | undefined): v is PdfRef => typeof v === "object" && v !== null && v.t === "ref";
export const isArray = (v: PdfValue | undefined): v is PdfArray => typeof v === "object" && v !== null && v.t === "array";
export const isDict = (v: PdfValue | undefined): v is PdfDictValue => typeof v === "object" && v !== null && v.t === "dict";
export const isOp = (v: PdfValue | undefined): v is PdfOp => typeof v === "object" && v !== null && v.t === "op";
export const strBytes = (v: PdfValue | undefined): Uint8Array | undefined => (typeof v === "object" && v !== null && v.t === "str" ? v.v : undefined);

export function isSpace(c: number): boolean {
  return c === 32 || c === 10 || c === 13 || c === 9 || c === 12 || c === 0;
}

function isDelimiter(c: number): boolean {
  return c === 40 || c === 41 || c === 60 || c === 62 || c === 91 || c === 93 || c === 123 || c === 125 || c === 47 || c === 37;
}

export function isRegular(c: number): boolean {
  return c >= 0 && !isSpace(c) && !isDelimiter(c);
}

export function isDigitCode(c: number): boolean {
  return c >= 48 && c <= 57;
}

export function byteAt(lx: Lexer, at: number): number {
  return at < lx.end ? (lx.b[at] ?? -1) : -1;
}

export function skipSpace(lx: Lexer): void {
  while (lx.pos < lx.end) {
    const c = lx.b[lx.pos] ?? 0;
    if (c === 37) {
      while (lx.pos < lx.end && lx.b[lx.pos] !== 10 && lx.b[lx.pos] !== 13) {
        lx.pos++;
      }
    } else if (isSpace(c)) {
      lx.pos++;
    } else {
      return;
    }
  }
}

function readWord(lx: Lexer): string {
  const from = lx.pos;
  while (lx.pos < lx.end && lx.pos - from < WORD_MAX && isRegular(lx.b[lx.pos] ?? -1)) {
    lx.pos++;
  }
  return String.fromCharCode(...lx.b.subarray(from, lx.pos));
}

export function hexValue(c: number): number {
  if (isDigitCode(c)) {
    return c - 48;
  }
  const lower = c | 0x20;
  return lower >= 97 && lower <= 102 ? lower - 87 : -1;
}

function readName(lx: Lexer): string {
  lx.pos++;
  let name = "";
  while (lx.pos < lx.end && name.length < WORD_MAX && isRegular(lx.b[lx.pos] ?? -1)) {
    const high = hexValue(byteAt(lx, lx.pos + 1));
    const low = hexValue(byteAt(lx, lx.pos + 2));
    const escaped = lx.b[lx.pos] === 35 && high >= 0 && low >= 0;
    name += String.fromCharCode(escaped ? high * 16 + low : (lx.b[lx.pos] ?? 0));
    lx.pos += escaped ? 3 : 1;
  }
  return name;
}

const ESCAPES: ReadonlyMap<number, number> = new Map([
  [110, 10],
  [114, 13],
  [116, 9],
  [98, 8],
  [102, 12],
]);

function readOctal(lx: Lexer): number {
  let value = 0;
  for (let digits = 0; digits < 3 && byteAt(lx, lx.pos) >= 48 && byteAt(lx, lx.pos) <= 55; digits++) {
    value = value * 8 + (lx.b[lx.pos++] ?? 48) - 48;
  }
  return value & 0xff;
}

function readEscape(lx: Lexer, out: Bytes): void {
  const c = byteAt(lx, lx.pos);
  if (c >= 48 && c <= 55) {
    out.push(readOctal(lx));
  } else if (c === 13 || c === 10) {
    lx.pos += c === 13 && byteAt(lx, lx.pos + 1) === 10 ? 2 : 1;
  } else if (c >= 0) {
    lx.pos++;
    out.push(ESCAPES.get(c) ?? c);
  }
}

function readLiteralString(lx: Lexer): Uint8Array {
  lx.pos++;
  const out = new Bytes();
  let depth = 1;
  while (lx.pos < lx.end) {
    const c = lx.b[lx.pos++] ?? 0;
    if (c === 92) {
      readEscape(lx, out);
    } else if (c === 41 && --depth === 0) {
      break;
    } else {
      out.push(c);
      depth += c === 40 ? 1 : 0;
    }
  }
  return out.done();
}

/** Pairs of hex digits to bytes, ignoring anything else; an odd last digit is the high nibble of a final byte. */
export function hexBytes(source: Iterable<number>): Uint8Array {
  const out = new Bytes();
  let high = -1;
  for (const c of source) {
    const digit = hexValue(c);
    if (c === 62) {
      break;
    }
    if (digit >= 0 && high < 0) {
      high = digit;
    } else if (digit >= 0) {
      out.push(high * 16 + digit);
      high = -1;
    }
  }
  if (high >= 0) {
    out.push(high * 16);
  }
  return out.done();
}

function readHexString(lx: Lexer): Uint8Array {
  lx.pos++;
  const from = lx.pos;
  while (lx.pos < lx.end && lx.b[lx.pos] !== 62) {
    lx.pos++;
  }
  const body = lx.b.subarray(from, lx.pos);
  lx.pos++;
  return hexBytes(body);
}

/** After an integer: does ` G R` follow? Moves past it if so. */
function skipReference(lx: Lexer): boolean {
  const saved = lx.pos;
  skipSpace(lx);
  const from = lx.pos;
  while (lx.pos - from < 6 && isDigitCode(byteAt(lx, lx.pos))) {
    lx.pos++;
  }
  const spaced = lx.pos > from && isSpace(byteAt(lx, lx.pos));
  skipSpace(lx);
  if (spaced && byteAt(lx, lx.pos) === 82 && !isRegular(byteAt(lx, lx.pos + 1))) {
    lx.pos++;
    return true;
  }
  lx.pos = saved;
  return false;
}

function stopsList(value: PdfValue | undefined): boolean {
  return value === undefined || isOp(value);
}

function readDict(lx: Lexer, depth: number, refs: boolean): PdfValue {
  lx.pos += 2;
  const map = new Map<string, PdfValue>();
  for (;;) {
    const key = readValue(lx, depth + 1, refs);
    if (stopsList(key)) {
      break;
    }
    if (isName(key)) {
      const val = readValue(lx, depth + 1, refs);
      if (stopsList(val) || val === undefined) {
        break;
      }
      map.set(key.v, val);
    }
  }
  return { t: "dict", v: map };
}

function readArray(lx: Lexer, depth: number, refs: boolean): PdfValue {
  lx.pos++;
  const items: PdfValue[] = [];
  for (let item = readValue(lx, depth + 1, refs); !stopsList(item) && item !== undefined; item = readValue(lx, depth + 1, refs)) {
    items.push(item);
  }
  return { t: "array", v: items };
}

function readOperator(lx: Lexer, text: string): PdfValue {
  lx.pos += text.length;
  return { t: "op", v: text };
}

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)$/;
const KEYWORDS: ReadonlyMap<string, PdfValue> = new Map([
  ["true", true],
  ["false", false],
  ["null", null],
]);

function readKeyword(lx: Lexer, refs: boolean): PdfValue {
  const word = readWord(lx);
  if (word.length === 0) {
    lx.pos++;
    return { t: "op", v: "" };
  }
  if (NUMBER.test(word)) {
    const n = Number(word);
    return refs && /^\d+$/.test(word) && skipReference(lx) ? { t: "ref", n } : n;
  }
  return KEYWORDS.has(word) ? (KEYWORDS.get(word) ?? null) : { t: "op", v: word };
}

function readDelimited(lx: Lexer, c: number, depth: number, refs: boolean): PdfValue | undefined {
  switch (c) {
    case 47:
      return { t: "name", v: readName(lx) };
    case 40:
      return { t: "str", v: readLiteralString(lx) };
    case 60:
      return byteAt(lx, lx.pos + 1) === 60 ? readDict(lx, depth, refs) : { t: "str", v: readHexString(lx) };
    case 91:
      return readArray(lx, depth, refs);
    case 62:
      return readOperator(lx, byteAt(lx, lx.pos + 1) === 62 ? ">>" : ">");
    case 93:
    case 41:
    case 123:
    case 125:
      return readOperator(lx, String.fromCharCode(c));
    default:
      return undefined;
  }
}

/** The next value, or undefined at the end. A stray closing delimiter or a keyword comes back as an `op`. */
export function readValue(lx: Lexer, depth: number, refs: boolean): PdfValue | undefined {
  if (depth > NESTING_MAX || ++lx.work.tokens > TOKENS_MAX) {
    throw new ExtractFail("too_complex");
  }
  skipSpace(lx);
  if (lx.pos >= lx.end) {
    return undefined;
  }
  return readDelimited(lx, lx.b[lx.pos] ?? 0, depth, refs) ?? readKeyword(lx, refs);
}

/** Where `text` first occurs in `bytes[from, to)`, or -1; linear in the range. */
export function indexOfAscii(bytes: Uint8Array, text: string, from: number, to: number): number {
  const first = text.charCodeAt(0);
  for (let at = bytes.indexOf(first, from); at >= 0 && at + text.length <= to; at = bytes.indexOf(first, at + 1)) {
    let matched = true;
    for (let i = 1; i < text.length && matched; i++) {
      matched = bytes[at + i] === text.charCodeAt(i);
    }
    if (matched) {
      return at;
    }
  }
  return -1;
}
