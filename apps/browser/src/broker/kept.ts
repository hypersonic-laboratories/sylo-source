// Keys kept in the box (the browser-box spec, rules 191 to 193): a value a page showed, written by the broker from the page's element into a file
// of the box's user, never sent on to your Sylo. Code in the box reads one by its name (`sylo-secret`), and every run's output is cleaned of the
// values kept, so a key printed by mistake never reaches the model. This is no wall against code written to get one out (rule 161's
// rule on tokens says the same): the box's user can read the folder, as it reads the coding programs' sign-ins.

import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import { chmod, mkdir, open, readdir, readFile, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import { HIDDEN_KEPT_KEY, KEPT_NAME, MAX_KEPT_CHARACTERS } from "@sylo/protocol/box/ops";

/** The shortest value kept (a shorter one is a code or a word, not a key) and the longest. */
export const MIN_KEPT_CHARACTERS = 8;
/** The most bytes a kept value takes in any form `hideKept` knows (a percent-encoded character outside the BMP takes twelve characters, and a UTF-16 character two bytes): the room a cut keeps past its end so a value across it is hidden whole. */
export const KEPT_FORM_BYTES = MAX_KEPT_CHARACTERS * 24;
/** How many keys the folder holds; a new name past it is refused. */
export const MAX_KEPT_NAMES = 32;
/** What a kept value is shown as in a run's output. */
export const HIDDEN_KEY = HIDDEN_KEPT_KEY;

/** A kept key as the folder lists it: everything but its value. */
export interface KeptListing {
  readonly name: string;
  /** The page's origin (`https://host`) the value was kept from. */
  readonly origin: string;
  readonly length: number;
  readonly at: number;
}

/** Why a value was not kept. */
export type KeptRefusal = "bad_name" | "too_short" | "too_long" | "full" | "other_site";

/** The box's refusal for each: a name that is no name, a text no key (too short), one too long, or a folder that holds all it may. */
export const KEPT_REFUSAL: Readonly<Record<KeptRefusal, "invalid_args" | "wrong_kind" | "too_large" | "exists">> = Object.freeze({
  bad_name: "invalid_args",
  too_short: "wrong_kind",
  too_long: "too_large",
  full: "too_large",
  other_site: "exists",
});

export class Kept extends Error {
  readonly why: KeptRefusal;

  constructor(why: KeptRefusal) {
    super(`not kept: ${why}`);
    this.name = "Kept";
    this.why = why;
  }
}

interface StoredKey {
  readonly v: 1;
  readonly origin: string;
  readonly at: number;
  readonly value: string;
}

export class KeptStore {
  readonly #folder: string;
  readonly #now: () => number;

  /** `folder` is `~/.config/sylo/secrets`: made with the mode 0700 at the first key. */
  constructor(folder: string, now: () => number = Date.now) {
    this.#folder = folder;
    this.#now = now;
  }

  /** Writes `value` as `name`, replacing a key of that name; the file is made with the mode 0600 and moved over the name, so a reader sees all or none. */
  async keep(name: string, value: string, origin: string): Promise<{ readonly replaced: boolean }> {
    if (!KEPT_NAME.test(name)) {
      throw new Kept("bad_name");
    }
    const characters = [...value].length;
    if (characters < MIN_KEPT_CHARACTERS) {
      throw new Kept("too_short");
    }
    if (characters > MAX_KEPT_CHARACTERS) {
      throw new Kept("too_long");
    }
    await mkdir(this.#folder, { recursive: true, mode: 0o700 });
    await chmod(this.#folder, 0o700).catch(() => undefined);
    const names = await this.#names();
    const replaced = names.includes(name);
    if (!replaced && names.length >= MAX_KEPT_NAMES) {
      throw new Kept("full");
    }
    // A name holds the keys of one site: a page cannot take over the name of another site's key (rule 191).
    if (replaced && (await this.#read(name))?.origin !== origin) {
      throw new Kept("other_site");
    }
    const file: StoredKey = { v: 1, origin, at: this.#now(), value };
    const temporary = join(this.#folder, `.${name}.${process.pid}.${randomBytes(6).toString("hex")}.tmp`);
    const handle = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC | constants.O_NOFOLLOW, 0o600);
    try {
      await handle.writeFile(JSON.stringify(file), "utf8");
    } finally {
      await handle.close();
    }
    await rename(temporary, join(this.#folder, name));
    return { replaced };
  }

  /** The keys kept, by name, without their values. */
  async list(): Promise<readonly KeptListing[]> {
    const listed: KeptListing[] = [];
    for (const name of await this.#names()) {
      const file = await this.#read(name);
      if (file !== undefined) {
        listed.push({ name, origin: file.origin, length: [...file.value].length, at: file.at });
      }
    }
    return listed;
  }

  /** Every value kept, for cleaning output; none when the folder is missing. */
  async values(): Promise<readonly string[]> {
    const values: string[] = [];
    for (const name of await this.#names()) {
      const file = await this.#read(name);
      if (file !== undefined) {
        values.push(file.value);
      }
    }
    return values;
  }

  async forget(name: string): Promise<boolean> {
    if (!KEPT_NAME.test(name) || !(await this.#names()).includes(name)) {
      return false;
    }
    await rm(join(this.#folder, name), { force: true });
    return true;
  }

  async #names(): Promise<string[]> {
    const entries = await readdir(this.#folder).catch(() => [] as string[]);
    return entries.filter((entry) => KEPT_NAME.test(entry)).sort();
  }

  async #read(name: string): Promise<StoredKey | undefined> {
    try {
      const parsed: unknown = JSON.parse(await readFile(join(this.#folder, name), "utf8"));
      const file = parsed as Partial<StoredKey> | null;
      return file !== null &&
        typeof file === "object" &&
        file.v === 1 &&
        typeof file.value === "string" &&
        typeof file.origin === "string" &&
        typeof file.at === "number"
        ? (file as StoredKey)
        : undefined;
    } catch {
      return undefined;
    }
  }
}

/**
 * The text of `value` inside a base64 string that holds it after 0, 1 or 2 other bytes, such as `user:` before a key in a Basic header: the
 * characters that hold only value bytes, without the one at either end that a neighbour's bits share. The one left out at the end holds two or
 * four bits of the value's last byte, which a whole match so says nothing of.
 */
function shifted(bytes: Buffer, encoding: "base64" | "base64url"): string[] {
  return [0, 1, 2].map((pad) =>
    Buffer.concat([Buffer.alloc(pad), bytes])
      .toString(encoding)
      .slice(Math.ceil((pad * 8) / 6), Math.floor(((pad + bytes.length) * 8) / 6)),
  );
}

/** How a form is written, and so how the mark that hides it is: ASCII for UTF-8 and Latin-1, and the same mark as UTF-16 code units in either byte order. */
export type KeptCharset = "utf8" | "utf16le" | "utf16be";

/** A form of a kept value as the bytes a program writes, and the charset they are written in. */
export interface KeptForm {
  readonly bytes: Buffer;
  readonly charset: KeptCharset;
  /**
   * How many of the bytes write the value's first eight characters, its first sixteen and so on (`beginnings`), in rising order: the lengths an open end is
   * set against, and no other, so that what is hidden at an end tells of eight characters at once and never of one.
   */
  readonly stops: readonly number[];
  /** Looked for only whole: its beginning is that of another form (base64's padding follows the unpadded text). */
  readonly whole?: true;
}

/** The most places `hideKept` looks at in one capture, and the most bytes of forms it sets against the capture's bytes to find them (each place costs the length of its form): past either the capture is not cleaned but refused (`KeptOverflow`), so a degenerate value cannot hold the broker. */
export const MAX_KEPT_PLACES = 1 << 19;
export const MAX_KEPT_WORK = 1 << 26;

/** `hideKept` found more places than it works through (`MAX_KEPT_PLACES`): the caller fails closed, where a run shows one mark for the whole capture and a file is refused. */
export class KeptOverflow extends Error {
  constructor() {
    super("too many places to hide");
    this.name = "KeptOverflow";
  }
}

/** `text` as the bytes a program writes it in `charset`. */
function written(text: string, charset: KeptCharset): Buffer {
  if (charset === "utf8") {
    return Buffer.from(text, "utf8");
  }
  const wide = Buffer.from(text, "utf16le");
  return charset === "utf16le" ? wide : wide.swap16();
}

const CHARSETS: readonly KeptCharset[] = ["utf8", "utf16le", "utf16be"];

/** The mark `HIDDEN_KEY` in each charset: what stands for a place written in it, so the bytes around it keep their alignment. */
const MARKS: Readonly<Record<KeptCharset, Buffer>> = {
  utf8: Buffer.from(HIDDEN_KEY, "utf8"),
  utf16le: written(HIDDEN_KEY, "utf16le"),
  utf16be: written(HIDDEN_KEY, "utf16be"),
};

/** How a program may write a text's letters: as they are kept, in the other Unicode normal form, in upper and in lower case, and with CRLF at line breaks. */
const SPELLINGS: readonly ((text: string) => string)[] = [
  (text) => text,
  (text) => text.normalize("NFC"),
  (text) => text.normalize("NFD"),
  (text) => text.toUpperCase(),
  (text) => text.toLowerCase(),
  (text) => text.replace(/\r?\n/gu, "\r\n"),
];

/**
 * `value` in pieces of eight characters (`MIN_KEPT_CHARACTERS`), for the ends its beginning is known by: the first eight, then each eight more after which
 * eight or more are left. What is left after the last is known only with the whole key, so no step but a short key's last tells of fewer than eight.
 */
function beginnings(value: string): string[] {
  const characters = [...value];
  const pieces: string[] = [];
  for (let at = 0; at === 0 || characters.length - at >= 2 * MIN_KEPT_CHARACTERS; at += MIN_KEPT_CHARACTERS) {
    pieces.push(characters.slice(at, at + MIN_KEPT_CHARACTERS).join(""));
  }
  return pieces;
}

/** The sums of `lengths`, one after another. */
function sums(lengths: readonly number[]): number[] {
  let sum = 0;
  return lengths.map((length) => {
    sum += length;
    return sum;
  });
}

/**
 * The ways a program writes a value down, as the bytes it writes, in every charset it may write them in (UTF-8, and UTF-16 in both byte orders):
 * each spelling (`SPELLINGS`), and, where it fits in it, as Latin-1; and, of the value as it is kept, base64 with and without its padding, base64url,
 * shifted by the bytes before it, hex in both cases, percent-encoded and JSON-escaped. Every form is bytes, so it is found in bytes, whatever the
 * rest of the text holds, and each says which charset it is written in, so the mark that hides it is written in that charset. A lone surrogate
 * in the value is written as U+FFFD, as a program writing it as UTF-8 does, so building the forms never throws.
 */
export function forms(kept: string): KeptForm[] {
  // A program writes a value as UTF-8, which has no lone surrogate (each becomes U+FFFD), so the forms are of the value as it is written.
  const value = kept.toWellFormed();
  const pieces = beginnings(value);
  const found: KeptForm[] = [];
  /** `text` in every charset; `ends`: how many of its UTF-16 units write each of the value's beginnings. */
  const add = (text: string, ends: readonly number[], whole?: true): void => {
    for (const charset of CHARSETS) {
      const bytes = written(text, charset);
      if (bytes.length < MIN_KEPT_CHARACTERS * (charset === "utf8" ? 1 : 2)) {
        continue;
      }
      const parts = ends.map((end, at) => text.slice(ends[at - 1] ?? 0, end));
      const stops = charset === "utf8" ? sums(parts.map((part) => Buffer.byteLength(part))) : ends.map((end) => 2 * end);
      found.push({ bytes, charset, stops: stops.map((stop) => Math.min(stop, bytes.length)), ...(whole === undefined ? {} : { whole }) });
    }
  };
  for (const spelling of SPELLINGS) {
    const text = spelling(value);
    const ends = sums(pieces.map((piece) => spelling(piece).length));
    add(text, ends);
    if (![...text].some((character) => (character.codePointAt(0) ?? 0) > 0xff)) {
      found.push({ bytes: Buffer.from(text, "latin1"), charset: "utf8", stops: ends.map((end) => Math.min(end, text.length)) });
    }
  }
  const bytes = Buffer.from(value, "utf8");
  const read = sums(pieces.map((piece) => Buffer.byteLength(piece)));
  /** The characters of base64 that `read` bytes after `pad` others decide whole, without the ones `shifted` leaves out at the start. */
  const base64Ends = (pad: number): number[] => read.map((length) => Math.floor(((pad + length) * 8) / 6) - Math.ceil((pad * 8) / 6));
  const base64 = bytes.toString("base64");
  add(base64.replace(/=+$/u, ""), base64Ends(0));
  add(base64, base64Ends(0), true);
  add(bytes.toString("base64url"), base64Ends(0));
  for (const encoding of ["base64", "base64url"] as const) {
    for (const [pad, text] of shifted(bytes, encoding).entries()) {
      add(text, base64Ends(pad));
    }
  }
  for (const hex of [bytes.toString("hex"), bytes.toString("hex").toUpperCase()]) {
    add(
      hex,
      read.map((length) => 2 * length),
    );
  }
  for (const encoded of [encodeURIComponent, (text: string): string => JSON.stringify(text).slice(1, -1)]) {
    add(encoded(value), sums(pieces.map((piece) => encoded(piece).length)));
  }
  return found;
}

/** The longest of `stops` that is no longer than `length`; 0 where none is. */
function lastStop(stops: readonly number[], length: number): number {
  return stops.findLast((stop) => stop <= length) ?? 0;
}

/** A form to look for, and, for UTF-16, the same text in the other byte order. */
interface Needle extends KeptForm {
  /** The kept values it is a form of, by their place among them. */
  readonly of: ReadonlySet<number>;
  readonly twin: Buffer | undefined;
  /** The leading zero bytes (one, of UTF-16 in the big-endian order, whose first character is no more than U+00FF) the search leaves out: a search that begins on a byte that fills a sparse file finds every place of it. */
  readonly skip: number;
}

/** A place found: where it is and the charset it is written in. */
interface Span {
  start: number;
  end: number;
  readonly charset: KeptCharset;
}

/** A place `hideKept` hides. */
export type KeptPlace = Readonly<Span>;

/** What `hideKept` may do in one capture: at most `MAX_KEPT_PLACES` places, and `MAX_KEPT_WORK` bytes of forms set against it. */
class Budget {
  #places = 0;
  #work = 0;

  /** One place found, of a form of `length` bytes. */
  place(length: number): void {
    this.#places += 1;
    this.spend(length);
    if (this.#places > MAX_KEPT_PLACES) {
      throw new KeptOverflow();
    }
  }

  spend(length: number): void {
    this.#work += length;
    if (this.#work > MAX_KEPT_WORK) {
      throw new KeptOverflow();
    }
  }
}

/**
 * `bytes` with every kept value, and each form `forms` gives, shown as `HIDDEN_KEY` (written in the charset of the form it hides). The forms are
 * found in the bytes themselves, whatever they hold, and every other byte stays as it is: nothing is decoded, so a file that is no text keeps its
 * size and all but the places found. The places that overlap inside one another are one place, and each is shown as one mark: a form inside a
 * longer one, or two that overlap where printed, hide all of what they cover. A place is merged with the ones before it as it is found, so what is
 * held is the union and not every match. One thing is not a place: the match of a UTF-16 form in one byte order that lies one byte from a match of
 * the same text in the other order, and starts at an odd byte (for text of characters of one high byte the two orders match one byte apart, and the
 * odd one holds a neighbour's byte besides the key's, which would shift every code unit after it).
 *
 * With `open`, an end that begins as a form does is hidden too, as output a program has not finished writing shows no part of a key. It is set against the
 * form only at `KeptForm.stops`: a key's first eight characters, whatever the form, and each eight more. What came after the last of them is hidden without
 * being compared, right or wrong, since to hide only the right letters would tell which they are to whoever wrote them there.
 *
 * `from` and `to` cut what is shown out of `bytes` after the places are found in all of them: a place across a cut is shown whole, as its mark. Where nothing
 * is found or cut `bytes` itself is returned. More than `MAX_KEPT_PLACES` places, or places that cost more than `MAX_KEPT_WORK` bytes of forms, throw
 * `KeptOverflow`.
 */
export function hideKept(bytes: Uint8Array, values: readonly string[], options: HideOptions = {}): Uint8Array {
  const { from = 0, to = bytes.length } = options;
  const places = keptPlaces(bytes, values, options).filter((place) => place.end > from && place.start < to);
  if (places.length === 0) {
    return from === 0 && to >= bytes.length ? bytes : bytes.subarray(from, to);
  }
  return withMarks(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength), places, from, to);
}

export interface HideOptions {
  readonly open?: boolean;
  readonly from?: number;
  readonly to?: number;
}

/** The places `hideKept` hides, in order and none touching the bytes of another: what it leaves between them is all a reader is shown. */
export function keptPlaces(bytes: Uint8Array, values: readonly string[], options: { readonly open?: boolean } = {}): readonly KeptPlace[] {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const needles = distinct(values.flatMap((value, of) => forms(value).map((form) => ({ ...form, of: new Set([of]) }))))
    .sort((a, b) => b.bytes.length - a.bytes.length)
    .map(
      (form): Needle => ({
        ...form,
        twin: form.charset === "utf8" ? undefined : Buffer.from(form.bytes).swap16(),
        skip: form.bytes[0] === 0 ? 1 : 0,
      }),
    );
  const budget = new Budget();
  const found = new Map(needles.map((needle) => [needle, placesOf(data, needle, options.open === true, budget)] as const));
  const places = merged([...found.values()].flat());
  const end = options.open === true ? openEnd(data, found, budget) : undefined;
  return end === undefined ? places : merged([...places, { start: end.at, end: data.length, charset: end.charset }]);
}

/** The places of `needle` in `data`, those that overlap one another merged as they are found, so what is held is the union and not every match. */
function placesOf(data: Buffer, needle: Needle, atEnd: boolean, budget: Budget): Span[] {
  const spans: Span[] = [];
  const search = needle.skip === 0 ? needle.bytes : needle.bytes.subarray(needle.skip);
  for (let found = data.indexOf(search); found >= 0; found = data.indexOf(search, found + 1)) {
    const at = found - needle.skip;
    if (at < 0 || (needle.skip > 0 && data[at] !== 0)) {
      continue;
    }
    budget.place(needle.bytes.length);
    if (beside(data, needle, at, atEnd)) {
      continue;
    }
    const end = at + needle.bytes.length;
    const last = spans.at(-1);
    if (last !== undefined && at < last.end) {
      last.end = Math.max(last.end, end);
    } else {
      spans.push({ start: at, end, charset: needle.charset });
    }
  }
  return spans;
}

/** `spans` in order, those that overlap made one, in the charset of the first of them. */
function merged(spans: Span[]): Span[] {
  spans.sort((x, y) => x.start - y.start || y.end - x.end);
  const places: Span[] = [];
  for (const span of spans) {
    const last = places.at(-1);
    if (last !== undefined && span.start < last.end) {
      last.end = Math.max(last.end, span.end);
    } else {
      places.push({ ...span });
    }
  }
  return places;
}

/** `data` from `from` to `to` with each of `places`, all of them in it or across an end of it, replaced by the mark in its charset. */
function withMarks(data: Buffer, places: readonly KeptPlace[], from: number, to: number): Buffer {
  const parts: Buffer[] = [];
  let done = from;
  for (const place of places) {
    parts.push(data.subarray(done, Math.max(done, place.start)), MARKS[place.charset]);
    done = place.end;
  }
  parts.push(data.subarray(done, Math.max(done, to)));
  return Buffer.concat(parts);
}

/**
 * Whether a UTF-16 `needle` found at the odd byte `at` has its text in the other byte order (`needle.twin`, whole, or with `atEnd` cut by the end, and then
 * as far as an open end is compared) one byte before or after: then that one, at an even byte, is the place, and this one holds a neighbour's byte.
 */
function beside(data: Buffer, needle: Needle, at: number, atEnd: boolean): boolean {
  if (needle.twin === undefined || at % 2 === 0) {
    return false;
  }
  const twin = needle.twin;
  return [at - 1, at + 1].some((place) => {
    const left = data.length - place;
    const cut = atEnd ? lastStop(needle.stops, left) : 0;
    const length = left >= twin.length ? twin.length : cut;
    return place >= 0 && length > 0 && data.compare(twin, 0, length, place, place + length) === 0;
  });
}

type FormOf = KeptForm & Pick<Needle, "of">;

/** The forms with no two of one byte string: of two, the one whose beginning is known soonest, as a form of the values of both. */
function distinct(all: readonly FormOf[]): FormOf[] {
  const seen = new Map<string, FormOf>();
  for (const form of all) {
    const key = form.bytes.toString("hex");
    const before = seen.get(key);
    const isSooner = before === undefined || (form.whole !== true && (before.whole === true || (form.stops[0] ?? 0) < (before.stops[0] ?? 0)));
    seen.set(key, { ...(isSooner ? form : before), of: new Set([...(before?.of ?? []), ...form.of]) });
  }
  return [...seen.values()];
}

/**
 * Where the end of `data` begins that begins as some form does (and that form's charset), the earliest such place; none where it does not. A form is set
 * against the end at its stops alone, and against the places in the end where its own value is found whole (`found`): that value is known there to the last
 * letter already, and one written out another way is no beginning of this form, so the text after it is not hidden with it. Another value found there says
 * nothing: whoever wrote the end may have had it kept, with a letter to try in it, and setting the form against it would answer that letter.
 */
function openEnd(
  data: Buffer,
  found: ReadonlyMap<Needle, readonly KeptPlace[]>,
  budget: Budget,
): { readonly at: number; readonly charset: KeptCharset } | undefined {
  const isAs = (needle: Needle, at: number, from: number, to: number): boolean => {
    budget.spend(to - from);
    return data.compare(needle.bytes, from - at, to - at, from, to) === 0;
  };
  // From the last place back, so what a place costs is spent on the ones the end holds and no other.
  const agreesWith = (needle: Needle, at: number, places: readonly KeptPlace[]): boolean => {
    for (let last = places.length - 1; (places[last]?.end ?? 0) > at; last--) {
      const { start, end } = places[last] as KeptPlace;
      if (!isAs(needle, at, Math.max(at, start), end)) {
        return false;
      }
    }
    return true;
  };
  const agrees = (needle: Needle, at: number): boolean =>
    [...found].every(([other, places]) => places.length === 0 || ![...other.of].some((value) => needle.of.has(value)) || agreesWith(needle, at, places));
  let first: { at: number; charset: KeptCharset } | undefined;
  for (const needle of found.keys()) {
    if (needle.whole === true) {
      continue;
    }
    const head = needle.bytes.subarray(0, needle.stops[0]);
    let at = data.indexOf(head, Math.max(0, data.length - needle.bytes.length + 1));
    while (at >= 0 && (first === undefined || at < first.at)) {
      if (isAs(needle, at, at, at + lastStop(needle.stops, data.length - at)) && agrees(needle, at) && !beside(data, needle, at, true)) {
        first = { at, charset: needle.charset };
        break;
      }
      at = data.indexOf(head, at + 1);
    }
  }
  return first;
}
