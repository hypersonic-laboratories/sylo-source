// A PDF as a bag of objects found by scanning for `N G obj`, never by trusting the cross-reference table. Objects are read lazily and
// remembered; object streams are opened up front so the objects packed inside them can be found too.

import { type Budget, Bytes, charge, ENTRY_INFLATED_MAX, inflate } from "./attachment-extract-core.ts";
import {
  byteAt,
  hexBytes,
  indexOfAscii,
  isArray,
  isDict,
  isDigitCode,
  isName,
  isRef,
  isRegular,
  isSpace,
  type Lexer,
  newLexer,
  type PdfDict,
  type PdfValue,
  readValue,
  skipSpace,
  type Work,
} from "./attachment-extract-pdf-lex.ts";

export const OBJECTS_MAX = 4_000;
const EMBEDDED_MAX = 16_000;
const REFERENCE_HOPS = 16;

export interface PdfObject {
  readonly value: PdfValue;
  readonly stream?: Uint8Array;
}

interface Embedded {
  readonly data: Uint8Array;
  readonly start: number;
  readonly end: number;
}

export interface Doc {
  readonly bytes: Uint8Array;
  readonly work: Work;
  readonly budget: Budget;
  readonly starts: Map<number, { readonly start: number; readonly end: number }>;
  readonly embedded: Map<number, Embedded>;
  readonly cache: Map<number, PdfObject | null>;
  /** True when the file had more objects than are scanned. */
  scanCut: boolean;
}

export function newDoc(bytes: Uint8Array, budget: Budget): Doc {
  return { bytes, work: { tokens: 0 }, budget, starts: new Map(), embedded: new Map(), cache: new Map(), scanCut: false };
}

// --- scanning --------------------------------------------------------------------------------------------------------------------------

function backWhile(bytes: Uint8Array, from: number, max: number, test: (c: number) => boolean): number {
  let i = from;
  while (i >= 0 && from - i < max && test(bytes[i] ?? -1)) {
    i--;
  }
  return i;
}

/** The object number when the `obj` keyword at this offset ends an `N G obj` header; each run is short, so the look-back is bounded. */
function objectNumberBefore(bytes: Uint8Array, at: number): number | undefined {
  const genEnd = backWhile(bytes, at - 1, 8, isSpace);
  const genStart = backWhile(bytes, genEnd, 5, isDigitCode);
  const numEnd = backWhile(bytes, genStart, 8, isSpace);
  const numStart = backWhile(bytes, numEnd, 10, isDigitCode);
  const shaped = genEnd < at - 1 && genStart < genEnd && numEnd < genStart && numStart < numEnd;
  if (!shaped || (numStart >= 0 && isRegular(bytes[numStart] ?? -1))) {
    return undefined;
  }
  return Number(String.fromCharCode(...bytes.subarray(numStart + 1, numEnd + 1)));
}

function isObjectKeyword(bytes: Uint8Array, at: number): boolean {
  return bytes[at + 1] === 98 && bytes[at + 2] === 106 && !isRegular(bytes[at + 3] ?? -1);
}

/** Records where each `N G obj` body starts and where the next object begins; the last definition of a number wins. */
export function scanObjects(doc: Doc): void {
  const found: { num: number; at: number }[] = [];
  for (let at = doc.bytes.indexOf(111); at >= 0; at = doc.bytes.indexOf(111, at + 1)) {
    const num = isObjectKeyword(doc.bytes, at) ? objectNumberBefore(doc.bytes, at) : undefined;
    if (num === undefined) {
      continue;
    }
    if (found.length >= OBJECTS_MAX) {
      doc.scanCut = true;
      break;
    }
    found.push({ num, at: at + 3 });
  }
  for (const [index, entry] of found.entries()) {
    doc.starts.set(entry.num, { start: entry.at, end: found[index + 1]?.at ?? doc.bytes.length });
  }
}

// --- reading objects -------------------------------------------------------------------------------------------------------------------

function streamOffset(lx: Lexer): number | undefined {
  skipSpace(lx);
  if (indexOfAscii(lx.b, "stream", lx.pos, lx.pos + 6) !== lx.pos) {
    return undefined;
  }
  lx.pos += 6;
  lx.pos += byteAt(lx, lx.pos) === 13 ? 1 : 0;
  lx.pos += byteAt(lx, lx.pos) === 10 ? 1 : 0;
  return lx.pos;
}

/** The declared length if `endstream` follows right after it, else the data up to the next `endstream` without its line ending. */
function streamData(doc: Doc, lx: Lexer, dict: PdfDict): Uint8Array | undefined {
  const from = streamOffset(lx);
  if (from === undefined) {
    return undefined;
  }
  const length = numberOf(doc, dict.get("Length"));
  if (length !== undefined && Number.isInteger(length) && length >= 0 && from + length <= lx.end) {
    const probe = newLexer(lx.b, from + length, lx.end, lx.work);
    skipSpace(probe);
    if (indexOfAscii(lx.b, "endstream", probe.pos, probe.pos + 9) === probe.pos) {
      return lx.b.subarray(from, from + length);
    }
  }
  const stop = indexOfAscii(lx.b, "endstream", from, lx.end);
  let to = stop < 0 ? lx.end : stop;
  to -= to > from && lx.b[to - 1] === 10 ? 1 : 0;
  to -= to > from && lx.b[to - 1] === 13 ? 1 : 0;
  return lx.b.subarray(from, to);
}

function lexerFor(doc: Doc, num: number): Lexer | undefined {
  const place = doc.starts.get(num);
  if (place !== undefined) {
    return newLexer(doc.bytes, place.start, place.end, doc.work);
  }
  const inside = doc.embedded.get(num);
  return inside === undefined ? undefined : newLexer(inside.data, inside.start, inside.end, doc.work);
}

export function objectAt(doc: Doc, num: number): PdfObject | undefined {
  const cached = doc.cache.get(num);
  if (cached !== undefined) {
    return cached ?? undefined;
  }
  // Marks the object as being read, so a Length that points back at it ends instead of recursing.
  doc.cache.set(num, null);
  const lx = lexerFor(doc, num);
  const value = lx === undefined ? undefined : readValue(lx, 0, true);
  if (lx === undefined || value === undefined) {
    return undefined;
  }
  const stream = isDict(value) && doc.starts.has(num) ? streamData(doc, lx, value.v) : undefined;
  const object: PdfObject = stream === undefined ? { value } : { value, stream };
  doc.cache.set(num, object);
  return object;
}

export function deref(doc: Doc, value: PdfValue | undefined): PdfValue | undefined {
  let current = value;
  for (let hops = 0; hops < REFERENCE_HOPS && isRef(current); hops++) {
    current = objectAt(doc, current.n)?.value;
  }
  return isRef(current) ? undefined : current;
}

export function dictOf(doc: Doc, value: PdfValue | undefined): PdfDict | undefined {
  const resolved = deref(doc, value);
  return isDict(resolved) ? resolved.v : undefined;
}

export function numberOf(doc: Doc, value: PdfValue | undefined): number | undefined {
  const resolved = deref(doc, value);
  return typeof resolved === "number" ? resolved : undefined;
}

export function nameOf(doc: Doc, value: PdfValue | undefined): string | undefined {
  const resolved = deref(doc, value);
  return isName(resolved) ? resolved.v : undefined;
}

export function arrayOf(doc: Doc, value: PdfValue | undefined): readonly PdfValue[] | undefined {
  const resolved = deref(doc, value);
  return isArray(resolved) ? resolved.v : undefined;
}

/** A value that may be a single item or an array of them, as a list. */
function listOf(doc: Doc, value: PdfValue | undefined): readonly PdfValue[] {
  const resolved = deref(doc, value);
  if (resolved === undefined) {
    return [];
  }
  return isArray(resolved) ? resolved.v : [resolved];
}

/** The objects in file order: those scanned, then those found inside object streams. */
export function objectNumbers(doc: Doc): readonly number[] {
  return [...doc.starts.keys(), ...doc.embedded.keys()];
}

// --- stream filters --------------------------------------------------------------------------------------------------------------------

function ascii85Group(group: readonly number[], keep: number, out: Bytes): void {
  let value = 0;
  for (let i = 0; i < 5; i++) {
    value = value * 85 + (group[i] ?? 84);
  }
  for (const byte of [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].slice(0, keep)) {
    out.push(byte);
  }
}

function ascii85(data: Uint8Array): Uint8Array {
  const out = new Bytes();
  const group: number[] = [];
  for (const c of data) {
    if (c === 126) {
      break;
    }
    if (c === 122 && group.length === 0) {
      for (let zero = 0; zero < 4; zero++) {
        out.push(0);
      }
    } else if (c >= 33 && c <= 117) {
      group.push(c - 33);
    }
    if (group.length === 5) {
      ascii85Group(group, 4, out);
      group.length = 0;
    }
  }
  if (group.length > 1) {
    ascii85Group(group, group.length - 1, out);
  }
  return out.done();
}

async function applyFilter(doc: Doc, data: Uint8Array, name: string | undefined): Promise<Uint8Array | undefined> {
  switch (name) {
    case "FlateDecode":
    case "Fl":
      return inflate(data, "deflate", ENTRY_INFLATED_MAX, doc.budget, true);
    case "ASCIIHexDecode":
    case "AHx":
      charge(doc.budget, data.length);
      return hexBytes(data);
    case "ASCII85Decode":
    case "A85":
      charge(doc.budget, data.length);
      return ascii85(data);
    default:
      return undefined;
  }
}

/** The decoded bytes of a stream object, or undefined when a filter is not supported (LZW, images, predictors). */
export async function decodeStream(doc: Doc, object: PdfObject | undefined): Promise<Uint8Array | undefined> {
  const dict = object === undefined ? undefined : dictOf(doc, object.value);
  if (object?.stream === undefined || dict === undefined) {
    return undefined;
  }
  const parms = listOf(doc, dict.get("DecodeParms"));
  let data: Uint8Array | undefined = object.stream;
  for (const [index, filter] of listOf(doc, dict.get("Filter")).entries()) {
    const predictor = numberOf(doc, dictOf(doc, parms[index])?.get("Predictor")) ?? 1;
    data = predictor > 1 || data === undefined ? undefined : await applyFilter(doc, data, nameOf(doc, filter));
    if (data === undefined) {
      return undefined;
    }
  }
  return data;
}

// --- object streams --------------------------------------------------------------------------------------------------------------------

function memberOffsets(doc: Doc, data: Uint8Array, count: number, first: number): readonly { readonly num: number; readonly offset: number }[] {
  const header = newLexer(data, 0, first, doc.work);
  const members: { num: number; offset: number }[] = [];
  for (let i = 0; i < Math.min(count, OBJECTS_MAX); i++) {
    const num = readValue(header, 0, false);
    const offset = readValue(header, 0, false);
    if (typeof num !== "number" || typeof offset !== "number") {
      break;
    }
    members.push({ num, offset: first + offset });
  }
  return members;
}

async function registerObjectStream(doc: Doc, num: number): Promise<void> {
  const object = objectAt(doc, num);
  const dict = dictOf(doc, object?.value);
  if (dict === undefined || nameOf(doc, dict.get("Type")) !== "ObjStm") {
    return;
  }
  const count = numberOf(doc, dict.get("N")) ?? 0;
  const first = numberOf(doc, dict.get("First")) ?? 0;
  const data = await decodeStream(doc, object);
  if (data === undefined || count <= 0 || first <= 0 || first > data.length) {
    return;
  }
  const members = memberOffsets(doc, data, count, first);
  for (const [index, member] of members.entries()) {
    if (!doc.starts.has(member.num) && doc.embedded.size < EMBEDDED_MAX) {
      doc.embedded.set(member.num, { data, start: member.offset, end: members[index + 1]?.offset ?? data.length });
    }
  }
}

export async function expandObjectStreams(doc: Doc): Promise<void> {
  for (const num of [...doc.starts.keys()]) {
    await registerObjectStream(doc, num);
  }
}

// --- classification --------------------------------------------------------------------------------------------------------------------

/** The dictionaries of every object whose /Type is `type`, in file order. */
export function objectsOfType(doc: Doc, type: string): readonly PdfDict[] {
  const out: PdfDict[] = [];
  for (const num of objectNumbers(doc)) {
    const dict = dictOf(doc, objectAt(doc, num)?.value);
    if (dict !== undefined && nameOf(doc, dict.get("Type")) === type) {
      out.push(dict);
    }
  }
  return out;
}
