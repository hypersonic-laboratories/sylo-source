// The bytes inside a package's parts (the home spec's package; crypto objects spec, rule 282): one stream of frames, each a kind, a length and
// a payload, which the parts seal in order and which an importer reads only after every part opened under the manifest. A row's values keep
// their SQLite storage class, and a KV value keeps what structured clone gives back, so a storage read back from a package is the storage that
// was written, value for value. Nothing here is a keyed operation: the sealing around it is the core's.

/** A frame's kind. */
export const FRAME = Object.freeze({
  /** The package's own header, JSON: `format`, `storage` and `package`. */
  header: 1,
  /** A table, JSON: `name`, `sql` (its statement as the storage made it), `columns`, and `rowid` when each row carries its rowid first. */
  table: 2,
  /** One row of the table framed last: its values in the table's order. */
  row: 3,
  /** An index, JSON: `name`, `table` and `sql`. */
  index: 4,
  /** An AUTOINCREMENT table's high mark, JSON: `name` and `seq`. */
  sequence: 5,
  /** One KV entry: its key, then its value. */
  kv: 6,
  /** The end, JSON: how many tables, rows and KV entries came before it. */
  end: 7,
} as const);

export type FrameKind = (typeof FRAME)[keyof typeof FRAME];

/** A value as SQLite stores it: its storage class beside what the runtime reads. */
export type TypedSqlValue =
  | { readonly type: "null" }
  | { readonly type: "integer"; readonly value: number }
  | { readonly type: "real"; readonly value: number }
  | { readonly type: "text"; readonly value: string }
  | { readonly type: "blob"; readonly value: Uint8Array };

/** The package's bytes broke its format: a frame cut short, a tag no version wrote, a value that isn't what its frame says. */
export class PackageFormatError extends Error {
  constructor(what: string, options?: ErrorOptions) {
    super(`a package's data broke its format: ${what}`, options);
    this.name = "PackageFormatError";
  }
}

const SQL_TAG = Object.freeze({ null: 0, integer: 1, real: 2, text: 3, blob: 4 } as const);

const KV_TAG = Object.freeze({
  undefined: 0,
  null: 1,
  false: 2,
  true: 3,
  number: 4,
  string: 5,
  bytes: 6,
  buffer: 7,
  array: 8,
  object: 9,
  date: 10,
  map: 11,
  set: 12,
} as const);

/** How deep a KV value nests: far past anything this object stores, short of a stack the decoder could be made to overflow. */
const MAX_DEPTH = 64;

const utf8 = new TextEncoder();

/** UTF-8 that refuses what isn't, made per reader: a decoder keeps state between calls, so none is shared by the isolate's objects. */
function strictUtf8(): TextDecoder {
  // biome-ignore lint/style/useNamingConvention: the decoder's own option names
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
}

/** Writes bytes into a buffer that grows as it fills. */
export class ByteWriter {
  #buffer = new Uint8Array(4096);
  #view = new DataView(this.#buffer.buffer);
  #length = 0;

  get length(): number {
    return this.#length;
  }

  #room(more: number): void {
    if (this.#length + more <= this.#buffer.length) {
      return;
    }
    let size = this.#buffer.length * 2;
    while (size < this.#length + more) {
      size *= 2;
    }
    const grown = new Uint8Array(size);
    grown.set(this.#buffer.subarray(0, this.#length));
    this.#buffer = grown;
    this.#view = new DataView(grown.buffer);
  }

  u8(value: number): void {
    this.#room(1);
    this.#buffer[this.#length] = value;
    this.#length += 1;
  }

  u32(value: number): void {
    this.#room(4);
    this.#view.setUint32(this.#length, value);
    this.#length += 4;
  }

  f64(value: number): void {
    this.#room(8);
    this.#view.setFloat64(this.#length, value);
    this.#length += 8;
  }

  raw(bytes: Uint8Array): void {
    this.#room(bytes.length);
    this.#buffer.set(bytes, this.#length);
    this.#length += bytes.length;
  }

  /** A length, then the bytes. */
  bytes(bytes: Uint8Array): void {
    this.u32(bytes.length);
    this.raw(bytes);
  }

  text(text: string): void {
    this.bytes(utf8.encode(text));
  }

  /** What was written, as a copy, and the writer emptied. */
  take(): Uint8Array {
    const taken = this.#buffer.slice(0, this.#length);
    this.#length = 0;
    return taken;
  }
}

/** Reads what a `ByteWriter` wrote, refusing to read past the end. */
export class ByteReader {
  readonly #bytes: Uint8Array;
  readonly #view: DataView;
  readonly #utf8 = strictUtf8();
  #at = 0;

  constructor(bytes: Uint8Array) {
    this.#bytes = bytes;
    this.#view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }

  get done(): boolean {
    return this.#at === this.#bytes.length;
  }

  #need(count: number): void {
    if (this.#at + count > this.#bytes.length) {
      throw new PackageFormatError("cut short");
    }
  }

  u8(): number {
    this.#need(1);
    const value = this.#bytes[this.#at] as number;
    this.#at += 1;
    return value;
  }

  u32(): number {
    this.#need(4);
    const value = this.#view.getUint32(this.#at);
    this.#at += 4;
    return value;
  }

  f64(): number {
    this.#need(8);
    const value = this.#view.getFloat64(this.#at);
    this.#at += 8;
    return value;
  }

  raw(count: number): Uint8Array {
    this.#need(count);
    const value = this.#bytes.subarray(this.#at, this.#at + count);
    this.#at += count;
    return value;
  }

  bytes(): Uint8Array {
    return this.raw(this.u32());
  }

  text(): string {
    const bytes = this.bytes();
    try {
      return this.#utf8.decode(bytes);
    } catch (error) {
      throw new PackageFormatError("text that isn't UTF-8", { cause: error });
    }
  }
}

/** One frame: its kind, its payload's length, its payload. */
export function writeFrame(writer: ByteWriter, kind: FrameKind, payload: Uint8Array): void {
  writer.u8(kind);
  writer.bytes(payload);
}

export function jsonPayload(value: unknown): Uint8Array {
  return utf8.encode(JSON.stringify(value));
}

export function readJson(payload: Uint8Array): unknown {
  try {
    return JSON.parse(strictUtf8().decode(payload));
  } catch (error) {
    throw new PackageFormatError("a frame that isn't JSON", { cause: error });
  }
}

/** A row's value as SQLite gave it with its `typeof`: integers within 2^53 only, as the runtime reads no wider one. */
export function typedSqlValue(type: unknown, value: unknown): TypedSqlValue {
  if (type === "null" && value === null) {
    return { type: "null" };
  }
  if (type === "integer" && typeof value === "number" && Number.isSafeInteger(value)) {
    return { type: "integer", value };
  }
  if (type === "real" && typeof value === "number") {
    return { type: "real", value };
  }
  if (type === "text" && typeof value === "string") {
    return { type: "text", value };
  }
  if (type === "blob" && value instanceof ArrayBuffer) {
    return { type: "blob", value: new Uint8Array(value) };
  }
  throw new TypeError(`a stored value of class ${String(type)} that the package doesn't carry`);
}

export function writeSqlValue(writer: ByteWriter, value: TypedSqlValue): void {
  switch (value.type) {
    case "null":
      writer.u8(SQL_TAG.null);
      return;
    case "integer":
      writer.u8(SQL_TAG.integer);
      writer.f64(value.value);
      return;
    case "real":
      writer.u8(SQL_TAG.real);
      writer.f64(value.value);
      return;
    case "text":
      writer.u8(SQL_TAG.text);
      writer.text(value.value);
      return;
    case "blob":
      writer.u8(SQL_TAG.blob);
      writer.bytes(value.value);
      return;
  }
}

export function readSqlValue(reader: ByteReader): TypedSqlValue {
  const tag = reader.u8();
  switch (tag) {
    case SQL_TAG.null:
      return { type: "null" };
    case SQL_TAG.integer: {
      const value = reader.f64();
      if (!Number.isSafeInteger(value)) {
        throw new PackageFormatError("an integer that isn't one");
      }
      return { type: "integer", value };
    }
    case SQL_TAG.real:
      return { type: "real", value: reader.f64() };
    case SQL_TAG.text:
      return { type: "text", value: reader.text() };
    case SQL_TAG.blob:
      return { type: "blob", value: reader.bytes().slice() };
    default:
      throw new PackageFormatError("a value of no class");
  }
}

/**
 * A KV value, as structured clone gives one back: the primitives, bytes and buffers, arrays, plain objects, dates, maps and sets. Anything else
 * (a big integer, another typed array, a class's instance, a cycle) throws: the export fails rather than carry a value it would give back changed.
 */
export function writeKvValue(writer: ByteWriter, value: unknown, depth = 0, seen: Set<object> = new Set()): void {
  if (depth > MAX_DEPTH) {
    throw new TypeError("a stored value nests too deep for the package");
  }
  if (writePrimitive(writer, value)) {
    return;
  }
  if (typeof value !== "object" || value === null) {
    throw new TypeError(`a stored ${typeof value}, which the package doesn't carry`);
  }
  if (seen.has(value)) {
    throw new TypeError("a stored value with a cycle, which the package doesn't carry");
  }
  seen.add(value);
  writeCompound(writer, value, depth, seen);
  seen.delete(value);
}

/** Writes a value that holds no other: false for one that does, or for a kind the package doesn't carry. */
function writePrimitive(writer: ByteWriter, value: unknown): boolean {
  if (value === undefined) {
    writer.u8(KV_TAG.undefined);
  } else if (value === null) {
    writer.u8(KV_TAG.null);
  } else if (typeof value === "boolean") {
    writer.u8(value ? KV_TAG.true : KV_TAG.false);
  } else if (typeof value === "number") {
    writer.u8(KV_TAG.number);
    writer.f64(value);
  } else if (typeof value === "string") {
    writer.u8(KV_TAG.string);
    writer.text(value);
  } else if (value instanceof Uint8Array) {
    writer.u8(KV_TAG.bytes);
    writer.bytes(value);
  } else if (value instanceof ArrayBuffer) {
    writer.u8(KV_TAG.buffer);
    writer.bytes(new Uint8Array(value));
  } else if (value instanceof Date) {
    writer.u8(KV_TAG.date);
    writer.f64(value.getTime());
  } else {
    return false;
  }
  return true;
}

function writeCompound(writer: ByteWriter, value: object, depth: number, seen: Set<object>): void {
  if (Array.isArray(value)) {
    writer.u8(KV_TAG.array);
    writer.u32(value.length);
    for (const item of value) {
      writeKvValue(writer, item, depth + 1, seen);
    }
  } else if (value instanceof Map) {
    writer.u8(KV_TAG.map);
    writer.u32(value.size);
    for (const [key, item] of value) {
      writeKvValue(writer, key, depth + 1, seen);
      writeKvValue(writer, item, depth + 1, seen);
    }
  } else if (value instanceof Set) {
    writer.u8(KV_TAG.set);
    writer.u32(value.size);
    for (const item of value) {
      writeKvValue(writer, item, depth + 1, seen);
    }
  } else if (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null) {
    const entries = Object.entries(value);
    writer.u8(KV_TAG.object);
    writer.u32(entries.length);
    for (const [key, item] of entries) {
      writer.text(key);
      writeKvValue(writer, item, depth + 1, seen);
    }
  } else {
    throw new TypeError("a stored object of a kind the package doesn't carry");
  }
}

export function readKvValue(reader: ByteReader, depth = 0): unknown {
  if (depth > MAX_DEPTH) {
    throw new PackageFormatError("a value nested too deep");
  }
  const tag = reader.u8();
  switch (tag) {
    case KV_TAG.undefined:
      return undefined;
    case KV_TAG.null:
      return null;
    case KV_TAG.false:
      return false;
    case KV_TAG.true:
      return true;
    case KV_TAG.number:
      return reader.f64();
    case KV_TAG.string:
      return reader.text();
    case KV_TAG.bytes:
      return reader.bytes().slice();
    case KV_TAG.buffer:
      return reader.bytes().slice().buffer;
    case KV_TAG.date:
      return new Date(reader.f64());
    default:
      return readCompound(reader, tag, depth);
  }
}

function readCompound(reader: ByteReader, tag: number, depth: number): unknown {
  switch (tag) {
    case KV_TAG.array:
      return Array.from({ length: reader.u32() }, () => readKvValue(reader, depth + 1));
    case KV_TAG.map: {
      const map = new Map<unknown, unknown>();
      for (let count = reader.u32(); count > 0; count -= 1) {
        const key = readKvValue(reader, depth + 1);
        map.set(key, readKvValue(reader, depth + 1));
      }
      return map;
    }
    case KV_TAG.set: {
      const set = new Set<unknown>();
      for (let count = reader.u32(); count > 0; count -= 1) {
        set.add(readKvValue(reader, depth + 1));
      }
      return set;
    }
    case KV_TAG.object: {
      const object: Record<string, unknown> = {};
      for (let count = reader.u32(); count > 0; count -= 1) {
        const key = reader.text();
        // Own data properties only, so a key of `__proto__` is a key and never the object's prototype.
        Object.defineProperty(object, key, { value: readKvValue(reader, depth + 1), enumerable: true, writable: true, configurable: true });
      }
      return object;
    }
    default:
      throw new PackageFormatError("a value of no kind");
  }
}
