// The Journal's items and period summaries in the plaintext store, for local development only: the same shape and rules as the sealed one
// (`SealedJournalItems`), with the words in the clear in a `payload` column and nothing queued for a backend.
import type {
  Cause,
  ItemAdded,
  ItemBatchOptions,
  ItemOp,
  ItemOpResult,
  ItemPage,
  ItemRead,
  ItemWords,
  JournalItem,
  JournalItemStore,
  NewItem,
  PeriodLine,
  PeriodRecord,
  Rebuild,
  Withdrawn,
} from "@sylo/loop/journal-items-store";
import { countKeyOfSource, dayCountsOf, STALE } from "@sylo/loop/journal-items-store";
import { isJournalThread, retentionCutoff } from "@sylo/loop/journal-store";
import { type DayCount, ITEM_ID, itemId, MAX_DAY_ITEMS, type PeriodKind } from "@sylo/protocol/client/journal-items";
import { keysCovering, spanOf } from "./journal-span.ts";
import {
  checkedPeriod,
  checkedUpdate,
  type checkedWords,
  classifiedAs,
  epochOf,
  grownProvenance,
  grownWindow,
  itemPayload,
  lineOf,
  opsFit,
  type Prepared1,
  type PreparedOp,
  periodKindOf,
  periodPayload,
  prepared1,
  preparedOps,
  provenanceColumns,
  readItem,
  readPeriod,
  rebuildsOf,
  seqsOf,
  settledRebuilds,
  threadColumn,
  withdrawal,
} from "./sealed-journal-items.ts";
import { integer, string } from "./sql-values.ts";

export const PLAIN_JOURNAL_ITEMS_SCHEMA = `
  CREATE TABLE IF NOT EXISTS journal_items (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    day TEXT NOT NULL,
    at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    thread TEXT,
    grp TEXT NOT NULL,
    payload TEXT NOT NULL,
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
    payload TEXT NOT NULL,
    PRIMARY KEY (kind, key)
  );
`;

type Row = Record<string, SqlStorageValue>;

const ROW_COLUMNS = "seq, day, at, updated_at, thread, scope, lo, hi, to_at, payload";

export class SqlJournalItems implements JournalItemStore {
  readonly #storage: DurableObjectStorage;

  constructor(storage: DurableObjectStorage) {
    this.#storage = storage;
  }

  async add(item: NewItem): Promise<ItemAdded> {
    const prepared = prepared1(item);
    return this.#storage.transactionSync(() => this.#addNow(item, prepared));
  }

  async batch(ops: readonly ItemOp[], options: ItemBatchOptions = {}): Promise<readonly ItemOpResult[] | undefined | typeof STALE> {
    const made = preparedOps(ops);
    return this.#storage.transactionSync((): readonly ItemOpResult[] | undefined | typeof STALE => {
      if (options.epoch !== undefined && epochOf(this.#storage) !== options.epoch) {
        return STALE;
      }
      if (options.all === true && !opsFit(this.#storage.sql, made)) {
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
    const { sql } = this.#storage;
    // Work that ends after any thread it rests on was erased writes nothing, as in the sealed store.
    if (threads.some((thread) => sql.exec("SELECT 1 FROM erasures WHERE thread = ? LIMIT 1", thread).toArray().length > 0)) {
      return { outcome: "full" };
    }
    if (integer(sql.exec("SELECT count(*) AS held FROM journal_items WHERE day = ?", item.day).one().held) >= MAX_DAY_ITEMS) {
      return { outcome: "full" };
    }
    const row = sql
      .exec(
        "INSERT INTO journal_items (day, at, updated_at, thread, grp, payload) VALUES (?, ?, ?, ?, ?, '') RETURNING seq",
        item.day,
        item.at,
        item.at,
        threadColumn(threads),
        countKeyOfSource(source),
      )
      .one();
    const made: JournalItem = {
      id: itemId(integer(row.seq)),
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
    const columns = provenanceColumns(made);
    sql.exec(
      "UPDATE journal_items SET payload = ?, scope = ?, lo = ?, hi = ?, from_at = ?, to_at = ? WHERE seq = ?",
      JSON.stringify(itemPayload(made, threads[0])),
      columns.scope,
      columns.lo,
      columns.hi,
      columns.fromAt,
      columns.toAt,
      integer(row.seq),
    );
    this.#stale(item.day);
    return { outcome: "written", item: made };
  }

  async update(id: string, next: ItemWords, at: number, reads?: readonly ItemRead[]): Promise<JournalItem | undefined> {
    const words = checkedUpdate(id, next, at, reads);
    return this.#storage.transactionSync(() => this.#updateNow(id, words, at, reads));
  }

  // In the caller's transaction.
  #updateNow(id: string, words: ReturnType<typeof checkedWords>, at: number, reads: readonly ItemRead[] | undefined): JournalItem | undefined {
    const { sql } = this.#storage;
    const row = sql.exec("SELECT seq, day, at, updated_at, thread, payload FROM journal_items WHERE seq = ?", Number(id.slice(1))).toArray()[0];
    const held = row === undefined ? undefined : this.#item(row);
    if (row === undefined || held === undefined) {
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
    const columns = provenanceColumns(made);
    sql.exec(
      "UPDATE journal_items SET updated_at = ?, thread = ?, lo = ?, hi = ?, to_at = ?, payload = ? WHERE seq = ?",
      made.updatedAt,
      threadColumn(grown.threads),
      held.scope === undefined ? null : columns.lo,
      held.scope === undefined ? null : columns.hi,
      columns.toAt,
      JSON.stringify(itemPayload(made, grown.threads[0])),
      integer(row.seq),
    );
    this.#stale(made.day);
    return made;
  }

  async get(id: string): Promise<JournalItem | undefined> {
    if (!ITEM_ID.test(id)) {
      return undefined;
    }
    const row = this.#storage.sql.exec("SELECT seq, day, at, updated_at, payload FROM journal_items WHERE seq = ?", Number(id.slice(1))).toArray()[0];
    return row === undefined ? undefined : this.#item(row);
  }

  async forDay(day: string, after?: number, limit: number = MAX_DAY_ITEMS): Promise<ItemPage> {
    const wanted = Math.max(1, Math.min(limit, MAX_DAY_ITEMS));
    const rows = this.#storage.sql
      .exec("SELECT seq, day, at, updated_at, payload FROM journal_items WHERE day = ? AND seq > ? ORDER BY seq LIMIT ?", day, after ?? 0, wanted + 1)
      .toArray();
    return { items: rows.slice(0, wanted).flatMap((row) => this.#item(row) ?? []), more: rows.length > wanted };
  }

  async counts(from: string, to: string): Promise<readonly DayCount[]> {
    const rows = this.#storage.sql
      .exec("SELECT day, grp, count(*) AS held FROM journal_items WHERE day >= ? AND day <= ? GROUP BY day, grp ORDER BY day", from, to)
      .toArray();
    return dayCountsOf(rows.map((row) => ({ day: string(row.day), key: row.grp, held: integer(row.held) })));
  }

  async newestChange(from: string, to: string): Promise<number | undefined> {
    const row = this.#storage.sql.exec("SELECT max(updated_at) AS newest FROM journal_items WHERE day >= ? AND day <= ?", from, to).one();
    return row.newest === null ? undefined : integer(row.newest);
  }

  async period(kind: PeriodKind, key: string): Promise<PeriodRecord | undefined> {
    const row = this.#storage.sql.exec("SELECT at, payload FROM journal_periods WHERE kind = ? AND key = ?", kind, key).toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    try {
      return readPeriod(JSON.parse(string(row.payload)), kind, key, integer(row.at));
    } catch {
      return undefined;
    }
  }

  async setPeriod(given: PeriodRecord, coveredThrough: number): Promise<void> {
    const record = checkedPeriod(given, coveredThrough);
    this.#storage.transactionSync(() => this.#setPeriodNow(record, coveredThrough));
  }

  // In the caller's transaction.
  #setPeriodNow(record: PeriodRecord, coveredThrough: number): void {
    const { sql } = this.#storage;
    const span = spanOf(record.kind, record.key);
    const newest = sql.exec("SELECT max(updated_at) AS newest FROM journal_items WHERE day >= ? AND day <= ?", span.from, span.to).one().newest;
    const stale = typeof newest === "number" && newest > coveredThrough ? 1 : 0;
    sql.exec(
      "INSERT OR REPLACE INTO journal_periods (kind, key, at, stale, payload) VALUES (?, ?, ?, ?, ?)",
      record.kind,
      record.key,
      record.at,
      stale,
      JSON.stringify(periodPayload(record)),
    );
  }

  async periodLines(kind: PeriodKind, from: string, to: string): Promise<readonly PeriodLine[]> {
    return this.#storage.sql
      .exec("SELECT kind, key, at, stale FROM journal_periods WHERE kind = ? AND key >= ? AND key <= ? ORDER BY key", kind, from, to)
      .toArray()
      .map(lineOf);
  }

  async markStale(day: string): Promise<readonly PeriodLine[]> {
    return this.#storage.transactionSync(() => this.#stale(day));
  }

  async remove(ids: readonly string[]): Promise<number> {
    const seqs = seqsOf(ids);
    return this.#storage.transactionSync(() => this.#removeNow(seqs));
  }

  // In the caller's transaction.
  #removeNow(seqs: readonly number[]): number {
    const days = new Set<string>();
    let gone = 0;
    for (const seq of seqs) {
      const row = this.#storage.sql.exec("DELETE FROM journal_items WHERE seq = ? RETURNING day", seq).toArray()[0];
      if (row !== undefined) {
        gone += 1;
        days.add(string(row.day));
      }
    }
    for (const day of days) {
      this.#stale(day);
    }
    return gone;
  }

  async withdraw(cause: Cause): Promise<Withdrawn> {
    return this.#storage.transactionSync(() => this.withdrawNow(cause, false));
  }

  async epoch(): Promise<number> {
    return epochOf(this.#storage);
  }

  async rebuilds(): Promise<readonly Rebuild[]> {
    return rebuildsOf(this.#storage);
  }

  async settleRebuilds(done: readonly Rebuild[], days: readonly string[]): Promise<void> {
    this.#storage.transactionSync(() => settledRebuilds(this.#storage, done, days));
  }

  async classify(): Promise<number> {
    return this.#storage.transactionSync(() => {
      const { sql } = this.#storage;
      let classified = 0;
      for (const row of sql.exec("SELECT seq, day, at, updated_at, thread, payload FROM journal_items WHERE scope IS NULL").toArray()) {
        const columns = classifiedAs(this.#item(row), string(row.day), row.thread);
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

  async eraseOrphans(): Promise<{ readonly days: readonly string[] }> {
    return this.#storage.transactionSync(() => {
      const days = new Set<string>();
      for (const row of this.#storage.sql.exec("SELECT DISTINCT thread FROM erasures WHERE thread <> ''").toArray()) {
        const thread = string(row.thread);
        if (isJournalThread(thread)) {
          for (const day of this.withdrawNow({ kind: "thread", thread }, false).days) {
            days.add(day);
          }
        }
      }
      return { days: [...days] };
    });
  }

  async seqs(): Promise<readonly number[]> {
    return this.#storage.sql
      .exec("SELECT seq FROM journal_items ORDER BY seq")
      .toArray()
      .map((row) => integer(row.seq));
  }

  async isEmpty(): Promise<boolean> {
    return this.#storage.sql.exec("SELECT 1 FROM journal_items LIMIT 1").toArray().length === 0;
  }

  async prune(now: number): Promise<number> {
    const cutoff = retentionCutoff(now);
    return this.#storage.transactionSync(() => {
      const { sql } = this.#storage;
      const gone = integer(sql.exec("SELECT count(*) AS gone FROM journal_items WHERE day < ?", cutoff).one().gone);
      sql.exec("DELETE FROM journal_items WHERE day < ?", cutoff);
      for (const row of sql.exec("SELECT kind, key FROM journal_periods").toArray()) {
        const kind = periodKindOf(row.kind);
        if (spanOf(kind, string(row.key)).to < cutoff) {
          sql.exec("DELETE FROM journal_periods WHERE kind = ? AND key = ?", kind, string(row.key));
        }
      }
      return gone;
    });
  }

  /** Whether any item rests on `thread`. */
  holdsThread(thread: string): boolean {
    return this.#storage.sql.exec("SELECT 1 FROM journal_items WHERE instr(',' || thread || ',', ?) > 0 LIMIT 1", `,${thread},`).toArray().length > 0;
  }

  /** `withdraw` in the caller's transaction (`SealedJournalItems.withdrawNow`): the source's removal and the items' go in the one step. */
  withdrawNow(cause: Cause, always: boolean): Withdrawn {
    const { sql } = this.#storage;
    return withdrawal({
      sql,
      storage: this.#storage,
      cause,
      always,
      columns: ROW_COLUMNS,
      open: (row) => this.#item(row),
      drop: (row) => {
        sql.exec("DELETE FROM journal_items WHERE seq = ?", integer(row.seq));
      },
      dropPeriods: (days) => this.#dropPeriodsOver(days),
    });
  }

  #dropPeriodsOver(days: ReadonlySet<string>): void {
    for (const day of days) {
      for (const { kind, key } of keysCovering(day)) {
        this.#storage.sql.exec("DELETE FROM journal_periods WHERE kind = ? AND key = ?", kind, key);
      }
    }
  }

  #item(row: Row): JournalItem | undefined {
    try {
      const payload: unknown = JSON.parse(string(row.payload));
      if (typeof payload === "object" && payload !== null && !Array.isArray(payload)) {
        return readItem(payload as Record<string, unknown>, {
          seq: integer(row.seq),
          day: string(row.day),
          at: integer(row.at),
          updatedAt: integer(row.updated_at),
        });
      }
    } catch {
      // Damage reads as no item.
    }
    return undefined;
  }

  #stale(day: string): PeriodLine[] {
    return keysCovering(day).flatMap(({ kind, key }) =>
      this.#storage.sql.exec("UPDATE journal_periods SET stale = 1 WHERE kind = ? AND key = ? RETURNING kind, key, at, stale", kind, key).toArray().map(lineOf),
    );
  }
}
