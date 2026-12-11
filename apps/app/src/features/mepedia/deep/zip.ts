/**
 * Reads named files out of a zip by asking for byte ranges, never the whole archive: a ChatGPT export can be a gigabyte of pictures around a few
 * dozen megabytes of text, and only the text is wanted.
 *
 *   const zip = await openZip(source);          // the central directory at the end of the file: names and where each one lies
 *   const bytes = await zip.read(zip.entries[0]);
 *
 * - `source` is any random-access file: `size`, and `read(start, length)`. The browser's File and a phone's file handle both are (./sources).
 * - Zip64 is read (a count, a size or an offset past 32 bits), so an archive over 4 GB or with over 65,535 files opens.
 * - Only stored and deflated entries are read; anything else (a rare method) is refused when asked for, not when listed.
 * - An entry whose text would be larger than `MAX_ENTRY_BYTES` (or than the `max` the caller gives) is refused: it is held whole in memory once inflated.
 * - An entry is trusted only as far as its bytes prove it: a stored one must pack to its declared size, a deflated one to no more than deflate can
 *   give, and what comes back must be the declared size, so a size limit checked on the declared size holds for the bytes read.
 */
import { inflateSync } from "fflate";

export type ByteSource = {
  /** The file's name, for what the person sees of it and to tell a zip from a data file; never stored or logged. */
  readonly name: string;
  readonly size: number;
  read(start: number, length: number): Promise<Uint8Array>;
};

export type ZipEntry = {
  readonly name: string;
  readonly method: number;
  readonly packed: number;
  readonly size: number;
  readonly offset: number;
  /** Whether the entry is a symbolic link (a Unix mode in the entry's attributes): its bytes are a path, never a file, so a reader skips it. */
  readonly link: boolean;
};

export type Zip = {
  readonly entries: readonly ZipEntry[];
  /** The entry's bytes, exactly `entry.size` of them; refused when it is over `max` (and never over `MAX_ENTRY_BYTES`) or when the archive disagrees with itself. */
  read(entry: ZipEntry, max?: number): Promise<Uint8Array>;
};

/** The largest single file read out of an archive once inflated. */
export const MAX_ENTRY_BYTES = 256 * 1024 * 1024;

export class ZipProblem extends Error {
  readonly why: "not_a_zip" | "entry_too_big" | "archive_too_big" | "unsupported" | "damaged";
  constructor(why: "not_a_zip" | "entry_too_big" | "archive_too_big" | "unsupported" | "damaged") {
    super(why);
    this.why = why;
  }
}

const u16 = (v: DataView, at: number) => v.getUint16(at, true);
const u32 = (v: DataView, at: number) => v.getUint32(at, true);
const u64 = (v: DataView, at: number) => Number(v.getBigUint64(at, true));
const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** Whether the file starts like a zip (a local file header, or an empty archive's end record). */
export async function looksLikeZip(source: ByteSource): Promise<boolean> {
  if (source.size < 22) return false;
  const head = await source.read(0, 4);
  return head[0] === 0x50 && head[1] === 0x4b && (head[2] === 0x03 || head[2] === 0x05) && (head[3] === 0x04 || head[3] === 0x06);
}

export async function openZip(source: ByteSource): Promise<Zip> {
  const tailLength = Math.min(source.size, 22 + 0xffff + 20);
  const tail = await source.read(source.size - tailLength, tailLength);
  const tv = view(tail);
  let eocd = -1;
  for (let at = tail.length - 22; at >= 0; at -= 1) {
    if (u32(tv, at) === 0x06054b50) {
      eocd = at;
      break;
    }
  }
  if (eocd < 0) throw new ZipProblem("not_a_zip");
  let count = u16(tv, eocd + 10);
  let directorySize = u32(tv, eocd + 12);
  let directoryAt = u32(tv, eocd + 16);
  if (count === 0xffff || directorySize === 0xffffffff || directoryAt === 0xffffffff) {
    if (eocd < 20 || u32(tv, eocd - 20) !== 0x07064b50) throw new ZipProblem("damaged");
    const recordAt = u64(tv, eocd - 20 + 8);
    const record = await source.read(recordAt, 56);
    const rv = view(record);
    if (record.length < 56 || u32(rv, 0) !== 0x06064b50) throw new ZipProblem("damaged");
    count = u64(rv, 32);
    directorySize = u64(rv, 40);
    directoryAt = u64(rv, 48);
  }
  if (directoryAt + directorySize > source.size) throw new ZipProblem("damaged");
  const directory = await source.read(directoryAt, directorySize);
  const dv = view(directory);
  const names = new TextDecoder();
  const entries: ZipEntry[] = [];
  let at = 0;
  for (let i = 0; i < count; i += 1) {
    if (at + 46 > directory.length || u32(dv, at) !== 0x02014b50) throw new ZipProblem("damaged");
    const madeBy = u16(dv, at + 4);
    const flags = u16(dv, at + 8);
    const method = u16(dv, at + 10);
    let packed = u32(dv, at + 20);
    let size = u32(dv, at + 24);
    const nameLength = u16(dv, at + 28);
    const extraLength = u16(dv, at + 30);
    const commentLength = u16(dv, at + 32);
    const attributes = u32(dv, at + 38);
    let offset = u32(dv, at + 42);
    const nameBytes = directory.subarray(at + 46, at + 46 + nameLength);
    // bit 11 says the name is UTF-8; without it the name is the old code page, which only ever matters for what a name looks like
    const name = flags & 0x800 ? names.decode(nameBytes) : String.fromCharCode(...nameBytes);
    if (size === 0xffffffff || packed === 0xffffffff || offset === 0xffffffff) {
      let extra = at + 46 + nameLength;
      const end = extra + extraLength;
      while (extra + 4 <= end) {
        const id = u16(dv, extra);
        const length = u16(dv, extra + 2);
        if (id === 0x0001) {
          let field = extra + 4;
          if (size === 0xffffffff) {
            size = u64(dv, field);
            field += 8;
          }
          if (packed === 0xffffffff) {
            packed = u64(dv, field);
            field += 8;
          }
          if (offset === 0xffffffff) offset = u64(dv, field);
          break;
        }
        extra += 4 + length;
      }
    }
    // made on Unix (high byte 3) with the file type bits of the mode, in the attributes' high half, saying a symbolic link
    const link = madeBy >>> 8 === 3 && ((attributes >>> 16) & 0xf000) === 0xa000;
    entries.push({ name, method, packed, size, offset, link });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return {
    entries,
    async read(entry, max = MAX_ENTRY_BYTES) {
      // Every size below is checked against what the entry says about itself and then against the bytes that came back, so a directory that lies
      // about one of them (a few bytes declared for megabytes stored) is refused before anything is held, and never trusted after.
      if (entry.size > Math.min(max, MAX_ENTRY_BYTES)) throw new ZipProblem("entry_too_big");
      if (entry.method !== 0 && entry.method !== 8) throw new ZipProblem("unsupported");
      if (
        entry.method === 0 ? entry.packed !== entry.size : entry.packed > entry.size + (entry.size >>> 10) + 1024 || entry.size > entry.packed * 1032 + 1024
      ) {
        throw new ZipProblem("damaged");
      }
      const header = await source.read(entry.offset, 30);
      const hv = view(header);
      if (header.length < 30 || u32(hv, 0) !== 0x04034b50) throw new ZipProblem("damaged");
      const start = entry.offset + 30 + u16(hv, 26) + u16(hv, 28);
      if (start + entry.packed > source.size) throw new ZipProblem("damaged");
      const packed = await source.read(start, entry.packed);
      if (packed.length !== entry.packed) throw new ZipProblem("damaged");
      let out = packed;
      if (entry.method === 8) {
        try {
          out = inflateSync(packed, { out: new Uint8Array(entry.size) });
        } catch {
          throw new ZipProblem("damaged");
        }
      }
      if (out.length !== entry.size) throw new ZipProblem("damaged");
      return out;
    },
  };
}
