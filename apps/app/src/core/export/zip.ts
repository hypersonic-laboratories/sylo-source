// A ZIP archive written front to back into a sink, each entry stored as it is (method 0, no compression), its CRC-32 and sizes after its
// bytes in a data descriptor (APPNOTE 6.3.10, sections 4.3.9 and 4.4.4, bit 3), so an entry of any length is written as it comes and nothing
// of it is held back. Names are UTF-8 (bit 11). No ZIP64: an archive past 4 GiB or 65534 entries is refused, never written wrong, and
// once anything fails, nothing more is written.

/** Where the archive's bytes go, in order; what was written can be read back, which the export's own spool needs. */
export interface ExportSink {
  /** Appends `bytes` after everything written so far. */
  append(bytes: Uint8Array): Promise<void>;
  /** `length` bytes written before, from `offset`. */
  read(offset: number, length: number): Promise<Uint8Array>;
}

/** Thrown when the archive would need ZIP64: more than 4 GiB, or more entries than a plain archive counts. */
export class ArchiveTooLarge extends Error {
  override readonly name = "ArchiveTooLarge";
}

const LIMIT = 0xffff_ffff;
/** 0xffff in the end record's counts tells a reader to look for ZIP64's end record: a plain archive says one fewer at most. */
const MAX_ENTRIES = 0xfffe;
/** The most a header's name length says. */
const MAX_NAME = 0xffff;
/** Bit 3: sizes and CRC in a data descriptor after the data. Bit 11: the name is UTF-8. */
const FLAGS = 0x0808;
/** 2.0: the version that reads a stored entry with a data descriptor. */
const VERSION_NEEDED = 20;
/** Made by Unix (3), APPNOTE 3.0: so the external attributes below read as a file's mode. */
const MADE_BY = (3 << 8) | 30;
/** A regular file, rw-r--r--, in the high half of the external attributes. */
const FILE_MODE = 0o100644 * 0x1_0000;

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = c & 1 ? 0xedb8_8320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

/** CRC-32 (ISO 3309) of `bytes`, carried on from `crc` for one written in parts. */
export function crc32(bytes: Uint8Array, crc = 0): number {
  let c = ~crc >>> 0;
  for (const byte of bytes) {
    c = (CRC_TABLE[(c ^ byte) & 0xff] ?? 0) ^ (c >>> 8);
  }
  return ~c >>> 0;
}

/** A moment as MS-DOS keeps it, by this device's calendar: the time, then the date. */
function dosTime(at: number): { readonly time: number; readonly date: number } {
  const d = new Date(at);
  const year = Math.min(Math.max(d.getFullYear(), 1980), 2107);
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

interface Written {
  readonly name: Uint8Array;
  readonly offset: number;
  readonly crc: number;
  readonly size: number;
}

/** One entry being written: its bytes go to the sink as they come, and `position` is where the next of them lands in the archive. */
export interface ZipEntry {
  write(bytes: Uint8Array): Promise<void>;
  /** Where the next byte written lands in the archive: what is written here can be read back from there. */
  readonly position: number;
  end(): Promise<void>;
}

const encoder = new TextEncoder();

export class ZipWriter {
  readonly #sink: ExportSink;
  readonly #at: { readonly time: number; readonly date: number };
  readonly #written: Written[] = [];
  #position = 0;
  /** `writing` while an entry is open; `finished` once the central directory is written; `failed` once anything failed: nothing more is written. */
  #state: "ready" | "writing" | "finished" | "failed" = "ready";

  /** Every entry is dated `at`, when the export was made. */
  constructor(sink: ExportSink, at: number) {
    this.#sink = sink;
    this.#at = dosTime(at);
  }

  /** How many bytes the archive holds so far. */
  get size(): number {
    return this.#position;
  }

  /** Starts the entry `name` (a path with `/` between folders); the one before must have ended. */
  async begin(name: string): Promise<ZipEntry> {
    if (this.#state !== "ready") {
      throw new Error("an entry is still open, or the archive is finished");
    }
    if (this.#written.length >= MAX_ENTRIES) {
      throw new ArchiveTooLarge("more entries than an archive without ZIP64 holds");
    }
    const bytes = encoder.encode(name);
    if (bytes.length > MAX_NAME) {
      throw new Error("a name longer than a ZIP header can say");
    }
    const offset = this.#position;
    const header = new Uint8Array(30 + bytes.length);
    const view = new DataView(header.buffer);
    view.setUint32(0, 0x0403_4b50, true);
    view.setUint16(4, VERSION_NEEDED, true);
    view.setUint16(6, FLAGS, true);
    view.setUint16(8, 0, true);
    view.setUint16(10, this.#at.time, true);
    view.setUint16(12, this.#at.date, true);
    // CRC and sizes are zero here: the data descriptor after the data holds them (bit 3)
    view.setUint16(26, bytes.length, true);
    view.setUint16(28, 0, true);
    header.set(bytes, 30);
    await this.#append(header);
    this.#state = "writing";
    let crc = 0;
    let size = 0;
    let ended = false;
    const entry: ZipEntry = {
      write: async (chunk) => {
        if (ended || this.#state !== "writing") {
          throw new Error("the entry has ended, or the archive failed");
        }
        // refused before a byte of it is read: nothing past 4 GiB is ever counted, let alone written
        this.#room(chunk.length);
        crc = crc32(chunk, crc);
        size += chunk.length;
        await this.#append(chunk);
      },
      get position() {
        return offset + header.length + size;
      },
      end: async () => {
        if (this.#state === "failed") {
          throw new Error("the archive failed");
        }
        if (ended) {
          return;
        }
        ended = true;
        const descriptor = new Uint8Array(16);
        const dv = new DataView(descriptor.buffer);
        dv.setUint32(0, 0x0807_4b50, true);
        dv.setUint32(4, crc, true);
        dv.setUint32(8, size, true);
        dv.setUint32(12, size, true);
        await this.#append(descriptor);
        this.#written.push({ name: bytes, offset, crc, size });
        this.#state = "ready";
      },
    };
    return entry;
  }

  /** A whole entry at once: for the small ones. */
  async add(name: string, bytes: Uint8Array): Promise<void> {
    const entry = await this.begin(name);
    await entry.write(bytes);
    await entry.end();
  }

  /** Writes the central directory and its end: the archive is whole. */
  async finish(): Promise<void> {
    if (this.#state !== "ready") {
      throw new Error("an entry is still open, or the archive is finished");
    }
    const start = this.#position;
    for (const { name, offset, crc, size } of this.#written) {
      const record = new Uint8Array(46 + name.length);
      const view = new DataView(record.buffer);
      view.setUint32(0, 0x0201_4b50, true);
      view.setUint16(4, MADE_BY, true);
      view.setUint16(6, VERSION_NEEDED, true);
      view.setUint16(8, FLAGS, true);
      view.setUint16(10, 0, true);
      view.setUint16(12, this.#at.time, true);
      view.setUint16(14, this.#at.date, true);
      view.setUint32(16, crc, true);
      view.setUint32(20, size, true);
      view.setUint32(24, size, true);
      view.setUint16(28, name.length, true);
      // extra, comment, disk number start and internal attributes are all zero
      view.setUint32(38, FILE_MODE, true);
      view.setUint32(42, offset, true);
      record.set(name, 46);
      await this.#append(record);
    }
    const end = new Uint8Array(22);
    const view = new DataView(end.buffer);
    view.setUint32(0, 0x0605_4b50, true);
    view.setUint16(8, this.#written.length, true);
    view.setUint16(10, this.#written.length, true);
    view.setUint32(12, this.#position - start, true);
    view.setUint32(16, start, true);
    await this.#append(end);
    this.#state = "finished";
  }

  /** Reads back `length` bytes the archive holds from `offset`. */
  read(offset: number, length: number): Promise<Uint8Array> {
    return this.#sink.read(offset, length);
  }

  /** Throws, and fails the archive, when `length` more bytes would take it past what a plain archive addresses. */
  #room(length: number): void {
    if (this.#state === "failed") {
      throw new Error("the archive failed");
    }
    if (this.#position + length > LIMIT) {
      this.#state = "failed";
      throw new ArchiveTooLarge("an archive past 4 GiB needs ZIP64");
    }
  }

  /** Appends to the sink; once an append fails, so does the archive, and nothing more is written to it. */
  async #append(bytes: Uint8Array): Promise<void> {
    this.#room(bytes.length);
    this.#position += bytes.length;
    try {
      await this.#sink.append(bytes);
    } catch (error) {
      this.#state = "failed";
      throw error;
    }
  }
}

/** A sink in memory: for tests, and for nothing that holds a whole account. */
export function memorySink(): ExportSink & { bytes(): Uint8Array } {
  let buffer = new Uint8Array(1024);
  let size = 0;
  return {
    append: async (chunk) => {
      if (size + chunk.length > buffer.length) {
        const grown = new Uint8Array(Math.max(buffer.length * 2, size + chunk.length));
        grown.set(buffer.subarray(0, size));
        buffer = grown;
      }
      buffer.set(chunk, size);
      size += chunk.length;
    },
    read: async (offset, length) => buffer.slice(offset, Math.min(offset + length, size)),
    bytes: () => buffer.slice(0, size),
  };
}
