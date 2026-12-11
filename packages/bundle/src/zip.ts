// The zip reader of the bundle standard (docs/specs/bundle/v1.md, rules 29 to 32). Everything in a zip is hostile: sizes are read from the central
// directory, then checked against what inflates, which stops at the budget; only entries the layout names are ever inflated, so a repository's other
// files cost nothing. No dependency: the platform's DecompressionStream does the inflating.

export const MAX_ENTRIES = 64;
export const MAX_INFLATED = 2 * 1024 * 1024;
const MAX_LISTED = 4096;

export class ZipProblem extends Error {
  readonly rule: number;
  readonly path: string | undefined;
  constructor(rule: number, message: string, path?: string) {
    super(message);
    this.rule = rule;
    this.path = path;
  }
}

export interface ZipEntry {
  readonly name: string;
  readonly method: number;
  readonly flags: number;
  readonly crc: number;
  readonly compressed: number;
  readonly size: number;
  readonly offset: number;
}

// The package's platform declarations cover only what other code uses, so the web streams with options are typed here.
const platform = globalThis as unknown as {
  // biome-ignore lint/style/useNamingConvention: the platform's own constructor name.
  DecompressionStream: new (
    format: "deflate-raw",
  ) => {
    readable: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }>; cancel(): Promise<void> } };
    writable: { getWriter(): { write(data: Uint8Array): Promise<void>; close(): Promise<void>; abort(): Promise<void> } };
  };
  // biome-ignore lint/style/useNamingConvention: the platform's own constructor name.
  CompressionStream: new (
    format: "deflate-raw",
  ) => {
    readable: { getReader(): { read(): Promise<{ done: boolean; value?: Uint8Array }> } };
    writable: { getWriter(): { write(data: Uint8Array): Promise<void>; close(): Promise<void> } };
  };
};

function view(data: Uint8Array): DataView {
  return new DataView(data.buffer, data.byteOffset, data.byteLength);
}

/** The entries of the zip's central directory: names and sizes, nothing inflated. Path escapes are refused for every entry (rule 30). */
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: one pass over the directory, each damaged shape refused where it is read
export function listZip(data: Uint8Array): ZipEntry[] {
  const v = view(data);
  let eocd = -1;
  for (let at = data.length - 22; at >= Math.max(0, data.length - 22 - 65535); at -= 1) {
    if (v.getUint32(at, true) === 0x06054b50) {
      eocd = at;
      break;
    }
  }
  if (eocd < 0) {
    throw new ZipProblem(29, "not a zip file");
  }
  const count = v.getUint16(eocd + 10, true);
  const dirSize = v.getUint32(eocd + 12, true);
  const dirAt = v.getUint32(eocd + 16, true);
  if (count === 0xffff || dirAt === 0xffffffff || dirSize === 0xffffffff) {
    throw new ZipProblem(29, "zip64 archives are not read");
  }
  if (count > MAX_LISTED) {
    throw new ZipProblem(29, `more than ${MAX_LISTED} entries`);
  }
  if (dirAt + dirSize > data.length) {
    throw new ZipProblem(29, "the central directory runs past the file");
  }
  const entries: ZipEntry[] = [];
  const decoder = new TextDecoder();
  let at = dirAt;
  for (let i = 0; i < count; i += 1) {
    if (at + 46 > data.length || v.getUint32(at, true) !== 0x02014b50) {
      throw new ZipProblem(29, "the central directory is damaged");
    }
    const nameLength = v.getUint16(at + 28, true);
    const extraLength = v.getUint16(at + 30, true);
    const commentLength = v.getUint16(at + 32, true);
    if (at + 46 + nameLength > data.length) {
      throw new ZipProblem(29, "the central directory is damaged");
    }
    const name = decoder.decode(data.subarray(at + 46, at + 46 + nameLength));
    const mode = v.getUint32(at + 38, true) >>> 16;
    const hostUnix = v.getUint16(at + 4, true) >>> 8 === 3;
    const entry: ZipEntry = {
      name,
      flags: v.getUint16(at + 8, true),
      method: v.getUint16(at + 10, true),
      crc: v.getUint32(at + 16, true),
      compressed: v.getUint32(at + 20, true),
      size: v.getUint32(at + 24, true),
      offset: v.getUint32(at + 42, true),
    };
    at += 46 + nameLength + extraLength + commentLength;
    if (name.startsWith("/") || name.includes("\\") || name.split("/").includes("..") || /^[a-zA-Z]:/.test(name) || name.includes("\0")) {
      throw new ZipProblem(30, "an entry path leaves the folder", name.replace(/[^\x20-\x7e]/g, "?").slice(0, 80));
    }
    if (name.endsWith("/") || (hostUnix && (mode & 0o170000) === 0o120000)) {
      continue;
    }
    entries.push(entry);
  }
  return entries;
}

/** Inflates raw deflate data, stopping once it passes `limit` bytes. Input is fed in slices, so a bomb cannot expand far beyond the limit. */
async function inflateRaw(data: Uint8Array, limit: number, name: string): Promise<Uint8Array> {
  const stream = new platform.DecompressionStream("deflate-raw");
  const reader = stream.readable.getReader();
  const writer = stream.writable.getWriter();
  let stopped = false;
  const feed = (async (): Promise<void> => {
    for (let at = 0; at < data.length && !stopped; at += 4096) {
      await writer.write(data.subarray(at, at + 4096));
    }
    if (!stopped) {
      await writer.close();
    }
  })().catch(() => undefined);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (let next = await reader.read(); !next.done && next.value !== undefined; next = await reader.read()) {
      size += next.value.length;
      if (size > limit) {
        stopped = true;
        await reader.cancel().catch(() => undefined);
        await writer.abort().catch(() => undefined);
        throw new ZipProblem(31, "an entry inflates past its declared size or the budget", name);
      }
      chunks.push(next.value);
    }
  } catch (error) {
    if (error instanceof ZipProblem) {
      throw error;
    }
    // biome-ignore lint/style/useErrorCause: the inflater's error is about a hostile entry and is not kept; the refusal names the rule and path alone.
    throw new ZipProblem(29, "an entry does not inflate", name);
  }
  await feed;
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/** One entry's bytes, checked against the sizes the directory declared. */
export async function readEntry(data: Uint8Array, entry: ZipEntry, budget: { remaining: number }): Promise<Uint8Array> {
  if ((entry.flags & 1) !== 0) {
    throw new ZipProblem(29, "an encrypted entry", entry.name);
  }
  if (entry.method !== 0 && entry.method !== 8) {
    throw new ZipProblem(29, "an entry is neither stored nor deflated", entry.name);
  }
  const v = view(data);
  if (entry.offset + 30 > data.length || v.getUint32(entry.offset, true) !== 0x04034b50) {
    throw new ZipProblem(29, "a local header is damaged", entry.name);
  }
  const start = entry.offset + 30 + v.getUint16(entry.offset + 26, true) + v.getUint16(entry.offset + 28, true);
  if (start + entry.compressed > data.length) {
    throw new ZipProblem(29, "an entry runs past the file", entry.name);
  }
  if (entry.size > budget.remaining) {
    throw new ZipProblem(31, "the entries inflate past the budget", entry.name);
  }
  const raw = data.subarray(start, start + entry.compressed);
  const out = entry.method === 0 ? raw.slice() : await inflateRaw(raw, entry.size, entry.name);
  if (out.length !== entry.size) {
    throw new ZipProblem(31, "an entry's size is not the size declared", entry.name);
  }
  if (crc32(out) !== entry.crc) {
    throw new ZipProblem(29, "an entry's checksum is wrong", entry.name);
  }
  budget.remaining -= out.length;
  return out;
}

const LAYOUT: readonly RegExp[] = [
  /^(?:sylo\.json|icon\.(?:webp|png)|README\.md|SKILL\.md|SOUL\.md)$/,
  /^view\/.+[^/]$/,
  /^server\/.+[^/]$/,
  /^glyph\/[^/]+\.svg$/,
  /^references\/[^/]+\.md$/,
];

/**
 * The files of the bundle in a zip, by path from the bundle root. `path` names a folder in the zip (a GitHub tree address); a zip whose only top-level
 * entry is a folder (a GitHub archive) is read from inside it. Files outside the layout are never inflated.
 */
export async function openZip(data: Uint8Array, options: { path?: string } = {}): Promise<Record<string, Uint8Array>> {
  const entries = listZip(data);
  const tops = new Set(entries.map((entry) => entry.name.split("/")[0]));
  const wrapped = tops.size === 1 && entries.every((entry) => entry.name.includes("/")) ? `${[...tops][0]}/` : "";
  const given = (options.path ?? "").replace(/^\/+|\/+$/g, "");
  const candidates = given === "" ? ["", wrapped] : [`${wrapped}${given}/`, `${given}/`];
  const root = candidates.find((prefix) => entries.some((entry) => entry.name === `${prefix}sylo.json`));
  if (root === undefined) {
    throw new ZipProblem(32, "no sylo.json at the bundle root");
  }
  const chosen = entries.filter((entry) => entry.name.startsWith(root) && LAYOUT.some((pattern) => pattern.test(entry.name.slice(root.length))));
  if (chosen.length > MAX_ENTRIES) {
    throw new ZipProblem(2, `${chosen.length} files in the layout, at most ${MAX_ENTRIES}`);
  }
  if (chosen.reduce((sum, entry) => sum + entry.size, 0) > MAX_INFLATED) {
    throw new ZipProblem(3, `the files inflate to more than ${MAX_INFLATED} bytes`);
  }
  const budget = { remaining: MAX_INFLATED };
  const files: Record<string, Uint8Array> = {};
  for (const entry of chosen) {
    files[entry.name.slice(root.length)] = await readEntry(data, entry, budget);
  }
  return files;
}

const TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc = (TABLE[(crc ^ byte) & 0xff] as number) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new platform.CompressionStream("deflate-raw");
  const writer = stream.writable.getWriter();
  const reader = stream.readable.getReader();
  const done = (async () => {
    await writer.write(data);
    await writer.close();
  })();
  const chunks: Uint8Array[] = [];
  for (let next = await reader.read(); !next.done && next.value !== undefined; next = await reader.read()) {
    chunks.push(next.value);
  }
  await done;
  const out = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

/** Writes a zip of the files (deflated unless `stored`), for exporting a bundle as a `.sylo` file and for tests. */
export async function writeZip(files: Readonly<Record<string, Uint8Array>>, options: { stored?: boolean } = {}): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  const directory: Uint8Array[] = [];
  let offset = 0;
  const encoder = new TextEncoder();
  for (const [name, bytes] of Object.entries(files)) {
    const nameBytes = encoder.encode(name);
    const body = options.stored === true ? bytes : await deflateRaw(bytes);
    const method = options.stored === true ? 0 : 8;
    const local = new Uint8Array(30 + nameBytes.length);
    const lv = view(local);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, method, true);
    lv.setUint32(14, crc32(bytes), true);
    lv.setUint32(18, body.length, true);
    lv.setUint32(22, bytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    const central = new Uint8Array(46 + nameBytes.length);
    const cv = view(central);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, method, true);
    cv.setUint32(16, crc32(bytes), true);
    cv.setUint32(20, body.length, true);
    cv.setUint32(24, bytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);
    parts.push(local, body);
    directory.push(central);
    offset += local.length + body.length;
  }
  const dirSize = directory.reduce((sum, part) => sum + part.length, 0);
  const end = new Uint8Array(22);
  const ev = view(end);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, directory.length, true);
  ev.setUint16(10, directory.length, true);
  ev.setUint32(12, dirSize, true);
  ev.setUint32(16, offset, true);
  const all = [...parts, ...directory, end];
  const out = new Uint8Array(all.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of all) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
