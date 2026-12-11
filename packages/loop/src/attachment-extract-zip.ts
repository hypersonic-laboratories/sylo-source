// A zip reader for hostile archives: the central directory is the only source of truth, sizes are enforced while inflating, and entry names
// that could climb out of the archive are never listed, so they can never be read.

import { type Budget, ENTRY_INFLATED_MAX, ExtractFail, inflate } from "./attachment-extract-core.ts";

const ZIP_ENTRIES_MAX = 2_000;
const EOCD_SIGNATURE = 0x06054b50;
const ZIP64_LOCATOR_SIGNATURE = 0x07064b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const EOCD_SEARCH = 22 + 0xffff;
const UNSET_32 = 0xffffffff;

interface ZipEntry {
  readonly method: number;
  readonly encrypted: boolean;
  readonly compressed: number;
  readonly size: number;
  readonly offset: number;
}

export interface Zip {
  readonly names: readonly string[];
  has(name: string): boolean;
  read(name: string): Promise<Uint8Array | undefined>;
  readText(name: string): Promise<string | undefined>;
}

interface Directory {
  readonly count: number;
  readonly offset: number;
  /** Where the end record starts: everything the directory describes lies before it. */
  readonly end: number;
}

function findEndRecord(view: DataView): number {
  for (let at = view.byteLength - 22; at >= Math.max(0, view.byteLength - EOCD_SEARCH); at--) {
    if (view.getUint32(at, true) === EOCD_SIGNATURE) {
      return at;
    }
  }
  throw new ExtractFail("unreadable");
}

function readDirectory(view: DataView): Directory {
  const end = findEndRecord(view);
  if (end >= 20 && view.getUint32(end - 20, true) === ZIP64_LOCATOR_SIGNATURE) {
    throw new ExtractFail("unreadable");
  }
  const count = view.getUint16(end + 10, true);
  const size = view.getUint32(end + 12, true);
  const offset = view.getUint32(end + 16, true);
  if (count === 0xffff || size === UNSET_32 || offset === UNSET_32) {
    throw new ExtractFail("unreadable");
  }
  if (count > ZIP_ENTRIES_MAX) {
    throw new ExtractFail("too_complex");
  }
  if (offset + size > end) {
    throw new ExtractFail("unreadable");
  }
  return { count, offset, end };
}

/** A name that could climb out of the archive is never listed. */
function safeName(name: string): boolean {
  return name.length > 0 && !name.startsWith("/") && !name.includes("\\") && !name.includes("\0") && !name.split("/").includes("..");
}

function listEntries(view: DataView, bytes: Uint8Array, directory: Directory): Map<string, ZipEntry> {
  const entries = new Map<string, ZipEntry>();
  const decoder = new TextDecoder();
  let at = directory.offset;
  for (let i = 0; i < directory.count; i++) {
    if (at + 46 > directory.end || view.getUint32(at, true) !== CENTRAL_SIGNATURE) {
      throw new ExtractFail("unreadable");
    }
    const nameLength = view.getUint16(at + 28, true);
    const next = at + 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
    if (next > directory.end) {
      throw new ExtractFail("unreadable");
    }
    const name = decoder.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    const entry: ZipEntry = {
      method: view.getUint16(at + 10, true),
      encrypted: (view.getUint16(at + 8, true) & 1) !== 0,
      compressed: view.getUint32(at + 20, true),
      size: view.getUint32(at + 24, true),
      offset: view.getUint32(at + 42, true),
    };
    if (entry.compressed === UNSET_32 || entry.size === UNSET_32 || entry.offset === UNSET_32) {
      throw new ExtractFail("unreadable");
    }
    if (safeName(name) && !entries.has(name)) {
      entries.set(name, entry);
    }
    at = next;
  }
  return entries;
}

/** The entry's stored or inflated bytes; the local header is used only to find where the data starts. */
async function entryBytes(bytes: Uint8Array, view: DataView, entry: ZipEntry, directory: Directory, budget: Budget): Promise<Uint8Array> {
  if (entry.encrypted) {
    throw new ExtractFail("unreadable");
  }
  if (entry.size > ENTRY_INFLATED_MAX) {
    throw new ExtractFail("too_complex");
  }
  if (entry.offset + 30 > directory.offset || view.getUint32(entry.offset, true) !== LOCAL_SIGNATURE) {
    throw new ExtractFail("unreadable");
  }
  const start = entry.offset + 30 + view.getUint16(entry.offset + 26, true) + view.getUint16(entry.offset + 28, true);
  if (start + entry.compressed > directory.offset) {
    throw new ExtractFail("unreadable");
  }
  const packed = bytes.subarray(start, start + entry.compressed);
  if (entry.method === 8) {
    return inflate(packed, "deflate-raw", ENTRY_INFLATED_MAX, budget, false);
  }
  if (entry.method !== 0) {
    throw new ExtractFail("unreadable");
  }
  if (packed.length > budget.remaining) {
    throw new ExtractFail("too_complex");
  }
  budget.remaining -= packed.length;
  return packed;
}

/** Zip64 and encrypted entries are refused, too many entries or too much inflated data is a bound. */
export function openZip(bytes: Uint8Array, budget: Budget): Zip {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const directory = readDirectory(view);
  const entries = listEntries(view, bytes, directory);
  const decoder = new TextDecoder();

  async function read(name: string): Promise<Uint8Array | undefined> {
    const entry = entries.get(name);
    return entry === undefined ? undefined : entryBytes(bytes, view, entry, directory, budget);
  }

  return {
    names: [...entries.keys()],
    has: (name) => entries.has(name),
    read,
    async readText(name) {
      const data = await read(name);
      return data === undefined ? undefined : decoder.decode(data);
    },
  };
}
