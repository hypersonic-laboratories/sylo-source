// The tape: how a call's arguments and results cross into and out of an instance (the Rust side's crypto/wasm/src/tape.rs describes the
// format). It carries values, never a protocol object: everything signed, sealed or hashed is made in the instance.

/** A value on the tape. Integers stay within plus or minus 2^53 - 1. */
export type TapeValue = null | boolean | number | Uint8Array | string | readonly TapeValue[] | TapeMap;

/** A map of named values; a member set to `undefined` is left off the tape. */
export interface TapeMap {
  readonly [name: string]: TapeValue | undefined;
}

const NULL = 0;
const FALSE = 1;
const TRUE = 2;
const INT = 3;
const BYTES = 4;
const TEXT = 5;
const ARRAY = 6;
const MAP = 7;
const TWO_32 = 0x1_0000_0000;
const MAX_DEPTH = 32;

/** A tape longer than the bytes its instance takes: refused while it is written, before any of it reaches the instance. */
export class TapeTooLong extends RangeError {}

class Writer {
  #buffer = new Uint8Array(256);
  #length = 0;
  readonly #limit: number;

  constructor(limit: number) {
    this.#limit = limit;
  }

  #reserve(count: number): DataView {
    const needed = this.#length + count;
    if (needed > this.#limit) {
      throw new TapeTooLong(`a call's arguments take more than the ${this.#limit} bytes an instance takes in one call`);
    }
    if (needed > this.#buffer.length) {
      const grown = new Uint8Array(Math.min(this.#limit, Math.max(needed, this.#buffer.length * 2)));
      grown.set(this.#buffer.subarray(0, this.#length));
      this.#buffer.fill(0);
      this.#buffer = grown;
    }
    const view = new DataView(this.#buffer.buffer, this.#length, count);
    this.#length = needed;
    return view;
  }

  byte(value: number): void {
    this.#reserve(1).setUint8(0, value);
  }

  u32(value: number): void {
    if (!Number.isInteger(value) || value < 0 || value >= TWO_32) {
      throw new RangeError("a tape length is a 32-bit count");
    }
    this.#reserve(4).setUint32(0, value, true);
  }

  // Two's complement over 64 bits, from the two 32-bit halves: no BigInt, which the repository's lint keeps out.
  int(value: number): void {
    if (!Number.isSafeInteger(value)) {
      throw new RangeError("a tape integer is a safe integer");
    }
    const magnitude = Math.abs(value);
    let low = magnitude % TWO_32;
    let high = (magnitude - low) / TWO_32;
    if (value < 0) {
      low = (~low >>> 0) + 1;
      high = ~high >>> 0;
      if (low === TWO_32) {
        low = 0;
        high = (high + 1) >>> 0;
      }
    }
    const view = this.#reserve(8);
    view.setUint32(0, low, true);
    view.setUint32(4, high, true);
  }

  raw(bytes: Uint8Array): void {
    this.u32(bytes.length);
    const view = this.#reserve(bytes.length);
    new Uint8Array(view.buffer, view.byteOffset, bytes.length).set(bytes);
  }

  finish(): Uint8Array {
    return this.#buffer.subarray(0, this.#length);
  }

  /** Zero-fills the buffer, which may have held a secret the caller passed in. */
  wipe(): void {
    this.#buffer.fill(0);
  }
}

const encoder = new TextEncoder();
// Hermes, which runs the phones' JavaScript, has TextEncoder but no TextDecoder: there this package's own decoder reads text.
// biome-ignore lint/style/useNamingConvention: the global's own name.
const platformDecoder = (globalThis as { readonly TextDecoder?: typeof TextDecoder }).TextDecoder;
// A leading U+FEFF is part of the text (people spec rule 64: nothing is taken out silently), which `TextDecoder` keeps only when told to.
const decoder: { decode(bytes: Uint8Array): string } =
  // biome-ignore lint/style/useNamingConvention: TextDecoder's own option name.
  platformDecoder === undefined ? { decode: decodeUtf8 } : new platformDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** Reads UTF-8 as a fatal `TextDecoder` with `ignoreBOM` does: a leading U+FEFF is kept, and anything that isn't well-formed UTF-8 (a stray or
 * missing continuation byte, an overlong form, a surrogate, a code point past U+10FFFF) throws a `TypeError`. */
export function decodeUtf8(bytes: Uint8Array): string {
  const points: number[] = [];
  let text = "";
  let at = 0;
  while (at < bytes.length) {
    const [point, length] = codePointAt(bytes, at);
    points.push(point);
    // In slices, as a call takes only so many arguments.
    if (points.length >= 4096) {
      text += String.fromCodePoint(...points.splice(0));
    }
    at += length;
  }
  return text + String.fromCodePoint(...points);
}

/** The code point UTF-8 encodes at `at`, and its length in bytes; a `TypeError` for anything not well-formed. */
function codePointAt(bytes: Uint8Array, at: number): readonly [number, number] {
  const lead = bytes[at] ?? 0;
  // How many continuation bytes follow, the least code point that many may carry, and the lead's own bits.
  const [count, least, initial] = utf8Lead(lead);
  let point = initial;
  for (let index = 1; index <= count; index += 1) {
    const next = bytes[at + index];
    if (next === undefined || (next & 0xc0) !== 0x80) {
      throw new TypeError("the bytes aren't well-formed UTF-8");
    }
    point = (point << 6) | (next & 0x3f);
  }
  if (point < least || point > 0x10ffff || (point >= 0xd800 && point <= 0xdfff)) {
    throw new TypeError("the bytes aren't well-formed UTF-8");
  }
  return [point, count + 1];
}

function utf8Lead(lead: number): readonly [number, number, number] {
  if (lead < 0x80) {
    return [0, 0, lead];
  }
  if (lead >= 0xc2 && lead <= 0xdf) {
    return [1, 0x80, lead & 0x1f];
  }
  if (lead >= 0xe0 && lead <= 0xef) {
    return [2, 0x800, lead & 0x0f];
  }
  if (lead >= 0xf0 && lead <= 0xf4) {
    return [3, 0x1_0000, lead & 0x07];
  }
  throw new TypeError("the bytes aren't well-formed UTF-8");
}

// Text can carry a secret (recovery words): its UTF-8 copies here are wiped once used. The strings themselves can't be wiped.
function writeText(writer: Writer, text: string): void {
  const encoded = encoder.encode(text);
  try {
    writer.raw(encoded);
  } finally {
    encoded.fill(0);
  }
}

function write(writer: Writer, value: TapeValue, depth: number): void {
  if (depth > MAX_DEPTH) {
    throw new RangeError("a tape value is nested at most 32 deep");
  }
  if (value === null) {
    writer.byte(NULL);
  } else if (typeof value === "boolean") {
    writer.byte(value ? TRUE : FALSE);
  } else if (typeof value === "number") {
    writer.byte(INT);
    writer.int(value);
  } else if (typeof value === "string") {
    writer.byte(TEXT);
    writeText(writer, value);
  } else if (value instanceof Uint8Array) {
    writer.byte(BYTES);
    writer.raw(value);
  } else if (Array.isArray(value)) {
    // One copy, so the count written is the count of items written, whatever the array's length says and its iterator gives.
    const items = Array.from(value as readonly TapeValue[]);
    writer.byte(ARRAY);
    writer.u32(items.length);
    for (const item of items) {
      write(writer, item, depth + 1);
    }
  } else {
    const members = Object.entries(value as TapeMap).filter((member): member is [string, TapeValue] => member[1] !== undefined);
    writer.byte(MAP);
    writer.u32(members.length);
    for (const [name, item] of members) {
      writeText(writer, name);
      write(writer, item, depth + 1);
    }
  }
}

/** Writes `value`, at most `limit` bytes of it, calls `use` with the tape, then zero-fills the tape's buffer whatever `use` did. */
export function withTape<T>(value: TapeValue, limit: number, use: (tape: Uint8Array) => T): T {
  const writer = new Writer(limit);
  try {
    write(writer, value, 0);
    return use(writer.finish());
  } finally {
    writer.wipe();
  }
}

class Reader {
  readonly #bytes: Uint8Array;
  readonly #view: DataView;
  #position = 0;

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes;
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
  }

  #take(count: number): number {
    const start = this.#position;
    if (start + count > this.#bytes.length) {
      throw new RangeError("the tape ends early");
    }
    this.#position += count;
    return start;
  }

  get done(): boolean {
    return this.#position === this.#bytes.length;
  }

  byte(): number {
    return this.#view.getUint8(this.#take(1));
  }

  u32(): number {
    return this.#view.getUint32(this.#take(4), true);
  }

  int(): number {
    const at = this.#take(8);
    const value = this.#view.getInt32(at + 4, true) * TWO_32 + this.#view.getUint32(at, true);
    if (!Number.isSafeInteger(value)) {
      throw new RangeError("a tape integer past 2^53");
    }
    return value;
  }

  raw(): Uint8Array {
    const length = this.u32();
    const at = this.#take(length);
    return this.#bytes.slice(at, at + length);
  }
}

function readText(reader: Reader): string {
  const raw = reader.raw();
  try {
    return decoder.decode(raw);
  } finally {
    raw.fill(0);
  }
}

function read(reader: Reader, depth: number): TapeValue {
  if (depth > MAX_DEPTH) {
    throw new RangeError("a tape value is nested at most 32 deep");
  }
  const tag = reader.byte();
  switch (tag) {
    case NULL:
      return null;
    case FALSE:
      return false;
    case TRUE:
      return true;
    case INT:
      return reader.int();
    case BYTES:
      return reader.raw();
    case TEXT:
      return readText(reader);
    case ARRAY: {
      const count = reader.u32();
      const items: TapeValue[] = [];
      for (let index = 0; index < count; index += 1) {
        items.push(read(reader, depth + 1));
      }
      return items;
    }
    case MAP: {
      const count = reader.u32();
      const members: [string, TapeValue][] = [];
      for (let index = 0; index < count; index += 1) {
        members.push([readText(reader), read(reader, depth + 1)]);
      }
      // fromEntries defines each member as an own property, so a key such as `__proto__` never reaches the prototype.
      return Object.fromEntries(members);
    }
    default:
      throw new RangeError(`an unknown tape tag ${tag}`);
  }
}

/** Reads one value filling `bytes`. */
export function readTape(bytes: Uint8Array): TapeValue {
  const reader = new Reader(bytes);
  const value = read(reader, 0);
  if (!reader.done) {
    throw new RangeError("bytes after the tape's value");
  }
  return value;
}
