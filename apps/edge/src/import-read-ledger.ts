// The read ledger of a deep import (`ReadLedger` in `@sylo/loop/sources`): which messages of a history this store's imports have already read, so a second import
// of the same words (a repeat, or an export that overlaps an earlier one) sends none of them to the model again.
//
// A message is known by its digest: the first 16 bytes of SHA-256 over `sylo/import-read/v1`, the time it was said and its words as the body carries them (the
// conversation's number and the reply are left out: conversation numbers are per export). The digests of each batch a source read are one row of `import_read`
// (source, seq), sealed in the sealed store under the local-only kind `import-read` (never sent to the outbox, like a staged import part), and plain beside it in
// the test store. Nothing is in the clear but the source id and the row's number. `import_known` is content-free: the line numbers (from 0) that were known when
// an import began, as runs, so a re-index of its body after an eviction skips exactly the same lines whatever happens to other sources meanwhile.
//
// Beside each import's runs, `import_known` also holds, content-free as well, which import's rows held which of those lines: rows whose source is the import's id, a `~`
// and the holder's id (a source id never holds a `~`), with the lines that holder held as runs. They answer "which import did a line that was known rest on", so
// forgetting an import can say how many lines a later import counted as known are held by no kept import now (`rested`). They are rows of the table that is there: a
// table or a column added to a Sylo's storage raises its layout version (package.ts), and this is bookkeeping of the same kind. An import begun before them has none.
//
// Looking a body up opens every row of every other source once and checks each of its digests against the body's own (held sorted in memory, sixteen bytes a
// line); nothing is held of the rows after, and no digest is logged.

import { type KnownFrom, type KnownGone, type KnownRange, READ_DIGEST_BYTES, type ReadKnown, type ReadLedger } from "@sylo/loop/sources";
import { blob, buffer, integer, string } from "./sql-values.ts";

const DOMAIN = "sylo/import-read/v1";
const HELD_SEPARATOR = "~";
const CHUNK = 512;

/** What a ledger needs of how its rows are kept: sealed with the store's keys, or as they are in the test store. */
export interface ReadCodec {
  /** Throws without keys. */
  need(): void;
  pack(source: string, seq: number, digests: Uint8Array): ArrayBuffer;
  unpack(source: string, seq: number, stored: SqlStorageValue | undefined): Uint8Array;
}

/** The plain store's rows: the packed digests as they are. */
export const plainReadCodec: ReadCodec = Object.freeze({
  need: () => undefined,
  pack: (_source: string, _seq: number, digests: Uint8Array) => buffer(digests),
  unpack: (_source: string, _seq: number, stored: SqlStorageValue | undefined) => blob(stored),
});

/** The packed digests of `lines`, `READ_DIGEST_BYTES` each, in order. */
export async function digestsOf(lines: readonly { readonly at: number; readonly t: string }[]): Promise<Uint8Array> {
  const packed = new Uint8Array(lines.length * READ_DIGEST_BYTES);
  const encoder = new TextEncoder();
  for (let from = 0; from < lines.length; from += CHUNK) {
    const batch = lines.slice(from, from + CHUNK);
    const hashes = await Promise.all(batch.map((line) => crypto.subtle.digest("SHA-256", encoder.encode(`${DOMAIN}\n${line.at}\n${line.t}`))));
    for (const [each, hash] of hashes.entries()) {
      packed.set(new Uint8Array(hash, 0, READ_DIGEST_BYTES), (from + each) * READ_DIGEST_BYTES);
    }
  }
  return packed;
}

/** The line numbers of `flags` (1 where known) as runs. */
export function rangesOf(flags: Uint8Array): KnownRange[] {
  const ranges: KnownRange[] = [];
  let start = -1;
  for (let line = 0; line <= flags.length; line += 1) {
    const set = line < flags.length && flags[line] === 1;
    if (set && start < 0) {
      start = line;
    } else if (!set && start >= 0) {
      ranges.push({ start, count: line - start });
      start = -1;
    }
  }
  return ranges;
}

/** 1 for each of `lines` lines that `ranges` hold. */
export function flagsOf(lines: number, ranges: readonly KnownRange[]): Uint8Array {
  const flags = new Uint8Array(lines);
  for (const range of ranges) {
    flags.fill(1, Math.min(range.start, lines), Math.min(range.start + range.count, lines));
  }
  return flags;
}

/** A body's digests held sorted, so a stored digest is found among them without a map of strings. */
class DigestIndex {
  readonly #packed: Uint8Array;
  readonly #order: Uint32Array;

  constructor(packed: Uint8Array) {
    this.#packed = packed;
    this.#order = Uint32Array.from({ length: packed.length / READ_DIGEST_BYTES }, (_, line) => line);
    this.#order.sort((a, b) => this.#compare(a * READ_DIGEST_BYTES, this.#packed, b * READ_DIGEST_BYTES) || a - b);
  }

  #compare(at: number, other: Uint8Array, from: number): number {
    for (let byte = 0; byte < READ_DIGEST_BYTES; byte += 1) {
      const difference = (this.#packed[at + byte] ?? 0) - (other[from + byte] ?? 0);
      if (difference !== 0) {
        return difference;
      }
    }
    return 0;
  }

  /** The lines whose digest is the one at `from` in `other`. */
  find(other: Uint8Array, from: number): number[] {
    let [low, high] = [0, this.#order.length];
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.#compare((this.#order[middle] ?? 0) * READ_DIGEST_BYTES, other, from) < 0) {
        low = middle + 1;
      } else {
        high = middle;
      }
    }
    const lines: number[] = [];
    for (let at = low; at < this.#order.length; at += 1) {
      const line = this.#order[at] ?? 0;
      if (this.#compare(line * READ_DIGEST_BYTES, other, from) !== 0) {
        break;
      }
      lines.push(line);
    }
    return lines;
  }
}

/** The id `import_known` holds the lines `holder` held of `importer`'s known lines under. */
function heldUnder(importer: string, holder: string): string {
  return `${importer}${HELD_SEPARATOR}${holder}`;
}

/** The import and the holder of a row key `heldUnder` made, or undefined for a key that is an import's own. */
function heldBy(key: string): { readonly importer: string; readonly holder: string } | undefined {
  const at = key.indexOf(HELD_SEPARATOR);
  return at < 0 ? undefined : { importer: key.slice(0, at), holder: key.slice(at + 1) };
}

/** Marks in `flags` (and in `held`, the lines this row's source holds) the lines of the body that `packed` (a row's digests) holds; whether it marked any. */
function markFound(index: DigestIndex, packed: Uint8Array, flags: Uint8Array, held: Uint8Array): boolean {
  let matched = false;
  for (let each = 0; each + READ_DIGEST_BYTES <= packed.length; each += READ_DIGEST_BYTES) {
    for (const line of index.find(packed, each)) {
      flags[line] = 1;
      held[line] = 1;
      matched = true;
    }
  }
  return matched;
}

/** How many lines `ranges` hold between them, however they overlap. */
function linesIn(ranges: readonly KnownRange[]): number {
  let total = 0;
  let reached = -1;
  for (const range of [...ranges].sort((a, b) => a.start - b.start)) {
    const end = range.start + range.count;
    total += Math.max(0, end - Math.max(range.start, reached));
    reached = Math.max(reached, end);
  }
  return total;
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS import_read (
    source TEXT NOT NULL,
    seq INTEGER NOT NULL,
    sealed BLOB NOT NULL,
    PRIMARY KEY (source, seq)
  );
  CREATE TABLE IF NOT EXISTS import_known (
    source TEXT NOT NULL,
    start INTEGER NOT NULL,
    count INTEGER NOT NULL,
    PRIMARY KEY (source, start)
  );
`;

const FORGOTTEN_KEY = "sourcesForgotten";

/**
 * The ids of the sources that are forgotten imports, kept in the storage's key-value beside the table. A store counts its sources for the room it has and pays no
 * attention to a tombstone, and reads the count without keys, so it cannot open the records to tell: a source's tombstone is stored deleted and says in its seal that it
 * was forgotten, and this says it in the clear (ids alone). An id that names no row is harmless, and a store that finds a tombstone it lacks here adds it.
 */
export class ForgottenImports {
  readonly #kv: SyncKvStorage;

  constructor(kv: SyncKvStorage) {
    this.#kv = kv;
  }

  ids(): Set<string> {
    const kept: unknown = this.#kv.get(FORGOTTEN_KEY);
    return new Set(Array.isArray(kept) ? kept.filter((each): each is string => typeof each === "string") : []);
  }

  add(id: string): void {
    const ids = this.ids();
    if (!ids.has(id)) {
      this.#kv.put(FORGOTTEN_KEY, [...ids, id]);
    }
  }

  remove(id: string): void {
    const ids = this.ids();
    if (ids.delete(id)) {
      if (ids.size === 0) {
        this.#kv.delete(FORGOTTEN_KEY);
      } else {
        this.#kv.put(FORGOTTEN_KEY, [...ids]);
      }
    }
  }
}

/** The ledger on a store's SQL. The `sources` table of the same storage gives each row's time. */
export class SqlReadLedger implements ReadLedger {
  readonly #sql: SqlStorage;
  readonly #codec: ReadCodec;

  constructor(sql: SqlStorage, codec: ReadCodec) {
    this.#sql = sql;
    this.#codec = codec;
    sql.exec(SCHEMA);
  }

  known(source: string, digests: Uint8Array): ReadKnown {
    this.#codec.need();
    const flags = new Uint8Array(digests.length / READ_DIGEST_BYTES);
    const holders = new Map<string, Uint8Array>();
    let at: number | undefined;
    if (flags.length > 0) {
      const index = new DigestIndex(digests);
      const rows = this.#sql.exec(
        "SELECT r.source AS source, r.seq AS seq, r.sealed AS sealed, s.at AS at FROM import_read r JOIN sources s ON s.id = r.source WHERE r.source <> ?",
        source,
      );
      for (const row of rows) {
        const holder = string(row.source);
        const held = holders.get(holder) ?? new Uint8Array(flags.length);
        holders.set(holder, held);
        const packed = this.#codec.unpack(holder, integer(row.seq), row.sealed);
        if (markFound(index, packed, flags, held)) {
          at = Math.min(at ?? Number.POSITIVE_INFINITY, integer(row.at));
        }
      }
    }
    const ranges = rangesOf(flags);
    const from = [...holders.entries()]
      .sort(([one], [other]) => byId(one, other))
      .map(([holder, held]) => ({ source: holder, ranges: rangesOf(held) }))
      .filter((each) => each.ranges.length > 0);
    return { ranges, known: ranges.reduce((sum, range) => sum + range.count, 0), at, from };
  }

  keep(source: string, ranges: readonly KnownRange[], from: readonly KnownFrom[] = []): void {
    this.#dropKnown(source);
    for (const range of ranges) {
      this.#sql.exec("INSERT INTO import_known (source, start, count) VALUES (?, ?, ?)", source, range.start, range.count);
    }
    for (const each of from) {
      for (const range of each.ranges) {
        this.#sql.exec("INSERT INTO import_known (source, start, count) VALUES (?, ?, ?)", heldUnder(source, each.source), range.start, range.count);
      }
    }
  }

  rested(forgotten: string, kept: (source: string) => boolean): readonly KnownGone[] {
    const importers = new Set<string>();
    for (const row of this.#sql.exec("SELECT DISTINCT source FROM import_known WHERE instr(source, ?) > 0", HELD_SEPARATOR).toArray()) {
      const held = heldBy(string(row.source));
      if (held?.holder === forgotten) {
        importers.add(held.importer);
      }
    }
    const answers: KnownGone[] = [];
    for (const importer of [...importers].sort()) {
      // A forgotten import's own rows are gone, and it is told of nothing.
      if (!kept(importer)) {
        continue;
      }
      const all: KnownRange[] = [];
      const held: KnownRange[] = [];
      for (const row of this.#sql
        .exec("SELECT source, start, count FROM import_known WHERE source >= ? AND source < ?", `${importer}${HELD_SEPARATOR}`, `${importer}\u007f`)
        .toArray()) {
        const under = heldBy(string(row.source));
        if (under?.importer !== importer) {
          continue;
        }
        const range = { start: integer(row.start), count: integer(row.count) };
        all.push(range);
        if (kept(under.holder)) {
          held.push(range);
        }
      }
      answers.push({ source: importer, gone: linesIn(all) - linesIn(held) });
    }
    return answers;
  }

  ranges(source: string): readonly KnownRange[] {
    return this.#sql
      .exec("SELECT start, count FROM import_known WHERE source = ? ORDER BY start", source)
      .toArray()
      .map((row) => ({ start: integer(row.start), count: integer(row.count) }));
  }

  add(source: string, seq: number, digests: Uint8Array): void {
    if (digests.length === 0) {
      return;
    }
    this.#codec.need();
    this.#sql.exec("INSERT OR REPLACE INTO import_read (source, seq, sealed) VALUES (?, ?, ?)", source, seq, this.#codec.pack(source, seq, digests));
  }

  /** What `source` read goes: it is forgotten, and read again next time. Inside the caller's step. */
  forget(source: string): void {
    this.#sql.exec("DELETE FROM import_read WHERE source = ?", source);
    this.#dropKnown(source);
  }

  /** The runs `source` kept, and the ones kept for it by holder. */
  #dropKnown(source: string): void {
    this.#sql.exec("DELETE FROM import_known WHERE source = ? OR (source >= ? AND source < ?)", source, `${source}${HELD_SEPARATOR}`, `${source}\u007f`);
  }

  /** The words of `source` are deleted: what it read stays read, and only the lines it skipped, which nothing will resume, go. */
  unresume(source: string): void {
    this.#sql.exec("DELETE FROM import_known WHERE source = ?", source);
  }
}

/** Ids in code-unit order, the order every list of holders is made in. */
function byId(one: string, other: string): number {
  if (one === other) {
    return 0;
  }
  return one < other ? -1 : 1;
}
