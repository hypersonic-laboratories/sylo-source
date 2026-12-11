// The Journal's items and period summaries in the sealed store (client protocol, rules 1046 to 1050): a record of `core` for each item
// (`<store>-i<seq>`, a new version each time a later burst of its unit updates it) and one for each period's summary (`<store>-p<random>`, a new
// version each time it is made again; the record id says nothing of its period), both sent to the backend through the outbox. In the clear beside
// an item: its sequence number, the day, when it was made and last changed, its thread and the coarse group it came from, all content-free; its
// unit, its words and its source are sealed with the rest. In the clear beside a period: its kind, its key, when it was made and whether an item
// came after. Everything is sealed to `core` with a key held: items are written only while keys are, as the model that makes them needs them.
// Plaintext is padded.
import type {
  Cause,
  ItemAdded,
  ItemBatchOptions,
  ItemOp,
  ItemOpResult,
  ItemPage,
  ItemRead,
  ItemScope,
  ItemWindow,
  ItemWords,
  JournalItem,
  JournalItemStore,
  NewItem,
  PeriodLine,
  PeriodRecord,
  Rebuild,
  Withdrawn,
} from "@sylo/loop/journal-items-store";
import {
  countKeyOfSource,
  dayCountsOf,
  hullOf,
  MAX_ITEM_FROM,
  MAX_ITEM_FROM_KEY,
  MAX_ITEM_READS,
  mergeReads,
  RUN_OF_ROW,
  RUN_ROW,
  readsMessage,
  STALE,
  threadsOf,
  utcDayWindow,
} from "@sylo/loop/journal-items-store";
import { isJournalThread, retentionCutoff } from "@sylo/loop/journal-store";
import {
  type DayCount,
  ITEM_ID,
  isLine,
  isPeriodKey,
  itemId,
  itemStates,
  journalItemSchema,
  MAX_DAY_ITEMS,
  MAX_ITEM_ASK,
  MAX_ITEM_DONE,
  MAX_ITEM_LABEL,
  type PeriodKind,
  periodKinds,
  periodSummarySchema,
} from "@sylo/protocol/client/journal-items";
import { readStoredSource, readWorkSource, type WorkSource } from "@sylo/protocol/client/work-source";
import { periodRowId } from "./journal-index-ids.ts";
import { chatKey } from "./journal-items-record.ts";
import { keysCovering, spanOf } from "./journal-span.ts";
import type { Log } from "./log.ts";
import type { RecordContext, Sealer } from "./sealed-store.ts";
import { blob, buffer, integer, string } from "./sql-values.ts";

/** The kinds of a sealed item and a sealed period record: fixed words, never content (backend API spec, rule 30). */
export const JOURNAL_ITEM_KIND = "journal-item";
export const JOURNAL_PERIOD_KIND = "journal-period";

/** The two tables this store writes, for the checks that read all of the object's storage. */
export const JOURNAL_ITEM_TABLES = ["journal_items", "journal_periods"] as const;

export const JOURNAL_ITEMS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS journal_items (
    seq INTEGER PRIMARY KEY,
    day TEXT NOT NULL,
    at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    thread TEXT,
    grp TEXT NOT NULL,
    record TEXT NOT NULL UNIQUE,
    version INTEGER NOT NULL,
    sealed BLOB NOT NULL,
    scope TEXT,
    lo INTEGER,
    hi INTEGER,
    from_at INTEGER,
    to_at INTEGER
  );
  CREATE INDEX IF NOT EXISTS journal_items_by_day ON journal_items (day, seq);
  CREATE TABLE IF NOT EXISTS journal_periods (
    kind TEXT NOT NULL CHECK (kind IN ('day', 'week', 'month', 'year')),
    key TEXT NOT NULL,
    at INTEGER NOT NULL,
    stale INTEGER NOT NULL CHECK (stale IN (0, 1)),
    record TEXT NOT NULL UNIQUE,
    version INTEGER NOT NULL,
    sealed BLOB NOT NULL,
    PRIMARY KEY (kind, key)
  );
`;

/** What this store needs of the sealed store's shared part. */
export interface ItemRecords {
  readonly storage: DurableObjectStorage;
  readonly sql: SqlStorage;
  readonly sealer: Sealer;
  readonly storeId: string;
  recordId(local: string | number): string;
  /** Throws, as the sealed store does, when no key is held. */
  needKey(): void;
  openJson(ctx: RecordContext, envelope: SqlStorageValue | Uint8Array | undefined): Record<string, unknown>;
  /** Queues the delete of the record `ctx` names, which the backend holds at `ctx.version` as far as this store knows. */
  takeBack(ctx: RecordContext): void;
  readonly log: Log;
}

type Row = Record<string, SqlStorageValue>;

/** An item's plaintext is padded to a whole number of this many bytes, a period's to a whole number of the second: lengths show less. */
const ITEM_PAD = 1024;
const PERIOD_PAD = 2048;
/** A restored store's next item number starts this far above the highest restored, so a record deleted at the backend is not met again. */
const SEQ_MARGIN = 100;
const SEQ_KEY = "journalItemSeq";
const UNIT = /^[\x21-\x7e]{1,200}$/u;
/** The columns a withdrawal reads of a row: the clear ones that say what it rests on, and what opens it. */
const ROW_COLUMNS = "seq, day, at, updated_at, thread, scope, lo, hi, to_at, record, version, sealed";
const encoder = new TextEncoder();

export function journalItemContext(record: string, version: number): RecordContext {
  return { use: "record", scope: "core", kind: JOURNAL_ITEM_KIND, id: record, version };
}

export function journalPeriodContext(record: string, version: number): RecordContext {
  return { use: "record", scope: "core", kind: JOURNAL_PERIOD_KIND, id: record, version };
}

function paddedJson(value: unknown, step: number): Uint8Array {
  const json = encoder.encode(JSON.stringify(value));
  const padded = new Uint8Array(Math.max(1, Math.ceil(json.length / step)) * step).fill(0x20);
  padded.set(json);
  return padded;
}

function randomId(): string {
  return [...crypto.getRandomValues(new Uint8Array(8))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

function wantsKey(error: unknown): boolean {
  return error instanceof Error && (error.name === "SealedStoreLocked" || (error as { readonly code?: unknown }).code === "wrong_recipient");
}

/** An item a history read from the backend holds, with the record, version and envelope it was read from. */
export interface RestoredItem {
  readonly seq: number;
  readonly record: string;
  readonly version: number;
  readonly envelope: Uint8Array;
  readonly day: string;
  readonly at: number;
  readonly updatedAt: number;
  /** The count key (`countKeyOfSource`): the item's group, with a hub app's id after `app:`. */
  readonly group: string;
  /** Every side thread the item rests on (its own and its reads'), which an erasure of any of them takes the item with. */
  readonly threads?: readonly string[];
  /** What the item rests on, from its payload (`provenanceColumns`): absent for an item written before provenance, classified once after (`classify`). */
  readonly scope?: ColumnScope;
  readonly lo?: number;
  readonly hi?: number;
  readonly fromAt?: number;
  readonly toAt?: number;
}

/** A period's summary a history read from the backend holds. */
export interface RestoredPeriod {
  readonly kind: PeriodKind;
  readonly key: string;
  readonly record: string;
  readonly version: number;
  readonly envelope: Uint8Array;
  readonly at: number;
}

/** What a retry of a refused change does for a record of either kind, and how a thread's erasure and retention take them. */
export interface ItemResettler {
  resettle(record: string, held: number, how: { readonly apart: boolean; readonly ended: boolean }, kind?: string): boolean;
}

export class SealedJournalItems implements JournalItemStore, ItemResettler {
  readonly #records: ItemRecords;

  constructor(records: ItemRecords) {
    this.#records = records;
  }

  async add(item: NewItem): Promise<ItemAdded> {
    const prepared = prepared1(item);
    this.#records.needKey();
    return this.#records.storage.transactionSync(() => this.#addNow(item, prepared));
  }

  async batch(ops: readonly ItemOp[], options: ItemBatchOptions = {}): Promise<readonly ItemOpResult[] | undefined | typeof STALE> {
    const made = preparedOps(ops);
    this.#records.needKey();
    return this.#records.storage.transactionSync((): readonly ItemOpResult[] | undefined | typeof STALE => {
      if (options.epoch !== undefined && epochOf(this.#records.storage) !== options.epoch) {
        return STALE;
      }
      if (options.all === true && !opsFit(this.#records.sql, made)) {
        return undefined;
      }
      return made.map((op) => this.#opNow(op));
    });
  }

  // One change of a batch, in the caller's transaction.
  #opNow(op: PreparedOp): ItemOpResult {
    if (op.op === "add") {
      return { op: "add", added: this.#addNow(op.item, op.checked) };
    }
    if (op.op === "update") {
      return { op: "update", item: this.#updateNow(op.id, op.words, op.at, op.reads) };
    }
    if (op.op === "remove") {
      return { op: "remove", gone: this.#removeNow(op.seqs) };
    }
    this.#setPeriodNow(op.record, op.coveredThrough);
    return { op: "period" };
  }

  // In the caller's transaction.
  #addNow(item: NewItem, prepared: Prepared1): ItemAdded {
    const { words, source, extras, threads } = prepared;
    const { sql, sealer } = this.#records;
    // Work that ends after any thread it rests on was erased writes nothing: the erasure took the thread's items and is not undone by a late one.
    if (threads.some((thread) => sql.exec("SELECT 1 FROM erasures WHERE thread = ? LIMIT 1", thread).toArray().length > 0)) {
      return { outcome: "full" };
    }
    if (integer(sql.exec("SELECT count(*) AS held FROM journal_items WHERE day = ?", item.day).one().held) >= MAX_DAY_ITEMS) {
      return { outcome: "full" };
    }
    const seq = this.#nextSeq();
    const record = this.#records.recordId(`i${seq}`);
    const ctx = journalItemContext(record, 1);
    const made: JournalItem = {
      id: itemId(seq),
      unit: item.unit,
      day: item.day,
      at: item.at,
      updatedAt: item.at,
      ...words,
      ...(source === undefined ? {} : { source }),
      ...extras,
      scope: prepared.scope,
      ...(threads.length === 0 ? {} : { threads }),
      ...(prepared.window === undefined ? {} : { window: prepared.window }),
    };
    const sealed = sealer.seal(ctx, paddedJson(itemPayload(made, threads[0], this.#records.storeId), ITEM_PAD));
    const columns = provenanceColumns(made);
    sql.exec(
      "INSERT INTO journal_items (seq, day, at, updated_at, thread, grp, record, version, sealed, scope, lo, hi, from_at, to_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?)",
      seq,
      item.day,
      item.at,
      item.at,
      threadColumn(threads),
      countKeyOfSource(source),
      record,
      buffer(sealed),
      columns.scope,
      columns.lo,
      columns.hi,
      columns.fromAt,
      columns.toAt,
    );
    this.#put(ctx, sealed, false);
    this.#stale(item.day);
    return { outcome: "written", item: made };
  }

  async update(id: string, next: ItemWords, at: number, reads?: readonly ItemRead[]): Promise<JournalItem | undefined> {
    const words = checkedUpdate(id, next, at, reads);
    this.#records.needKey();
    return this.#records.storage.transactionSync(() => this.#updateNow(id, words, at, reads));
  }

  // In the caller's transaction.
  #updateNow(id: string, words: ReturnType<typeof checkedWords>, at: number, reads: readonly ItemRead[] | undefined): JournalItem | undefined {
    const { sql, sealer } = this.#records;
    const row = sql.exec("SELECT seq, day, at, updated_at, thread, record, version, sealed FROM journal_items WHERE seq = ?", Number(id.slice(1))).toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    const held = this.#item(row);
    if (held === undefined) {
      return undefined;
    }
    const grown = grownProvenance(held, row.thread, reads);
    const window = grownWindow(held, at);
    const made: JournalItem = {
      id: held.id,
      unit: held.unit,
      day: held.day,
      at: held.at,
      updatedAt: Math.max(at, held.updatedAt),
      ...words,
      ...(held.source === undefined ? {} : { source: held.source }),
      ...(held.from === undefined ? {} : { from: held.from }),
      ...(held.keep === undefined ? {} : { keep: held.keep }),
      ...(held.clean === undefined ? {} : { clean: held.clean }),
      ...(grown.reads.length === 0 ? {} : { reads: grown.reads }),
      ...(held.scope === undefined ? {} : { scope: held.scope }),
      ...(grown.threads.length === 0 ? {} : { threads: grown.threads }),
      ...(window === undefined ? {} : { window }),
    };
    const record = string(row.record);
    const place = this.#nextVersion(JOURNAL_ITEM_KIND, record, integer(row.version));
    const ctx = journalItemContext(record, place.version);
    const sealed = sealer.seal(ctx, paddedJson(itemPayload(made, grown.threads[0], this.#records.storeId), ITEM_PAD));
    const columns = provenanceColumns(made);
    sql.exec(
      "UPDATE journal_items SET updated_at = ?, thread = ?, lo = ?, hi = ?, to_at = ?, version = ?, sealed = ? WHERE seq = ?",
      made.updatedAt,
      threadColumn(grown.threads),
      held.scope === undefined ? null : columns.lo,
      held.scope === undefined ? null : columns.hi,
      columns.toAt,
      ctx.version,
      buffer(sealed),
      integer(row.seq),
    );
    this.#put(ctx, sealed, place.apart);
    this.#stale(made.day);
    return made;
  }

  async get(id: string): Promise<JournalItem | undefined> {
    this.#records.needKey();
    if (!ITEM_ID.test(id)) {
      return undefined;
    }
    const row = this.#records.sql
      .exec("SELECT seq, day, at, updated_at, record, version, sealed FROM journal_items WHERE seq = ?", Number(id.slice(1)))
      .toArray()[0];
    return row === undefined ? undefined : this.#item(row);
  }

  async forDay(day: string, after?: number, limit: number = MAX_DAY_ITEMS): Promise<ItemPage> {
    this.#records.needKey();
    const wanted = Math.max(1, Math.min(limit, MAX_DAY_ITEMS));
    const rows = this.#records.sql
      .exec(
        "SELECT seq, day, at, updated_at, record, version, sealed FROM journal_items WHERE day = ? AND seq > ? ORDER BY seq LIMIT ?",
        day,
        after ?? 0,
        wanted + 1,
      )
      .toArray();
    return { items: rows.slice(0, wanted).flatMap((row) => this.#item(row) ?? []), more: rows.length > wanted };
  }

  async counts(from: string, to: string): Promise<readonly DayCount[]> {
    const rows = this.#records.sql
      .exec("SELECT day, grp, count(*) AS held FROM journal_items WHERE day >= ? AND day <= ? GROUP BY day, grp ORDER BY day", from, to)
      .toArray();
    return dayCountsOf(rows.map((row) => ({ day: string(row.day), key: row.grp, held: integer(row.held) })));
  }

  async newestChange(from: string, to: string): Promise<number | undefined> {
    const row = this.#records.sql.exec("SELECT max(updated_at) AS newest FROM journal_items WHERE day >= ? AND day <= ?", from, to).one();
    return row.newest === null ? undefined : integer(row.newest);
  }

  async period(kind: PeriodKind, key: string): Promise<PeriodRecord | undefined> {
    this.#records.needKey();
    const row = this.#records.sql.exec("SELECT kind, key, at, record, version, sealed FROM journal_periods WHERE kind = ? AND key = ?", kind, key).toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    try {
      const payload = this.#records.openJson(journalPeriodContext(string(row.record), integer(row.version)), row.sealed);
      const period = readPeriod(payload, kind, key, integer(row.at));
      if (period !== undefined) {
        return period;
      }
    } catch (error) {
      if (wantsKey(error)) {
        throw error;
      }
    }
    this.#records.log("journal.unread", { what: "period" });
    return undefined;
  }

  async setPeriod(given: PeriodRecord, coveredThrough: number): Promise<void> {
    const record = checkedPeriod(given, coveredThrough);
    this.#records.needKey();
    this.#records.storage.transactionSync(() => this.#setPeriodNow(record, coveredThrough));
  }

  // In the caller's transaction.
  #setPeriodNow(record: PeriodRecord, coveredThrough: number): void {
    const { sql, sealer } = this.#records;
    const span = spanOf(record.kind, record.key);
    const newest = sql.exec("SELECT max(updated_at) AS newest FROM journal_items WHERE day >= ? AND day <= ?", span.from, span.to).one().newest;
    const stale = typeof newest === "number" && newest > coveredThrough ? 1 : 0;
    const row = sql.exec("SELECT record, version FROM journal_periods WHERE kind = ? AND key = ?", record.kind, record.key).toArray()[0];
    const id = row === undefined ? this.#records.recordId(`p${randomId()}`) : string(row.record);
    const place = this.#nextVersion(JOURNAL_PERIOD_KIND, id, row === undefined ? undefined : integer(row.version));
    const ctx = journalPeriodContext(id, place.version);
    const sealed = sealer.seal(ctx, paddedJson(periodPayload(record, this.#records.storeId), PERIOD_PAD));
    sql.exec(
      "INSERT OR REPLACE INTO journal_periods (kind, key, at, stale, record, version, sealed) VALUES (?, ?, ?, ?, ?, ?, ?)",
      record.kind,
      record.key,
      record.at,
      stale,
      id,
      ctx.version,
      buffer(sealed),
    );
    this.#put(ctx, sealed, place.apart);
  }

  async periodLines(kind: PeriodKind, from: string, to: string): Promise<readonly PeriodLine[]> {
    return this.#records.sql
      .exec("SELECT kind, key, at, stale FROM journal_periods WHERE kind = ? AND key >= ? AND key <= ? ORDER BY key", kind, from, to)
      .toArray()
      .map(lineOf);
  }

  async markStale(day: string): Promise<readonly PeriodLine[]> {
    return this.#records.storage.transactionSync(() => this.#stale(day));
  }

  async remove(ids: readonly string[]): Promise<number> {
    const seqs = seqsOf(ids);
    return this.#records.storage.transactionSync(() => this.#removeNow(seqs));
  }

  // In the caller's transaction.
  #removeNow(seqs: readonly number[]): number {
    const { sql } = this.#records;
    const days = new Set<string>();
    let gone = 0;
    for (const seq of seqs) {
      const row = sql.exec("DELETE FROM journal_items WHERE seq = ? RETURNING day, record, version", seq).toArray()[0];
      if (row === undefined) {
        continue;
      }
      gone += 1;
      days.add(string(row.day));
      sql.exec("DELETE FROM memory_journal WHERE id = ?", seq);
      // A put already in a changeset goes out as it was and the delete follows it; one still waiting unsent never goes.
      sql.exec("DELETE FROM outbox WHERE scope = 'core' AND kind = ? AND record = ? AND batch IS NULL", JOURNAL_ITEM_KIND, string(row.record));
      this.#records.takeBack(journalItemContext(string(row.record), integer(row.version)));
    }
    for (const day of days) {
      this.#stale(day);
    }
    return gone;
  }

  async withdraw(cause: Cause): Promise<Withdrawn> {
    return this.#records.storage.transactionSync(() => this.withdrawNow(cause, new Set(), false));
  }

  async epoch(): Promise<number> {
    return epochOf(this.#records.storage);
  }

  async rebuilds(): Promise<readonly Rebuild[]> {
    return rebuildsOf(this.#records.storage);
  }

  async settleRebuilds(done: readonly Rebuild[], days: readonly string[]): Promise<void> {
    this.#records.storage.transactionSync(() => settledRebuilds(this.#records.storage, done, days));
  }

  async classify(): Promise<number> {
    this.#records.needKey();
    return this.#records.storage.transactionSync(() => {
      const { sql } = this.#records;
      let classified = 0;
      for (const row of sql.exec("SELECT seq, day, at, updated_at, thread, record, version, sealed FROM journal_items WHERE scope IS NULL").toArray()) {
        const item = this.#item(row);
        const columns = item === undefined ? classifiedAs(undefined, string(row.day), row.thread) : classifiedAs(item, string(row.day), row.thread);
        sql.exec(
          "UPDATE journal_items SET scope = ?, lo = ?, hi = ?, from_at = ?, to_at = ? WHERE seq = ?",
          columns.scope,
          columns.lo,
          columns.hi,
          columns.fromAt,
          columns.toAt,
          integer(row.seq),
        );
        classified += 1;
      }
      return classified;
    });
  }

  async seqs(): Promise<readonly number[]> {
    return this.#records.sql
      .exec("SELECT seq FROM journal_items ORDER BY seq")
      .toArray()
      .map((row) => integer(row.seq));
  }

  async isEmpty(): Promise<boolean> {
    return this.#records.sql.exec("SELECT 1 FROM journal_items LIMIT 1").toArray().length === 0;
  }

  async prune(now: number): Promise<number> {
    const { sql, storage } = this.#records;
    const cutoff = retentionCutoff(now);
    return storage.transactionSync(() => {
      // A record whose put is in a changeset already made waits for the next pass: that body may be applied, and the delete would race it.
      const inFlight = (kind: string, record: string) =>
        `NOT EXISTS (SELECT 1 FROM outbox WHERE op = 'put' AND scope = 'core' AND kind = '${kind}' AND record = ${record} AND batch IS NOT NULL)`;
      const gone = sql
        .exec(`SELECT seq, record, version FROM journal_items WHERE day < ? AND ${inFlight(JOURNAL_ITEM_KIND, "journal_items.record")}`, cutoff)
        .toArray();
      for (const row of gone) {
        sql.exec("DELETE FROM journal_items WHERE seq = ?", integer(row.seq));
        sql.exec("DELETE FROM memory_journal WHERE id = ?", integer(row.seq));
        this.#forget(JOURNAL_ITEM_KIND, string(row.record), integer(row.version));
      }
      // A summary goes once the whole of its span is past the retention.
      const periods = sql
        .exec(`SELECT kind, key, record, version FROM journal_periods WHERE ${inFlight(JOURNAL_PERIOD_KIND, "journal_periods.record")}`)
        .toArray()
        .filter((row) => spanOf(periodKindOf(row.kind), string(row.key)).to < cutoff);
      for (const row of periods) {
        this.#dropPeriod(string(row.kind), string(row.key), string(row.record), integer(row.version));
      }
      return gone.length;
    });
  }

  /** Whether any item rests on `thread`. */
  holdsThread(thread: string): boolean {
    return this.#records.sql.exec("SELECT 1 FROM journal_items WHERE instr(',' || thread || ',', ?) > 0 LIMIT 1", `,${thread},`).toArray().length > 0;
  }

  /**
   * `withdraw` in the caller's transaction: a source of items goes (a conversation erased, a message deleted) and the items that rest on it go with it, the
   * summaries over their days, the work that remains owed as rebuild rows, and the epoch moves, all in the one step. Delete records are queued; `unloaded` gets the
   * changesets already made that carried a put of any of them. `always` moves the epoch though no item matched: the source's removal may have been read by a call in flight.
   */
  withdrawNow(cause: Cause, unloaded: Set<string>, always: boolean): Withdrawn {
    const { sql, storage } = this.#records;
    return withdrawal({
      sql,
      storage,
      cause,
      always,
      columns: ROW_COLUMNS,
      open: (row) => {
        try {
          return this.#item(row);
        } catch (error) {
          if (wantsKey(error)) {
            return LOCKED;
          }
          throw error;
        }
      },
      drop: (row) => this.#drop(row, unloaded),
      dropPeriods: (days) => this.#dropPeriodsOver(days, unloaded),
    });
  }

  async eraseOrphans(): Promise<{ readonly days: readonly string[] }> {
    this.#records.needKey();
    return this.#records.storage.transactionSync(() => {
      const { sql } = this.#records;
      const days = new Set<string>();
      for (const row of sql.exec("SELECT DISTINCT thread FROM erasures WHERE thread <> ''").toArray()) {
        const thread = string(row.thread);
        if (isJournalThread(thread)) {
          for (const day of this.withdrawNow({ kind: "thread", thread }, new Set(), false).days) {
            days.add(day);
          }
        }
      }
      return { days: [...days] };
    });
  }

  /**
   * Makes the backend hold an item's or a summary's record as this store does, after a refusal: when the backend holds `held` as the record's newest
   * version instead of what a change sent expected, or refused the change. A record this store keeps is sealed again, as it is, under the version after
   * `held`, and queued (set apart when `apart`); one it let go of is deleted there, unless nothing is left to delete (`ended`, or a record never written).
   * One that can't be opened stays as it was, apart. Runs in the caller's transaction; throws without a key, changing nothing.
   */
  resettle(record: string, held: number, how: { readonly apart: boolean; readonly ended: boolean }, kind?: string): boolean {
    const { sql, sealer } = this.#records;
    const [table, context] =
      kind === JOURNAL_PERIOD_KIND ? (["journal_periods", journalPeriodContext] as const) : (["journal_items", journalItemContext] as const);
    const wire = kind === JOURNAL_PERIOD_KIND ? JOURNAL_PERIOD_KIND : JOURNAL_ITEM_KIND;
    const changes = "scope = 'core' AND kind = ? AND record = ?";
    const row = sql.exec(`SELECT version, sealed FROM ${table} WHERE record = ?`, record).toArray()[0];
    if (row === undefined) {
      sql.exec(`DELETE FROM outbox WHERE ${changes}`, wire, record);
      if (held === 0 || how.ended) {
        return false;
      }
      this.#queue("delete", context(record, held + 1), undefined, how.apart);
      return true;
    }
    let kept: Uint8Array;
    try {
      // What is sealed is taken as it is, padding and all: the backend is to hold what this store holds.
      kept = sealer.open(context(record, integer(row.version)), blob(row.sealed));
    } catch (error) {
      if (wantsKey(error)) {
        throw error;
      }
      sql.exec(`DELETE FROM outbox WHERE ${changes} AND id < (SELECT max(id) FROM outbox WHERE ${changes})`, wire, record, wire, record);
      sql.exec(`UPDATE outbox SET batch = NULL, retaken = 0, apart = 1 WHERE ${changes}`, wire, record);
      this.#records.log("journal.unread", { what: kind === JOURNAL_PERIOD_KIND ? "period" : "item" });
      return true;
    }
    const ctx = context(record, held + 1);
    const sealed = sealer.seal(ctx, kept);
    sql.exec(`DELETE FROM outbox WHERE ${changes}`, wire, record);
    sql.exec(`UPDATE ${table} SET sealed = ?, version = ? WHERE record = ?`, buffer(sealed), ctx.version, record);
    this.#queue("put", ctx, sealed, how.apart);
    return true;
  }

  /**
   * Puts back what a history read from the backend holds, into the caller's step: each item and summary with the record, version and envelope it
   * was read from, which are the backend's already, so none goes to the outbox. New items carry on from above the highest restored.
   */
  readBack(items: readonly RestoredItem[], periods: readonly RestoredPeriod[], listed: number): void {
    const { sql, storage } = this.#records;
    let highest = Math.max(listed, 0);
    // Items written here before the history came back sit at numbers the restored ones hold: they move above every number the backend lists,
    // through the negatives so no two ever meet on the way.
    const written = sql.exec("SELECT coalesce(max(seq), 0) AS top FROM journal_items").one();
    if (integer(written.top) > 0 && (items.length > 0 || listed > 0)) {
      const above = Math.max(listed, ...items.map((item) => item.seq)) + SEQ_MARGIN;
      sql.exec("UPDATE journal_items SET seq = -seq");
      sql.exec("UPDATE journal_items SET seq = ? - seq", above);
      highest = Math.max(highest, above + integer(written.top));
    }
    for (const item of items) {
      highest = Math.max(highest, item.seq);
      this.#readBackItem(item);
    }
    for (const period of periods) {
      sql.exec(
        "INSERT OR IGNORE INTO journal_periods (kind, key, at, stale, record, version, sealed) VALUES (?, ?, ?, 0, ?, ?, ?)",
        period.kind,
        period.key,
        period.at,
        period.record,
        period.version,
        buffer(period.envelope),
      );
    }
    if (highest > 0) {
      const held = storage.kv.get(SEQ_KEY);
      storage.kv.put(SEQ_KEY, Math.max(typeof held === "number" ? held : 0, highest + SEQ_MARGIN));
    }
  }

  #readBackItem(item: RestoredItem): void {
    this.#records.sql.exec(
      "INSERT OR IGNORE INTO journal_items (seq, day, at, updated_at, thread, grp, record, version, sealed, scope, lo, hi, from_at, to_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      item.seq,
      item.day,
      item.at,
      item.updatedAt,
      item.threads === undefined || item.threads.length === 0 ? null : threadColumn(item.threads),
      item.group,
      item.record,
      item.version,
      buffer(item.envelope),
      item.scope ?? null,
      item.lo ?? null,
      item.hi ?? null,
      item.fromAt ?? null,
      item.toAt ?? null,
    );
  }

  // ---- inside

  /** The item a row holds, or none for one that doesn't read as the item its columns name (another's payload sealed under its record, or damage). */
  #item(row: Row): JournalItem | undefined {
    try {
      const payload = this.#records.openJson(journalItemContext(string(row.record), integer(row.version)), row.sealed);
      const item = readItem(payload, { seq: integer(row.seq), day: string(row.day), at: integer(row.at), updatedAt: integer(row.updated_at) });
      if (item !== undefined) {
        return item;
      }
    } catch (error) {
      if (wantsKey(error)) {
        throw error;
      }
    }
    this.#records.log("journal.unread", { what: "item" });
    return undefined;
  }

  /** Marks the summaries covering `day` stale, in the caller's transaction, and says which are kept. */
  #stale(day: string): PeriodLine[] {
    const lines: PeriodLine[] = [];
    for (const { kind, key } of keysCovering(day)) {
      const marked = this.#records.sql
        .exec("UPDATE journal_periods SET stale = 1 WHERE kind = ? AND key = ? RETURNING kind, key, at, stale", kind, key)
        .toArray();
      lines.push(...marked.map(lineOf));
    }
    return lines;
  }

  /** The version a record's next write takes: one still waiting unsent goes, and the new one takes its place; otherwise the version after. */
  #nextVersion(kind: string, record: string, version: number | undefined): { readonly version: number; readonly apart: boolean } {
    const waiting = this.#records.sql
      .exec("DELETE FROM outbox WHERE scope = 'core' AND kind = ? AND record = ? AND batch IS NULL RETURNING version, apart", kind, record)
      .toArray();
    if (waiting.length > 0) {
      return { version: Math.min(...waiting.map((change) => integer(change.version))), apart: waiting.some((change) => change.apart === 1) };
    }
    return { version: version === undefined ? 1 : version + 1, apart: false };
  }

  #put(ctx: RecordContext, sealed: Uint8Array, apart: boolean): void {
    this.#queue("put", ctx, sealed, apart);
  }

  #queue(op: "put" | "delete", ctx: RecordContext, envelope: Uint8Array | undefined, apart: boolean): void {
    this.#records.sql.exec(
      "INSERT INTO outbox (op, scope, kind, record, version, envelope, apart) VALUES (?, ?, ?, ?, ?, ?, ?)",
      op,
      ctx.scope,
      ctx.kind,
      ctx.id,
      ctx.version,
      buffer(envelope ?? new Uint8Array()),
      apart ? 1 : 0,
    );
  }

  /**
   * Lets go of a record in the caller's transaction (its row already gone): a put still waiting unsent goes, a put in a changeset already made goes
   * and its changeset is added to `unloaded`, and the record's delete is queued after the version this store gave it, which the backend corrects if
   * it holds another (`Outbox`).
   */
  #forget(kind: string, record: string, version: number, unloaded?: Set<string>): void {
    const { sql } = this.#records;
    const carried = sql
      .exec("DELETE FROM outbox WHERE op = 'put' AND scope = 'core' AND kind = ? AND record = ? AND batch IS NOT NULL RETURNING batch", kind, record)
      .toArray();
    for (const change of carried) {
      unloaded?.add(string(change.batch));
    }
    sql.exec("DELETE FROM outbox WHERE scope = 'core' AND kind = ? AND record = ? AND batch IS NULL", kind, record);
    this.#records.takeBack(kind === JOURNAL_PERIOD_KIND ? journalPeriodContext(record, version) : journalItemContext(record, version));
  }

  #dropPeriod(kind: string, key: string, record: string, version: number, unloaded?: Set<string>): void {
    this.#records.sql.exec("DELETE FROM journal_periods WHERE kind = ? AND key = ?", kind, key);
    this.#records.sql.exec("DELETE FROM memory_journal WHERE id = ?", periodRowId(periodKindOf(kind), key));
    this.#forget(JOURNAL_PERIOD_KIND, record, version, unloaded);
  }

  /** Deletes an item's row and lets go of its record, in the caller's transaction. */
  #drop(row: Row, unloaded: Set<string>): void {
    this.#records.sql.exec("DELETE FROM journal_items WHERE seq = ?", integer(row.seq));
    // What the memory index made of its words goes with it, as a deleted message's does.
    this.#records.sql.exec("DELETE FROM memory_journal WHERE id = ?", integer(row.seq));
    this.#forget(JOURNAL_ITEM_KIND, string(row.record), integer(row.version), unloaded);
  }

  /** Deletes the summaries covering `days`, in the caller's transaction. */
  #dropPeriodsOver(days: ReadonlySet<string>, unloaded: Set<string>): void {
    const { sql } = this.#records;
    for (const day of days) {
      for (const { kind, key } of keysCovering(day)) {
        const held = sql.exec("SELECT record, version FROM journal_periods WHERE kind = ? AND key = ?", kind, key).toArray()[0];
        if (held !== undefined) {
          this.#dropPeriod(kind, key, string(held.record), integer(held.version), unloaded);
        }
      }
    }
  }

  // Never given twice: the counter only goes up, and starts above any item the table holds.
  #nextSeq(): number {
    const { storage, sql } = this.#records;
    const held = storage.kv.get(SEQ_KEY);
    const latest = sql.exec("SELECT coalesce(max(seq), 0) AS seq FROM journal_items").one().seq;
    const seq = Math.max(typeof held === "number" ? held : 0, integer(latest)) + 1;
    storage.kv.put(SEQ_KEY, seq);
    return seq;
  }
}

/** Whether `value` is the unit keys a pass read an item from: up to `MAX_ITEM_FROM` strings of 1 to `MAX_ITEM_FROM_KEY` characters. */
export function isFrom(value: unknown): value is readonly string[] {
  return (
    Array.isArray(value) &&
    value.length <= MAX_ITEM_FROM &&
    value.every((key) => typeof key === "string" && key.length >= 1 && key.length <= MAX_ITEM_FROM_KEY && key.isWellFormed())
  );
}

/** The clear column of the threads an item rests on: ids of letters, digits, `_` and `-`, joined by commas, none when it rests on none. */
export function threadColumn(threads: readonly string[]): string | null {
  return threads.length === 0 ? null : threads.join(",");
}

/** The threads a clear column names. */
export function threadsIn(column: SqlStorageValue | undefined): string[] {
  return typeof column === "string" && column !== "" ? column.split(",").filter(isJournalThread) : [];
}

/** Whether `value` is the reads of an item: up to `MAX_ITEM_READS`, each a unit key with, for a conversation, its thread and the range of its messages. */
export function isReads(value: unknown): value is readonly ItemRead[] {
  return (
    Array.isArray(value) &&
    value.length <= MAX_ITEM_READS &&
    value.every((read: unknown) => {
      if (typeof read !== "object" || read === null || Array.isArray(read)) {
        return false;
      }
      const { unit, thread, lo, hi } = read as Record<string, unknown>;
      const range =
        (lo === undefined && hi === undefined) ||
        (Number.isSafeInteger(lo) && Number.isSafeInteger(hi) && (lo as number) >= 0 && (hi as number) >= (lo as number));
      return (
        typeof unit === "string" &&
        unit.length >= 1 &&
        unit.length <= MAX_ITEM_FROM_KEY &&
        unit.isWellFormed() &&
        (thread === undefined || (typeof thread === "string" && isJournalThread(thread))) &&
        range
      );
    })
  );
}

/** A new item checked, with what it rests on. */
export type Prepared1 = ReturnType<typeof checkedNewItem>;

/** A new item as the store keeps it, checked, with the side threads it rests on. */
export function prepared1(item: NewItem): Prepared1 {
  return checkedNewItem(item);
}

/** The words of an update checked, or a `TypeError` for an id, time or reads that are not an item's. */
export function checkedUpdate(id: string, next: ItemWords, at: number, reads: readonly ItemRead[] | undefined): ReturnType<typeof checkedWords> {
  const words = checkedWords(next);
  if (!ITEM_ID.test(id) || !Number.isSafeInteger(at) || at < 0 || (reads !== undefined && !isReads(reads))) {
    throw new TypeError("not an item of the journal");
  }
  return words;
}

/** The distinct sequence numbers the ids say, those that are item ids only. */
export function seqsOf(ids: readonly string[]): number[] {
  return [...new Set(ids.filter((id) => ITEM_ID.test(id)).map((id) => Number(id.slice(1))))];
}

/** A change of a batch, checked: nothing of a batch is written until every change in it has passed. */
export type PreparedOp =
  | { readonly op: "add"; readonly item: NewItem; readonly checked: Prepared1 }
  | {
      readonly op: "update";
      readonly id: string;
      readonly words: ReturnType<typeof checkedWords>;
      readonly at: number;
      readonly reads: readonly ItemRead[] | undefined;
    }
  | { readonly op: "remove"; readonly seqs: readonly number[] }
  | { readonly op: "period"; readonly record: PeriodRecord; readonly coveredThrough: number };

export function preparedOps(ops: readonly ItemOp[]): PreparedOp[] {
  return ops.map(preparedOp);
}

function preparedOp(op: ItemOp): PreparedOp {
  if (op.op === "add") {
    return { op: "add", item: op.item, checked: prepared1(op.item) };
  }
  if (op.op === "update") {
    return { op: "update", id: op.id, words: checkedUpdate(op.id, op.words, op.at, op.reads), at: op.at, reads: op.reads };
  }
  if (op.op === "remove") {
    return { op: "remove", seqs: seqsOf(op.ids) };
  }
  return { op: "period", record: checkedPeriod(op.record, op.coveredThrough), coveredThrough: op.coveredThrough };
}

/**
 * Whether every add and update of a batch would be written, found before any of it is: the day's room counts what the batch's removals free first, in order,
 * and an add of work resting on an erased thread or an update of an item that is gone is refused. In the caller's transaction, over the items table.
 */
export function opsFit(sql: SqlStorage, ops: readonly PreparedOp[]): boolean {
  const room = new DayRoom(sql);
  return ops.every((op) => room.take(op));
}

/** What the days of a batch hold as its changes are taken in order. */
class DayRoom {
  readonly #sql: SqlStorage;
  readonly #held = new Map<string, number>();
  readonly #gone = new Set<number>();

  constructor(sql: SqlStorage) {
    this.#sql = sql;
  }

  take(op: PreparedOp): boolean {
    if (op.op === "remove") {
      for (const seq of op.seqs) {
        this.#free(seq);
      }
      return true;
    }
    if (op.op === "add") {
      return this.#add(op);
    }
    return op.op !== "update" || this.#alive(Number(op.id.slice(1)));
  }

  #count(day: string): number {
    return this.#held.get(day) ?? integer(this.#sql.exec("SELECT count(*) AS held FROM journal_items WHERE day = ?", day).one().held);
  }

  #free(seq: number): void {
    const row = this.#gone.has(seq) ? undefined : this.#sql.exec("SELECT day FROM journal_items WHERE seq = ?", seq).toArray()[0];
    if (row !== undefined) {
      this.#gone.add(seq);
      this.#held.set(string(row.day), this.#count(string(row.day)) - 1);
    }
  }

  #add(op: Extract<PreparedOp, { op: "add" }>): boolean {
    const erased = op.checked.threads.some((thread) => this.#sql.exec("SELECT 1 FROM erasures WHERE thread = ? LIMIT 1", thread).toArray().length > 0);
    if (erased || this.#count(op.item.day) >= MAX_DAY_ITEMS) {
      return false;
    }
    this.#held.set(op.item.day, this.#count(op.item.day) + 1);
    return true;
  }

  #alive(seq: number): boolean {
    return !this.#gone.has(seq) && this.#sql.exec("SELECT 1 FROM journal_items WHERE seq = ?", seq).toArray().length > 0;
  }
}

/**
 * A new item as the store keeps it, or a `TypeError` for one that is not an item of the journal: its words, its source and its thread checked, and its provenance:
 * a scope, the side threads it rests on (one at most unless it is a day's), and reads that fit (`MAX_ITEM_READS`): the store never cuts them.
 */
export function checkedNewItem(item: NewItem): {
  words: ReturnType<typeof checkedWords>;
  source: WorkSource | undefined;
  extras: { from?: readonly string[]; keep?: true; clean?: true; reads?: readonly ItemRead[] };
  threads: string[];
  scope: ItemScope;
  window: ItemWindow | undefined;
} {
  const words = checkedWords(item);
  const source = item.source === undefined ? undefined : readWorkSource(item.source);
  if (refusedItem(item, source)) {
    throw new TypeError("not an item of the journal");
  }
  const merged = item.reads === undefined ? { reads: [], fits: true } : mergeReads(item.reads);
  const threads = [...new Set([...(item.thread === undefined ? [] : [item.thread]), ...(item.threads ?? []), ...threadsOf(undefined, merged.reads)])];
  // An item of one unit or of work kept elsewhere rests on one conversation at most; only a day's rests on the day's.
  if (!merged.fits || (item.scope !== "day" && threads.length > 1)) {
    throw new TypeError("not an item of the journal");
  }
  return {
    words,
    source,
    extras: {
      ...(item.from === undefined ? {} : { from: [...item.from] }),
      ...(item.keep === undefined ? {} : { keep: true as const }),
      ...(item.clean === undefined ? {} : { clean: true as const }),
      ...(merged.reads.length === 0 ? {} : { reads: merged.reads }),
    },
    threads,
    scope: item.scope,
    window: item.scope === "own" ? undefined : item.window,
  };
}

// Whether a new item is not an item of the journal, before its reads and threads are looked at.
function refusedItem(item: NewItem, source: WorkSource | undefined): boolean {
  return (
    !UNIT.test(item.unit) ||
    !isPeriodKey("day", item.day) ||
    !Number.isSafeInteger(item.at) ||
    item.at < 0 ||
    (item.thread !== undefined && !isJournalThread(item.thread)) ||
    (item.source !== undefined && source === undefined) ||
    (item.from !== undefined && !isFrom(item.from)) ||
    (item.keep !== undefined && item.keep !== true) ||
    // The flag says what a day's partition decided, so it is a day item's alone.
    (item.clean !== undefined && (item.clean !== true || item.scope !== "day")) ||
    (item.reads !== undefined && !isReads(item.reads)) ||
    !isScope(item.scope) ||
    (item.threads !== undefined && !isThreadList(item.threads)) ||
    !windowFits(item.scope, item.window)
  );
}

/** Whether an item's window is as its scope has it: a day's has one, work kept elsewhere none, and a unit's may. */
function windowFits(scope: ItemScope, window: unknown): boolean {
  if (scope === "day") {
    return isWindow(window);
  }
  return scope === "own" ? window === undefined : window === undefined || isWindow(window);
}

function isThreadList(value: unknown): boolean {
  return Array.isArray(value) && value.every((thread) => typeof thread === "string" && isJournalThread(thread));
}

function isScope(value: unknown): value is ItemScope {
  return value === "unit" || value === "day" || value === "own";
}

function isWindow(value: unknown): value is ItemWindow {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const { from, to } = value as { from?: unknown; to?: unknown };
  return Number.isSafeInteger(from) && Number.isSafeInteger(to) && (to as number) >= (from as number);
}

/** The payload an item is kept as, sealed or in the clear: its words, unit and source, and the thread it was made in. */
export function itemPayload(item: JournalItem, thread: string | undefined, store?: string): Record<string, unknown> {
  return {
    v: 1,
    ...(store === undefined ? {} : { store }),
    day: item.day,
    at: item.at,
    updatedAt: item.updatedAt,
    unit: item.unit,
    ...(item.label === undefined ? {} : { label: item.label }),
    ask: item.ask,
    ...(item.done === undefined ? {} : { done: item.done }),
    state: item.state,
    n: item.n,
    ...(item.source === undefined ? {} : { source: item.source }),
    ...(item.from === undefined ? {} : { from: item.from }),
    ...(item.keep === undefined ? {} : { keep: item.keep }),
    ...(item.clean === undefined ? {} : { clean: item.clean }),
    ...(item.reads === undefined ? {} : { reads: item.reads }),
    ...(thread === undefined ? {} : { thread }),
    ...(item.scope === undefined ? {} : { scope: item.scope }),
    ...(item.threads === undefined ? {} : { threads: item.threads }),
    ...(item.window === undefined ? {} : { window: item.window }),
  };
}

/** The item a payload holds, or none when it doesn't read as the item its columns name (another's payload under its record, or damage). */
export function readItem(
  payload: Record<string, unknown>,
  columns: { readonly seq: number; readonly day: string; readonly at: number; readonly updatedAt: number },
): JournalItem | undefined {
  const source = readStoredSource(payload.source);
  const read = journalItemSchema.safeParse({
    id: itemId(columns.seq),
    day: payload.day,
    at: payload.at,
    updatedAt: payload.updatedAt,
    ...(payload.label === undefined ? {} : { label: payload.label }),
    ask: payload.ask,
    ...(payload.done === undefined ? {} : { done: payload.done }),
    state: payload.state,
    n: payload.n,
    ...(source === undefined ? {} : { source }),
  });
  if (!read.success || !payloadFits(payload, read.data, columns)) {
    return undefined;
  }
  const { source: _source, ...rest } = read.data;
  return {
    ...rest,
    unit: payload.unit as string,
    ...(source === undefined ? {} : { source }),
    ...(payload.from === undefined ? {} : { from: payload.from as readonly string[] }),
    ...(payload.keep === undefined ? {} : { keep: true as const }),
    // Read only off a day item: a flag on any other scope is dropped, not trusted.
    ...(payload.clean === true && payload.scope === "day" ? { clean: true as const } : {}),
    ...(payload.reads === undefined ? {} : { reads: payload.reads as readonly ItemRead[] }),
    ...(payload.scope === undefined ? {} : { scope: payload.scope as ItemScope }),
    ...(payload.threads === undefined ? {} : { threads: payload.threads as readonly string[] }),
    ...(payload.window === undefined ? {} : { window: payload.window as ItemWindow }),
  };
}

// Whether a payload reads as the item its columns name.
function payloadFits(
  payload: Record<string, unknown>,
  data: { readonly day: string; readonly at: number; readonly updatedAt: number },
  columns: { readonly day: string; readonly at: number; readonly updatedAt: number },
): boolean {
  return (
    payload.v === 1 &&
    typeof payload.unit === "string" &&
    UNIT.test(payload.unit) &&
    data.day === columns.day &&
    data.at === columns.at &&
    data.updatedAt === columns.updatedAt &&
    (payload.from === undefined || isFrom(payload.from)) &&
    (payload.keep === undefined || payload.keep === true) &&
    (payload.clean === undefined || payload.clean === true) &&
    (payload.reads === undefined || isReads(payload.reads)) &&
    (payload.scope === undefined || isScope(payload.scope)) &&
    (payload.threads === undefined || isThreadList(payload.threads)) &&
    (payload.window === undefined || isWindow(payload.window))
  );
}

/** A period's summary as the store keeps it, or a `TypeError`. */
export function checkedPeriod(record: PeriodRecord, coveredThrough: number): PeriodRecord {
  const checked = periodSummarySchema.safeParse({
    kind: record.kind,
    key: record.key,
    headline: record.headline,
    bullets: [...record.bullets],
    stillOpen: [...record.stillOpen],
    at: record.at,
  });
  if (!checked.success || !isPeriodKey(record.kind, record.key) || !Number.isSafeInteger(coveredThrough)) {
    throw new TypeError("not a summary of the journal");
  }
  const { kind, key, headline, bullets, stillOpen, at } = checked.data;
  return { kind, key, headline, bullets, stillOpen, at };
}

/** The payload a period's summary is kept as. */
export function periodPayload(record: PeriodRecord, store?: string): Record<string, unknown> {
  return {
    v: 1,
    ...(store === undefined ? {} : { store }),
    kind: record.kind,
    key: record.key,
    headline: record.headline,
    bullets: [...record.bullets],
    stillOpen: [...record.stillOpen],
    at: record.at,
  };
}

/** The period a payload holds when it is the one named by `kind`, `key` and `at`. */
export function readPeriod(payload: Record<string, unknown>, kind: PeriodKind, key: string, at: number): PeriodRecord | undefined {
  const read = periodSummarySchema.safeParse({
    kind: payload.kind,
    key: payload.key,
    headline: payload.headline,
    bullets: payload.bullets,
    stillOpen: payload.stillOpen,
    at: payload.at,
  });
  if (payload.v !== 1 || !read.success || read.data.kind !== kind || read.data.key !== key || read.data.at !== at) {
    return undefined;
  }
  const { headline, bullets, stillOpen } = read.data;
  return { kind, key, headline, bullets, stillOpen, at };
}

export function lineOf(row: Row): PeriodLine {
  return { kind: periodKindOf(row.kind), key: string(row.key), at: integer(row.at), stale: row.stale === 1 };
}

export function periodKindOf(value: SqlStorageValue | undefined): PeriodKind {
  const kind = periodKinds.find((each) => each === value);
  if (kind === undefined) {
    throw new TypeError("expected a kind of period");
  }
  return kind;
}

/** The words of an item as the protocol holds them, or a `TypeError`: one line each, within the limits, a state it knows and a count of at least 1. */
export function checkedWords(words: ItemWords): { label?: string; ask: string; done?: string; state: ItemWords["state"]; n: number } {
  const { label, ask, done, state, n } = words;
  if (
    !isLine(ask, MAX_ITEM_ASK) ||
    (done !== undefined && !isLine(done, MAX_ITEM_DONE)) ||
    (label !== undefined && !isLine(label, MAX_ITEM_LABEL)) ||
    !itemStates.includes(state) ||
    !Number.isInteger(n) ||
    n < 1 ||
    n > 1_000_000
  ) {
    throw new TypeError("not an item of the journal");
  }
  return { ...(label === undefined ? {} : { label }), ask, ...(done === undefined ? {} : { done }), state, n };
}

// ---------------------------------------------------------------------------------------------------------------------------------
// What an item rests on, and the one decision of what a cause takes: shared by the sealed store and the plaintext one

/** The scope column: an item's scope, except that a task's unit item says `task` (the keyless columns must tell it from a conversation's: the work that remains differs). */
export type ColumnScope = ItemScope | "task";

/** What the clear columns say an item rests on (`provenanceColumns`): null where the item has none of it. */
export interface ProvenanceColumns {
  readonly scope: ColumnScope | null;
  readonly lo: number | null;
  readonly hi: number | null;
  readonly fromAt: number | null;
  readonly toAt: number | null;
}

/** The columns an item's provenance is kept in the clear as: its scope, a unit item's message range, a day item's record window. Seqs and times only. */
export function provenanceColumns(item: JournalItem): ProvenanceColumns {
  const hull = item.scope === "unit" ? hullOf(item.reads) : undefined;
  const window = item.scope === "own" ? undefined : item.window;
  return {
    scope: item.scope === "unit" && item.unit.startsWith("run:") ? "task" : (item.scope ?? null),
    lo: hull?.lo ?? null,
    hi: hull?.hi ?? null,
    fromAt: window?.from ?? null,
    toAt: window?.to ?? null,
  };
}

/** What a restored item's payload says of what it rests on, for the columns a restore rebuilds (`RestoredItem`). */
export function restoredProvenance(item: JournalItem): {
  threads: string[];
  scope?: ColumnScope;
  lo?: number;
  hi?: number;
  fromAt?: number;
  toAt?: number;
} {
  const columns = provenanceColumns(item);
  return {
    threads: [...(item.threads ?? threadsOf(undefined, item.reads))],
    ...(columns.scope === null ? {} : { scope: columns.scope }),
    ...(columns.lo === null || columns.hi === null ? {} : { lo: columns.lo, hi: columns.hi }),
    ...(columns.fromAt === null || columns.toAt === null ? {} : { fromAt: columns.fromAt, toAt: columns.toAt }),
  };
}

/**
 * What an item written before provenance rests on, decided once: work kept for its own record is `own`; an item of one entry of one conversation is `unit` with
 * that entry's range; anything else (several sources, none known, unreadable) is `day`, with the window of its day, which is wider than it needs and so takes more,
 * never less.
 */
export function classifiedAs(item: JournalItem | undefined, day: string, thread: SqlStorageValue | undefined): ProvenanceColumns {
  if (item?.keep === true) {
    return { scope: "own", lo: null, hi: null, fromAt: null, toAt: null };
  }
  const reads = item?.reads ?? [];
  const [only] = reads;
  if (reads.length === 1 && only !== undefined && threadsIn(thread).length <= 1) {
    return { scope: "unit", lo: only.lo ?? null, hi: only.hi ?? null, fromAt: null, toAt: null };
  }
  const window = utcDayWindow(day);
  return { scope: "day", lo: null, hi: null, fromAt: window.from, toAt: window.to };
}

/**
 * What an item rests on once `reads` are added to it: never cut (more than `MAX_ITEM_READS` is a `TypeError`, and nothing is written), and an item of one unit or
 * of work kept elsewhere never rests on a second conversation.
 */
export function grownProvenance(
  held: JournalItem,
  thread: SqlStorageValue | undefined,
  reads: readonly ItemRead[] | undefined,
): { reads: ItemRead[]; threads: string[] } {
  const merged = mergeReads(held.reads, reads);
  const threads = [...new Set([...threadsIn(thread), ...(held.threads ?? []), ...threadsOf(undefined, merged.reads)])];
  if (!merged.fits || ((held.scope === "unit" || held.scope === "own") && threads.length > 1)) {
    throw new TypeError("not an item of the journal");
  }
  return { reads: merged.reads, threads };
}

/**
 * The window an item rests on once it is written again at `at`: a conversation's unit item reaches to the write (what it was read from was committed before), a
 * task's stays at the time the task ended (the rebuild row that owes it is named by that time), and any other keeps its own.
 */
export function grownWindow(held: JournalItem, at: number): ItemWindow | undefined {
  if (held.window === undefined || held.scope !== "unit" || held.unit.startsWith("run:")) {
    return held.window;
  }
  return { from: held.window.from, to: Math.max(held.window.to, at) };
}

/** The columns an item's provenance is kept in, for a store that made its table before they were: each is added, empty, once. */
export function addProvenanceColumns(sql: SqlStorage): void {
  const have = new Set(
    sql
      .exec("PRAGMA table_info(journal_items)")
      .toArray()
      .map((column) => column.name),
  );
  for (const [name, type] of [
    ["scope", "TEXT"],
    ["lo", "INTEGER"],
    ["hi", "INTEGER"],
    ["from_at", "INTEGER"],
    ["to_at", "INTEGER"],
  ] as const) {
    if (!have.has(name)) {
      sql.exec(`ALTER TABLE journal_items ADD COLUMN ${name} ${type}`);
    }
  }
}

/**
 * The indexes a message's withdrawal reads its matching items by: its three kinds of provenance each ended on one, so the scan of every item row per message
 * (hundreds of rows, once for each message a clean-up deletes) is a few rows. After `addProvenanceColumns`, which makes the columns they name.
 */
export function addProvenanceIndexes(sql: SqlStorage): void {
  sql.exec("CREATE INDEX IF NOT EXISTS journal_items_by_span ON journal_items (scope, thread, lo)");
  sql.exec("CREATE INDEX IF NOT EXISTS journal_items_by_window ON journal_items (scope, from_at)");
  sql.exec("CREATE INDEX IF NOT EXISTS journal_items_by_time ON journal_items (scope, at)");
}

const EPOCH_KEY = "journal.items.epoch";
const REBUILD_PREFIX = "journal.items.rebuild:";
const DAY = 24 * 3_600_000;

/** The provenance epoch: a number in the object's storage that moves whenever a source of any item is taken back, in the same transaction as the removal. */
export function epochOf(storage: DurableObjectStorage): number {
  const held = storage.kv.get(EPOCH_KEY);
  return typeof held === "number" ? held : 0;
}

function bumpEpoch(storage: DurableObjectStorage): void {
  storage.kv.put(EPOCH_KEY, epochOf(storage) + 1);
}

// One key for each (day, unit): the rows are bounded by the days within the retention and the conversations of each, and there is no limit to cut at.
function rebuildKey(row: Rebuild): string {
  return `${REBUILD_PREFIX}${row.day}:${row.unit}`;
}

function earliest(held: number | undefined, given: number | undefined): number | undefined {
  if (held === undefined || given === undefined) {
    return given ?? held;
  }
  return Math.min(held, given);
}

function putRebuild(storage: DurableObjectStorage, row: Rebuild): void {
  const held = storage.kv.get(rebuildKey(row)) as { after?: number } | undefined;
  const after = earliest(held?.after, row.after);
  storage.kv.put(rebuildKey(row), after === undefined ? {} : { after });
}

/** The rebuild rows kept, oldest day first. */
export function rebuildsOf(storage: DurableObjectStorage): Rebuild[] {
  const rows: Rebuild[] = [];
  for (const [key, value] of storage.kv.list({ prefix: REBUILD_PREFIX })) {
    const rest = key.slice(REBUILD_PREFIX.length);
    const after = typeof value === "object" && value !== null ? (value as { after?: unknown }).after : undefined;
    rows.push({ day: rest.slice(0, 10), unit: rest.slice(11), ...(typeof after === "number" ? { after } : {}) });
  }
  return rows;
}

/** Deletes the rows `done` and owes a day pass for each of `days`, in the caller's transaction. */
export function settledRebuilds(storage: DurableObjectStorage, done: readonly Rebuild[], days: readonly string[]): void {
  for (const row of done) {
    // Only the row that was drained: one a withdrawal put again meanwhile (a smaller `after`) is still owed.
    const held = storage.kv.get(rebuildKey(row)) as { after?: unknown } | undefined;
    if (held !== undefined && (typeof held.after === "number" ? held.after : undefined) === row.after) {
      storage.kv.delete(rebuildKey(row));
    }
  }
  for (const day of days) {
    putRebuild(storage, { day, unit: "" });
  }
}

/** Marks an item that could not be opened for want of a key. */
export const LOCKED = "locked" as const;

interface Withdrawal {
  readonly sql: SqlStorage;
  readonly storage: DurableObjectStorage;
  readonly cause: Cause;
  /** Moves the epoch though nothing matched. */
  readonly always: boolean;
  /** The columns the store's rows are read with: the clear ones of `ProvenanceColumns` and what opens the item. */
  readonly columns: string;
  readonly open: (row: Record<string, SqlStorageValue>) => JournalItem | undefined | typeof LOCKED;
  /** Deletes the row and lets go of its record, in the caller's transaction. */
  readonly drop: (row: Record<string, SqlStorageValue>) => void;
  /** Deletes the summaries over the days. */
  readonly dropPeriods: (days: ReadonlySet<string>) => void;
}

/**
 * The one decision of what a cause takes, over the clear columns, in the caller's transaction. A thread takes every item whose threads hold it; a message takes the
 * unit items of its conversation whose range holds it and the day items whose record's window holds its time (an item not yet classified is matched by what it was
 * read from, within two days of the message's time); ids take those items. Each item taken is dropped with the summaries over its days, the work that remains is
 * written as rebuild rows and the epoch moves, in the same transaction.
 */
export function withdrawal(args: Withdrawal): Withdrawn {
  const { sql, storage, cause } = args;
  const days = new Set<string>();
  const rebuilds: Rebuild[] = [];
  let gone = 0;
  for (const row of matchingRows(sql, cause, args.columns)) {
    const columns = columnsOfRow(args, row);
    if (columns === undefined) {
      continue;
    }
    const day = string(row.day);
    args.drop(row);
    gone += 1;
    days.add(day);
    rebuilds.push(...owedBy(args, row, columns));
  }
  for (const owed of rebuilds) {
    putRebuild(storage, owed);
  }
  if (cause.kind === "thread") {
    forgetOwed(storage, cause.thread);
  }
  args.dropPeriods(days);
  if (gone > 0 || args.always) {
    bumpEpoch(storage);
  }
  return { gone, days: [...days] };
}

/** Whether an item classified just now rests on the message: a unit item by its reads, a day's by its window, work kept elsewhere never. */
function takesMessage(columns: ProvenanceColumns, item: JournalItem | undefined, cause: Extract<Cause, { kind: "message" }>): boolean {
  if (columns.scope === "own") {
    return false;
  }
  if (columns.scope === "day") {
    return columns.fromAt !== null && columns.toAt !== null && columns.fromAt <= cause.at && cause.at <= columns.toAt;
  }
  return item !== undefined && readsMessage(item.reads, cause.thread, cause.seq);
}

// What a matching row is taken as, or nothing when the cause does not take it. A row not classified yet is classified as it would be (by what it was read from; a
// day's item when that is not known), and matched as that kind is.
function columnsOfRow(args: Withdrawal, row: Record<string, SqlStorageValue>): Pick<ProvenanceColumns, "scope" | "lo"> | undefined {
  if (row.scope !== null) {
    return { scope: row.scope as ColumnScope, lo: row.lo === null ? null : integer(row.lo) };
  }
  const opened = args.open(row);
  const item = opened === LOCKED ? undefined : opened;
  const classified = classifiedAs(item, string(row.day), row.thread);
  return args.cause.kind === "message" && !takesMessage(classified, item, args.cause) ? undefined : classified;
}

// The conversation is gone: nothing of it is written again, whatever was owed.
function forgetOwed(storage: DurableObjectStorage, thread: string | undefined): void {
  for (const row of rebuildsOf(storage)) {
    if (row.unit === chatKey(thread)) {
      storage.kv.delete(rebuildKey(row));
    }
  }
}

function matchingRows(sql: SqlStorage, cause: Cause, columns: string): Record<string, SqlStorageValue>[] {
  if (cause.kind === "thread") {
    return sql.exec(`SELECT ${columns} FROM journal_items WHERE instr(',' || thread || ',', ?) > 0 ORDER BY seq`, `,${cause.thread},`).toArray();
  }
  if (cause.kind === "items") {
    return seqsOf(cause.ids).flatMap((seq) => sql.exec(`SELECT ${columns} FROM journal_items WHERE seq = ?`, seq).toArray());
  }
  return sql
    .exec(
      `SELECT ${columns} FROM journal_items WHERE (scope IN ('unit', 'task') AND thread IS ? AND lo <= ? AND hi >= ?) OR (scope = 'day' AND from_at <= ? AND to_at >= ?) OR (scope IS NULL AND at >= ? AND at <= ?) ORDER BY seq`,
      cause.thread ?? null,
      cause.seq,
      cause.seq,
      cause.at,
      cause.at,
      cause.at - 2 * DAY,
      cause.at + 2 * DAY,
    )
    .toArray();
}

/**
 * The work a withdrawn item leaves: a day's item, its day's pass again; a conversation's item, the conversation again from where it began (unless it is the one
 * erased); a task's item (scope `task`), the task again, and every other run it rests on: the columns do not name a run, so one row names when the task ended
 * (the end of the window it kept) and, while the item can be opened, one row names each run its reads name, so an item that several runs wrote (a routine's)
 * owes the work of every one of them and not only the first.
 */
function owedBy(args: Withdrawal, row: Record<string, SqlStorageValue>, columns: Pick<ProvenanceColumns, "scope" | "lo">): Rebuild[] {
  const { cause } = args;
  const day = string(row.day);
  if (columns.scope === "day") {
    return [{ day, unit: "" }];
  }
  if (cause.kind === "thread") {
    return [];
  }
  if (columns.scope === "task") {
    const owed: Rebuild[] = row.to_at === null ? [] : [{ day, unit: `${RUN_ROW}${integer(row.to_at)}` }];
    const opened = args.open(row);
    const runs = opened === LOCKED || opened === undefined ? [] : (opened.reads ?? []).filter((read) => read.unit.startsWith("run:"));
    return [...owed, ...[...new Set(runs.map((read) => read.unit.slice("run:".length)))].map((id) => ({ day, unit: `${RUN_OF_ROW}${id}` }))];
  }
  if (columns.scope === "unit" && columns.lo !== null) {
    return [{ day, unit: chatKey(threadsIn(row.thread)[0]), after: columns.lo - 1 }];
  }
  return [];
}
