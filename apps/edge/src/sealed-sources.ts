// The sources in the sealed store: one record of `core` each, sealed through the outbox as the pages are. In the clear at the store, and so at
// the backend that holds the history: a source's id, its time, its version, its state and when it was deleted, and nothing else. Its kind, anchor,
// origin, media type and title are sealed with it, so the lookups that need them (which source an origin has, which sources a thread holds) are
// made in memory from the opened records, once for each time the object wakes, and never kept in a table or a key-value entry.

import type { ReciteDone, RecitePlan } from "@sylo/loop/recite";
import {
  type BackfillDone,
  type BackfillNote,
  checkedOrigin as checkedSourceOrigin,
  type DeletedWords,
  type DoneForgetting,
  type ForgottenFacts,
  forgottenSource,
  inTheClear,
  listedSources,
  MAX_SOURCES,
  madeSource,
  newSourceId,
  originKey,
  planBackfill,
  planForget,
  type Source,
  type SourceAmend,
  type SourceBodies,
  type SourceCursor,
  type SourceForget,
  type SourceKind,
  type SourceOrigin,
  type SourceRef,
  type SourceStore,
  SourcesFull,
  sourceKey,
  threadOf,
  tombstonedSource,
  withKnownGone,
} from "@sylo/loop/sources";
import { MAX_CHANGESET_BYTES } from "@sylo/protocol/api/routes";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { ForgottenImports, type ReadCodec, SqlReadLedger } from "./import-read-ledger.ts";
import { amended, backfilledWeights, readSource, sealedParts, withoutWords } from "./note-sources.ts";
import { type BodyRecords, type RestoredBody, SealedBodies } from "./sealed-source-body.ts";
import { blob, buffer, integer, string } from "./sql-values.ts";

/** The kind of a source's record (backend API spec, rule 30): a fixed word, never content. */
export const SOURCE_KIND = "source";

/** A record's context (backend API spec, rule 32), which every envelope here is sealed under. */
export interface SourceContext {
  readonly use: "record";
  readonly scope: "core";
  readonly kind: string;
  readonly id: string;
  readonly version: number;
}

/** What the sources need of the store's records: its storage, its keys, its sealing and its outbox. `Records` in the sealed store is one. */
export interface SourceRecords extends BodyRecords {
  readonly storage: DurableObjectStorage;
  readonly sql: SqlStorage;
  readonly sealer: { seal(ctx: SourceContext, bytes: Uint8Array): Uint8Array; open(ctx: SourceContext, envelope: Uint8Array): Uint8Array };
  readonly storeId: string;
  readonly log: (event: "source.unread" | "source.backfill" | "source.forgotten" | "source.erased", fields: Record<string, number>) => void;
  recordId(local: string | number): string;
  sealJson(ctx: SourceContext, value: unknown): Uint8Array;
  openJson(ctx: SourceContext, envelope: SqlStorageValue | Uint8Array | undefined): Record<string, unknown>;
  /** Throws (`SealedStoreLocked`) without a key for `core`. */
  needKey(): void;
  /** Puts `envelope` in the place of the put in the changeset already made that carries it, and makes the changeset's body again. */
  retake(carried: { readonly id: number; readonly batch: string }, envelope: Uint8Array): void;
}

/** Where a change of a record goes: the version it takes, whether it is sent apart, and the put it replaces in a changeset already made. */
interface Place {
  readonly version: number;
  readonly apart: boolean;
  readonly carried?: { readonly id: number; readonly batch: string };
}

/** The kv key that says the backfill has finished for this store: set once, cleared when a history is read back. */
const BACKFILLED_KEY = "sourcesBackfilled";

/**
 * More bytes than any source's envelope holds, whatever its title and anchor (a test seals the largest). A changeset leaves each put of a
 * source this much room, so what the source becomes before the backend answers always fits in its place.
 */
export const SOURCE_ROOM = 8192;

export function sourceContext(record: string, version = 1): SourceContext {
  return { use: "record", scope: "core", kind: SOURCE_KIND, id: record, version };
}

/** What a source's record holds (payload 1): the source as a whole and the store it was kept in; `rev` is the source's own version. */
export function sourcePayload(storeId: string, source: Source): Record<string, unknown> {
  // A forgotten import is written deleted, as the table holds it, and says it was forgotten among the parts sealed with it: a history read back by code that does not
  // know the word still reads a source.
  const { source: id, at, version, state, deletedAt } = inTheClear(source);
  return { v: 1, store: storeId, source: id, at, rev: version, state, ...(deletedAt === undefined ? {} : { deletedAt }), ...sealedParts(source) };
}

/** What is left of a source removed for good, in the one place it can be (a changeset already made): its id and version. No word. */
function sourceRemains(storeId: string, id: string, version: number): Record<string, unknown> {
  return { v: 1, store: storeId, source: id, gone: true, rev: version };
}

interface SourceRow {
  readonly id: string;
  readonly at: number;
  readonly record: string;
  readonly sealed: Uint8Array;
  /** The record's version at the backend once the outbox has drained, which `sealed` is sealed under. */
  readonly version: number;
  /** The source's own version. */
  readonly rev: number;
  readonly state: "kept" | "deleted";
  readonly deletedAt: number | undefined;
}

const SOURCE_COLUMNS = "id, at, record, sealed, version, rev, state, deleted_at";

function sourceRow(row: Record<string, SqlStorageValue>): SourceRow {
  return {
    id: string(row.id),
    at: integer(row.at),
    record: string(row.record),
    sealed: blob(row.sealed),
    version: integer(row.version),
    rev: integer(row.rev),
    state: row.state === "deleted" ? "deleted" : "kept",
    deletedAt: row.deleted_at === null ? undefined : integer(row.deleted_at),
  };
}

/** A source read back from the backend: what the store keeps in the clear beside its record and envelope. */
export interface RestoredSource {
  readonly id: string;
  readonly at: number;
  readonly record: string;
  readonly version: number;
  readonly rev: number;
  readonly state: "kept" | "deleted";
  readonly deletedAt?: number;
  readonly envelope: Uint8Array;
}

/** What the sources read of the notes and do to them, in the step that needs it. The sealed notes implement it. */
export interface NotesOfSources {
  /** The refs of every kept note, by id (every note opened), and whether it is a told note (`Note.told`), which no count of facts counts. */
  refs(): { readonly id: number; readonly sources?: readonly SourceRef[]; readonly combined?: boolean; readonly told?: boolean }[];
  /** Every source id a note row still names, a note removed within its put-back among them (one past it, as of `at`, names none). */
  namedSources(at: number): Set<string>;
  /** Removes these kept notes for good (no put-back, the pages that cited them cut), queueing their records' deletes. */
  removeForGood(ids: readonly number[], at: number, citingOthers?: readonly number[]): void;
  /** Sets a kept note's refs, nothing else changing but one version more (rule 367): `by` and `changed` stay as they were. */
  trim(id: number, sources: readonly SourceRef[]): void;
  /** A note removed within its put-back that cited only `source` can no longer be put back; one that cited others forgets it. */
  noPutBack(source: string): void;
  /** Cuts the quote of every ref to one of `deleted` from every kept note, a version on, `changed` as it was; says whether any note lost one. */
  stripQuotes(deleted: readonly string[]): boolean;
  /** The ids of the kept notes that have no refs yet, in order (every note opened once). */
  unsourcedIds(): number[];
  /** The kept notes among `ids` that still have no refs, as the backfill reads them. */
  unsourced(ids: readonly number[]): BackfillNote[];
  /** Gives a note written before sources its refs and weights. */
  give(id: number, sources: readonly SourceRef[], weights: { readonly importance: number; readonly confidence: number }, at: number): void;
}

/** What the sealed store knows of its opened sources in memory: found by origin, and by the thread they are anchored in. */
interface Index {
  readonly byKey: Map<string, string>;
  /** Every source as last made or opened, so finding one by its origin opens no record. */
  readonly byId: Map<string, Source>;
  readonly byThread: Map<string, Set<string>>;
}

/** The ledger's rows sealed under the local-only kind `import-read`: never put in the outbox, so never at the backend. */
function sealedReadCodec(records: SourceRecords): ReadCodec {
  const context = (source: string, seq: number): SourceContext => ({ use: "record", scope: "core", kind: "import-read", id: `${source}.${seq}`, version: 1 });
  return {
    need: () => records.needKey(),
    pack: (source, seq, digests) => buffer(records.sealJson(context(source, seq), { v: 1, source, seq, d: encodeBase64url(digests) })),
    unpack: (source, seq, stored) => {
      const payload = records.openJson(context(source, seq), stored);
      const digests = payload.source === source && payload.seq === seq && typeof payload.d === "string" ? decodeBase64url(payload.d) : undefined;
      return digests ?? new Uint8Array();
    },
  };
}

export class SealedSources implements SourceStore {
  readonly #records: SourceRecords;
  readonly #bodies: SealedBodies;
  readonly #ledger: SqlReadLedger;
  /** The ids of the forgotten imports, in the clear: what the count and the room are made without opening a record. */
  readonly #forgotten: ForgottenImports;
  #notes: NotesOfSources | undefined;
  #index: Index | undefined;
  #pruned = 0;
  #swept: string[] = [];
  /** Told of each source made or changed from outside a transaction's own caller: ids only. */

  constructor(records: SourceRecords) {
    this.#records = records;
    this.#bodies = new SealedBodies(records);
    this.#ledger = new SqlReadLedger(records.sql, sealedReadCodec(records));
    this.#forgotten = new ForgottenImports(records.storage.kv);
  }

  get read(): SqlReadLedger {
    return this.#ledger;
  }

  get bodies(): SourceBodies {
    return this.#bodies;
  }

  /** The body parts' own kind of record, made right at the backend after a refusal (`Outbox`). */
  get bodyKeeper(): SealedBodies {
    return this.#bodies;
  }

  bind(notes: NotesOfSources): void {
    this.#notes = notes;
  }

  /** Where a message sits, from the transcript's clear columns: `{}` main, `{ thread }` a side thread, undefined for one no longer there. */
  placeOf = (seq: number): { readonly thread?: string } | undefined => {
    const row = this.#records.sql.exec("SELECT thread FROM transcript WHERE seq = ?", seq).toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    return row.thread === null ? {} : { thread: string(row.thread) };
  };

  async sourceFor(origin: SourceOrigin, at: number): Promise<Source> {
    const checked = checkedSourceOrigin(origin);
    return this.#records.storage.transactionSync(() => this.made(checked, at));
  }

  /** `sourceFor` inside the caller's step. */
  made(origin: SourceOrigin, at: number): Source {
    // No check for the conversation's key here: a routine's run holds the keys of `core` alone and keeps notes all the same; sealing and
    // opening throw `SealedStoreLocked` themselves when `core` has none.
    const lookup = originKey(origin);
    const found = lookup === undefined ? undefined : this.#opened().byKey.get(lookup);
    const source = found === undefined ? undefined : this.#opened().byId.get(found);
    if (source !== undefined && source.state !== "forgotten") {
      return source;
    }
    this.#room(1, at);
    const made = madeSource(
      origin,
      newSourceId((length) => crypto.getRandomValues(new Uint8Array(length))),
      at,
    );
    this.#make(made);
    return made;
  }

  async find(origin: SourceOrigin): Promise<Source | undefined> {
    this.#needKey();
    const lookup = originKey(checkedSourceOrigin(origin));
    const found = lookup === undefined ? undefined : this.#opened().byKey.get(lookup);
    return found === undefined ? undefined : this.#opened().byId.get(found);
  }

  async get(source: string): Promise<Source | undefined> {
    const row = this.#row(source);
    return row === undefined ? undefined : this.#read(row);
  }

  async list(page: { readonly limit: number; readonly before?: SourceCursor; readonly kind?: SourceKind }): Promise<readonly Source[]> {
    if (page.kind !== undefined) {
      // The kind is sealed, so every source is opened to be matched.
      return listedSources(this.#all(), page);
    }
    const { before } = page;
    const rows = this.#records.sql
      .exec(
        `SELECT ${SOURCE_COLUMNS} FROM sources WHERE (? IS NULL OR at < ? OR (at = ? AND id < ?)) ORDER BY at DESC, id DESC LIMIT ?`,
        before?.at ?? null,
        before?.at ?? null,
        before?.at ?? null,
        before?.source ?? null,
        Math.max(0, page.limit),
      )
      .toArray();
    return rows.flatMap((row) => this.#read(sourceRow(row)) ?? []);
  }

  async count(): Promise<number> {
    return this.#count();
  }

  async adopt(sources: readonly Source[]): Promise<number> {
    this.#needKey();
    return this.#records.storage.transactionSync(() => this.#adopt(sources));
  }

  async forget(source: string, at: number): Promise<SourceForget> {
    this.#needKey();
    return this.#records.storage.transactionSync((): SourceForget => {
      const row = this.#row(source);
      const was = row === undefined ? undefined : this.#read(row);
      if (row === undefined || was === undefined) {
        return { outcome: "gone" };
      }
      if (was.state !== "kept") {
        return { outcome: "done", source: was };
      }
      const next = withoutWords(forgottenSource(was, at));
      this.#change(row, next);
      this.#bodies.remove(source);
      this.#ledger.forget(source);
      return { outcome: "done", source: next };
    });
  }

  async amend(source: string, change: SourceAmend): Promise<Source | undefined> {
    this.#needKey();
    return this.#records.storage.transactionSync(() => {
      const row = this.#row(source);
      const was = row === undefined ? undefined : this.#read(row);
      if (row === undefined || was === undefined) {
        return undefined;
      }
      const next = amended(was, change);
      this.#change(row, next);
      return next;
    });
  }

  async deleteWords(source: string, at: number): Promise<DeletedWords> {
    this.#needKey();
    return this.#records.storage.transactionSync((): DeletedWords => {
      const row = this.#row(source);
      const was = row === undefined ? undefined : this.#read(row);
      if (row === undefined || was === undefined || was.state !== "kept" || was.hasBody !== true) {
        return { outcome: "gone" };
      }
      const next = withoutWords(forgottenSource(was, at));
      this.#change(row, next);
      this.#bodies.remove(source);
      // What it read stays read: the facts stay. Only the lines it skipped, which nothing resumes now, go.
      this.#ledger.unresume(source);
      return { outcome: "done", source: next, notesChanged: this.#bound().stripQuotes([source]) };
    });
  }

  async tombstoneThread(thread: string, at: number): Promise<readonly string[]> {
    this.#needKey();
    return this.#records.storage.transactionSync(() => this.tombstone(thread, at));
  }

  /** `tombstoneThread` inside the caller's step. */
  tombstone(thread: string, at: number): string[] {
    this.#withdrawForgotten(thread);
    const ids = [...(this.#opened().byThread.get(thread) ?? [])].sort();
    for (const id of ids) {
      const row = this.#row(id);
      const source = row === undefined ? undefined : this.#read(row);
      if (row !== undefined && source !== undefined && source.state === "kept") {
        this.#change(row, withoutWords(forgottenSource(source, at)));
      }
    }
    return ids;
  }

  /**
   * What erasing `thread` does to sources and the notes that cite them, in the caller's step: its sources turn deleted and every note loses
   * the quote of a ref to one. Runs on every erasure.
   */
  erased(thread: string, at: number): { readonly sources: string[]; readonly notesChanged: boolean } {
    const sources = this.tombstone(thread, at);
    this.#records.log("source.erased", { sources: sources.length });
    return { sources, notesChanged: sources.length > 0 && this.#bound().stripQuotes(sources) };
  }

  async facts(sources: readonly string[]): Promise<ReadonlyMap<string, number>> {
    const wanted = new Set(sources);
    const counts = new Map<string, number>();
    // A told note (what your Sylo said) is no fact: forgetting its source removes it, but a source's count of facts leaves it out.
    for (const note of this.#bound()
      .refs()
      .filter((each) => each.told !== true)) {
      for (const ref of note.sources ?? []) {
        if (wanted.has(ref.source)) {
          counts.set(ref.source, (counts.get(ref.source) ?? 0) + 1);
        }
      }
    }
    return counts;
  }

  async forgetFacts(source: string, at: number, expected?: number, remember?: (done: DoneForgetting) => void): Promise<ForgottenFacts> {
    this.#needKey();
    return this.#records.storage.transactionSync((): ForgottenFacts => {
      const row = this.#row(source);
      const was = row === undefined ? undefined : this.#read(row);
      // A forgotten import is a tombstone: nothing is left of it to forget.
      if (row === undefined || was?.state === "forgotten" || this.#forgotten.ids().has(source)) {
        return { outcome: "gone" };
      }
      const notes = this.#bound();
      const refs = notes.refs();
      const plan = planForget(refs, source);
      // The device's count is of facts (`facts`), which a told note is not: it is compared without them, and told notes are removed with the rest.
      const told = new Set(refs.filter((note) => note.told === true).map((note) => note.id));
      const facts = plan.remove.filter((id) => !told.has(id)).length + plan.trim.filter((each) => !told.has(each.id)).length;
      if (expected !== undefined && facts !== expected) {
        return { outcome: "changed", facts };
      }
      // A fact removed whole that cites another source too (a combined fact) is only trimmed by a device that follows `removed`: it must list again.
      const removing = new Set(plan.remove);
      const citingOthers = refs.filter((note) => removing.has(note.id) && note.sources?.some((ref) => ref.source !== source) === true).map((note) => note.id);
      notes.removeForGood(plan.remove, at, citingOthers);
      for (const each of plan.trim) {
        notes.trim(each.id, each.sources);
      }
      notes.noPutBack(source);
      this.#bodies.remove(source);
      this.#ledger.forget(source);
      // An import stays as a tombstone, so every screen can say it was forgotten; any other source goes for good.
      if (was?.kind === "import") {
        this.#forgotten.add(source);
        this.#change(row, tombstonedSource(was, at));
      } else {
        this.#remove(row);
      }
      const moved = this.#moveKnownGone(source);
      const done: DoneForgetting = {
        outcome: "done",
        removed: plan.remove,
        trimmed: plan.trim.map((each) => each.id),
        ...(plan.remove.some((id) => told.has(id)) ? { told: plan.remove.filter((id) => told.has(id)).length } : {}),
        ...(moved.length === 0 ? {} : { moved }),
      };
      // Recorded before the index and the log move on: a failure here rolls the whole step back, the index included.
      remember?.(done);
      this.#records.log("source.forgotten", { removed: plan.remove.length, trimmed: plan.trim.length });
      return done;
    });
  }

  /**
   * Deletes, in the caller's step, each of `candidates` that no note names any more, no put-back that can still be taken among them: a
   * source nothing cites holds nothing worth keeping, and its record goes from the backend. Says how many went.
   */
  sweep(candidates: readonly string[], at: number): number {
    // A forgotten import is named by no fact, and is not swept for that: it goes with its thread, or with the account.
    const forgotten = this.#forgotten.ids();
    const present = [...new Set(candidates)].flatMap((source) => {
      const row = this.#row(source);
      return row === undefined || forgotten.has(source) ? [] : [row];
    });
    if (present.length === 0) {
      return 0;
    }
    const named = this.#bound().namedSources(at);
    // An import keeps its words until the person deletes them, whether or not a fact cites it (it may have found none).
    const gone = present.filter((row) => !named.has(row.id) && !this.#bodies.has(row.id));
    for (const row of gone) {
      this.#remove(row);
      this.#swept.push(row.id);
    }
    return gone.length;
  }

  swept(): readonly string[] {
    const swept = this.#swept;
    this.#swept = [];
    return swept;
  }

  pruned(): number {
    const pruned = this.#pruned;
    this.#pruned = 0;
    return pruned;
  }

  async recite(plan: RecitePlan, at: number): Promise<ReciteDone> {
    this.#needKey();
    return this.#records.storage.transactionSync(() => {
      const notes = this.#bound();
      const made = this.#adopt(plan.sources);
      for (const each of plan.refs) {
        notes.trim(each.id, each.sources);
      }
      return { notes: plan.refs.length, sources: made, removed: this.sweep(plan.shared, at) };
    });
  }

  async backfill(at: number, chunk = 100): Promise<BackfillDone> {
    return this.backfillNow(at, chunk);
  }

  /** `backfill` where nothing may be awaited: the first wake with keys. */
  backfillNow(at: number, chunk = 100): BackfillDone {
    const { storage } = this.#records;
    const done = { notes: 0, sources: 0 };
    if (storage.kv.get(BACKFILLED_KEY) === true) {
      return done;
    }
    this.#needKey();
    // Found once, then done in chunks of their own: a crash leaves the rest to be found again, and the marker unset.
    const waiting = storage.transactionSync(() => this.#bound().unsourcedIds());
    for (let from = 0; from < waiting.length; from += chunk) {
      const ids = waiting.slice(from, from + chunk);
      const step = storage.transactionSync(() => this.#backfillChunk(ids, at));
      done.notes += step.notes;
      done.sources += step.sources;
    }
    storage.kv.put(BACKFILLED_KEY, true);
    this.#records.log("source.backfill", { notes: done.notes, sources: done.sources });
    return done;
  }

  /** Says the backfill is to run again: a history read back brings notes that were written before sources. */
  undoBackfill(): void {
    this.#records.storage.kv.delete(BACKFILLED_KEY);
  }

  /** Whether a source is kept, deleted or not: its row says, nothing is opened. */
  has(source: string): boolean {
    return this.#row(source) !== undefined;
  }

  /** Whether a source is kept and deleted. */
  deleted(source: string): boolean {
    return this.#row(source)?.state === "deleted";
  }

  /**
   * Makes the backend hold a source's record as this store does, when it holds `held` as the record's newest version instead of what a
   * change sent expected (backend API spec, rule 40), or refused the change. Every change of the record leaves the outbox, and what the
   * source is now is sealed again under the version after `held` and the epoch that is current, and queued; the delete of a removed one is
   * queued instead, unless nothing is left there to delete. Says whether something was queued. Runs in the caller's transaction.
   */
  resettle(record: string, held: number, how: { readonly apart: boolean; readonly ended: boolean }): boolean {
    const { sql } = this.#records;
    sql.exec("DELETE FROM outbox WHERE scope = 'core' AND kind = ? AND record = ?", SOURCE_KIND, record);
    const found = sql.exec(`SELECT ${SOURCE_COLUMNS} FROM sources WHERE record = ?`, record).toArray()[0];
    const ctx = sourceContext(record, held + 1);
    if (found !== undefined) {
      this.#queue("put", ctx, this.#move(sourceRow(found), ctx.version), how.apart);
      return true;
    }
    const left = held > 0 && !how.ended;
    if (left) {
      this.#queue("delete", ctx, undefined, how.apart);
    }
    return left;
  }

  /**
   * Puts back the sources a history read from the backend holds, as they are there. The caller turns the sources of the threads erased
   * there deleted, strips the quotes of the notes, and runs the backfill, in the same step.
   */
  readBack(sources: readonly RestoredSource[]): void {
    for (const source of sources) {
      this.#records.sql.exec(
        "INSERT OR IGNORE INTO sources (id, at, record, sealed, version, rev, state, deleted_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        source.id,
        source.at,
        source.record,
        buffer(source.envelope),
        source.version,
        source.rev,
        source.state,
        source.deletedAt ?? null,
      );
    }
    this.#index = undefined;
    this.undoBackfill();
  }

  /**
   * Puts back the bodies a history read from the backend holds, for the sources that are kept here and say they keep one; a body of a deleted
   * source, of one that is gone or of one that has no flag, and a body that is not whole, is never put back, and its parts are taken back from
   * the backend. Runs after `readBack`, in the same step.
   */
  readBackBodies(found: readonly RestoredBody[]): void {
    if (found.length === 0) {
      return;
    }
    const live = new Set(
      this.#records.sql
        .exec("SELECT id FROM sources WHERE state = 'kept'")
        .toArray()
        .map((row) => string(row.id)),
    );
    const mine = found.filter((part) => live.has(part.source));
    const restored = new Set(this.#bodies.restore(mine));
    this.#bodies.scrub(found.filter((part) => !restored.has(part.source)));
  }

  /** The ids of the sources that are deleted, from the clear columns. */
  deletedIds(): string[] {
    return this.#records.sql
      .exec("SELECT id FROM sources WHERE state = 'deleted'")
      .toArray()
      .map((row) => string(row.id));
  }

  /**
   * `forgotten` was forgotten: each import whose known lines rested on it now says (in its reading's `knownGone`) how many of those lines no kept import holds, in this
   * step. Ids alone come back, for the caller to tell.
   */
  #moveKnownGone(forgotten: string): string[] {
    const moved: string[] = [];
    const tombstones = this.#forgotten.ids();
    const kept = (id: string): boolean => this.#row(id) !== undefined && !tombstones.has(id);
    for (const { source, gone } of this.#ledger.rested(forgotten, kept)) {
      const row = this.#row(source);
      const was = row === undefined ? undefined : this.#read(row);
      const next = was === undefined ? undefined : withKnownGone(was, gone);
      if (row !== undefined && next !== undefined) {
        this.#change(row, next);
        moved.push(source);
      }
    }
    return moved;
  }

  /** The forgotten imports that came in `thread` go for good with it, told as swept: a tombstone outlives nothing it was said in. */
  #withdrawForgotten(thread: string): void {
    for (const source of [...this.#opened().byId.values()]) {
      if (source.state === "forgotten" && source.anchor !== undefined && "thread" in source.anchor && source.anchor.thread === thread) {
        const row = this.#row(source.source);
        if (row !== undefined) {
          this.#remove(row);
          this.#swept.push(source.source);
        }
      }
    }
  }

  #backfillChunk(ids: readonly number[], at: number): BackfillDone {
    const notes = this.#bound();
    const waiting = notes.unsourced(ids);
    if (waiting.length === 0) {
      return { notes: 0, sources: 0 };
    }
    const plan = planBackfill(waiting, this.placeOf, () => newSourceId((length) => crypto.getRandomValues(new Uint8Array(length))), at, this.#all());
    const made = this.#adopt(plan.sources);
    for (const each of plan.refs) {
      const note = waiting.find((candidate) => candidate.id === each.id);
      notes.give(each.id, each.sources, backfilledWeights(note?.by ?? "sylo"), at);
    }
    return { notes: plan.refs.length, sources: made };
  }

  /** Makes room for `needed` more sources: the ones no note names, oldest first, go for good; `SourcesFull` when they are not enough. */
  #room(needed: number, at: number): void {
    const excess = this.#count() + needed - MAX_SOURCES;
    if (excess <= 0) {
      return;
    }
    const named = this.#bound().namedSources(at);
    const forgotten = this.#forgotten.ids();
    // The oldest first, by the clear columns: nothing is opened to choose. A forgotten import's tombstone is never one of them.

    const free = this.#records.sql
      .exec("SELECT id FROM sources ORDER BY at, id")
      .toArray()
      .map((row) => string(row.id))
      .filter((id) => !forgotten.has(id) && !named.has(id) && !this.#bodies.has(id));
    if (free.length < excess) {
      throw new SourcesFull();
    }
    for (const id of free.slice(0, excess)) {
      const row = this.#row(id);
      if (row !== undefined) {
        this.#bodies.remove(id);
        this.#remove(row);
        this.#swept.push(id);
      }
    }
    this.#pruned += excess;
  }

  #adopt(sources: readonly Source[]): number {
    const fresh = sources.filter((source) => this.#row(source.source) === undefined);
    if (this.#count() + fresh.length > MAX_SOURCES) {
      throw new SourcesFull();
    }
    for (const source of fresh) {
      this.#make(source);
    }
    return fresh.length;
  }

  /** Keeps a new source at its record's first version, and queues it. */
  #make(source: Source): void {
    const ctx = sourceContext(this.#records.recordId(`s${source.source}`));
    const sealed = this.#records.sealJson(ctx, sourcePayload(this.#records.storeId, source));
    const clear = inTheClear(source);
    this.#records.sql.exec(
      "INSERT INTO sources (id, at, record, sealed, version, rev, state, deleted_at) VALUES (?, ?, ?, ?, 1, ?, ?, ?)",
      clear.source,
      clear.at,
      ctx.id,
      buffer(sealed),
      clear.version,
      clear.state,
      clear.deletedAt ?? null,
    );
    this.#queue("put", ctx, sealed);
    this.#indexed(source);
  }

  /** Seals what a kept source becomes under its record's next version, in the place `#place` finds. */
  #change(row: SourceRow, source: Source): void {
    const place = this.#place(row);
    const ctx = sourceContext(row.record, place.version);
    const sealed = this.#records.sealJson(ctx, sourcePayload(this.#records.storeId, source));
    const clear = inTheClear(source);
    this.#records.sql.exec(
      "UPDATE sources SET at = ?, sealed = ?, version = ?, rev = ?, state = ?, deleted_at = ? WHERE id = ?",
      clear.at,
      buffer(sealed),
      ctx.version,
      clear.version,
      clear.state,
      clear.deletedAt ?? null,
      row.id,
    );
    this.#put(ctx, sealed, place);
    this.#indexed(source);
  }

  /**
   * Removes a source for good: its row goes, and its record from the backend. A changeset made earlier may have written it there, or may yet:
   * what is left of it (no word) takes its put's place, and the delete follows. Otherwise a record never sent has nothing to delete.
   */
  #remove(row: SourceRow): void {
    const place = this.#place(row);
    if (place.carried !== undefined) {
      const left = sourceContext(row.record, place.version);
      this.#put(left, this.#records.sealJson(left, sourceRemains(this.#records.storeId, row.id, row.rev + 1)), place);
    }
    const ctx = sourceContext(row.record, place.carried === undefined ? place.version : place.version + 1);
    if (place.carried !== undefined || ctx.version > 1) {
      this.#queue("delete", ctx, undefined, place.apart);
    }
    this.#records.sql.exec("DELETE FROM sources WHERE id = ?", row.id);
    this.#ledger.forget(row.id);
    this.#forgotten.remove(row.id);
    this.#unindexed(row.id);
  }

  /** Seals what a row holds again under `version`, always, so an envelope refused for its epoch goes under the current one. */
  #move(row: SourceRow, version: number): Uint8Array {
    const { sql, sealer } = this.#records;
    const sealed = sealer.seal(sourceContext(row.record, version), sealer.open(sourceContext(row.record, row.version), row.sealed));
    sql.exec("UPDATE sources SET sealed = ?, version = ? WHERE id = ?", buffer(sealed), version, row.id);
    return sealed;
  }

  /**
   * The version a source's next change takes, and whether it is sent apart. A change of it still waiting unsent goes, and the new one takes
   * its version and stays apart if that one was: the backend never saw it. Otherwise it follows the version the row is at.
   */
  #next(row: SourceRow): { readonly version: number; readonly apart: boolean } {
    const waiting = this.#records.sql
      .exec("DELETE FROM outbox WHERE scope = 'core' AND kind = ? AND record = ? AND batch IS NULL RETURNING version, apart", SOURCE_KIND, row.record)
      .toArray();
    if (waiting.length > 0) {
      return { version: Math.min(...waiting.map((change) => integer(change.version))), apart: waiting.some((change) => change.apart === 1) };
    }
    return { version: row.version + 1, apart: false };
  }

  /** Where what a source becomes goes: in a changeset made earlier and not yet answered that carries a put of its record, or as `#next` says. */
  #place(row: SourceRow): Place {
    const { sql } = this.#records;
    const next = this.#next(row);
    const put = sql
      .exec(
        "SELECT id, version, batch, length(envelope) AS size FROM outbox WHERE scope = 'core' AND kind = ? AND record = ? AND batch IS NOT NULL AND op = 'put'",
        SOURCE_KIND,
        row.record,
      )
      .toArray()[0];
    if (put === undefined) {
      return next;
    }
    const batch = string(put.batch);
    const held = integer(sql.exec("SELECT coalesce(sum(length(envelope)), 0) AS bytes FROM outbox WHERE batch = ?", batch).one().bytes);
    if (held - integer(put.size) + SOURCE_ROOM > MAX_CHANGESET_BYTES) {
      return next;
    }
    return { version: integer(put.version), apart: next.apart, carried: { id: integer(put.id), batch } };
  }

  /** Sends what a source's record holds now: in the place `#place` found in a changeset already made, whose body is made again, or queued. */
  #put(ctx: SourceContext, envelope: Uint8Array, place: Place): void {
    if (place.carried === undefined) {
      this.#queue("put", ctx, envelope, place.apart);
      return;
    }
    this.#records.retake(place.carried, envelope);
  }

  #queue(op: "put" | "delete", ctx: SourceContext, envelope?: Uint8Array, apart = false): void {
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

  /** How many sources are kept: a forgotten import's tombstone holds a place for nothing and counts for none. */
  #count(): number {
    const { sql } = this.#records;
    const all = integer(sql.exec("SELECT count(*) AS kept FROM sources").one().kept);
    const forgotten = this.#forgotten.ids();
    if (forgotten.size === 0) {
      return all;
    }
    // A tombstone is stored deleted: of the deleted rows, those the set names.
    let tombstones = 0;
    for (const row of sql.exec("SELECT id FROM sources WHERE state = 'deleted'")) {
      tombstones += forgotten.has(string(row.id)) ? 1 : 0;
    }
    return all - tombstones;
  }

  #row(id: string): SourceRow | undefined {
    const row = this.#records.sql.exec(`SELECT ${SOURCE_COLUMNS} FROM sources WHERE id = ?`, id).toArray()[0];
    return row === undefined ? undefined : sourceRow(row);
  }

  /** Every source kept, each opened; one that doesn't read is left out. */
  #all(): Source[] {
    return this.#records.sql
      .exec(`SELECT ${SOURCE_COLUMNS} FROM sources ORDER BY id`)
      .toArray()
      .flatMap((row) => this.#read(sourceRow(row)) ?? []);
  }

  /** A row's source, opened; undefined, with a log, for a payload that names another source or that no store would keep. */
  #read(row: SourceRow): Source | undefined {
    const payload = this.#records.openJson(sourceContext(row.record, row.version), row.sealed);
    const source =
      payload.source === row.id && payload.rev === row.rev
        ? readSource(
            {
              source: row.id,
              at: row.at,
              version: row.rev,
              state: row.state,
              ...(row.deletedAt === undefined ? {} : { deletedAt: row.deletedAt }),
            },
            payload,
          )
        : undefined;
    if (source === undefined) {
      this.#records.log("source.unread", {});
    }
    return source;
  }

  /** The lookups by origin and by thread, made once from the opened sources while keys are held. */
  #opened(): Index {
    if (this.#index === undefined) {
      const index: Index = { byKey: new Map(), byId: new Map(), byThread: new Map() };
      this.#index = index;
      for (const source of this.#all()) {
        this.#indexed(source);
      }
    }
    return this.#index;
  }

  #indexed(source: Source): void {
    if (source.state === "forgotten") {
      // Also what a storage that lost the set (a history read back) finds out as it opens its sources.
      this.#forgotten.add(source.source);
    }
    if (this.#index === undefined) {
      return;
    }
    this.#index.byId.set(source.source, source);
    // A forgotten import is no source of its batch any more: a late write of the batch makes a new one.
    const key = source.state === "forgotten" ? undefined : sourceKey(source);
    if (key !== undefined) {
      this.#index.byKey.set(key, source.source);
    }
    if (source.state === "forgotten") {
      for (const [other, id] of this.#index.byKey) {
        if (id === source.source) {
          this.#index.byKey.delete(other);
        }
      }
    }
    const thread = threadOf(source);
    if (thread !== undefined) {
      const held = this.#index.byThread.get(thread) ?? new Set<string>();
      held.add(source.source);
      this.#index.byThread.set(thread, held);
    }
  }

  #unindexed(id: string): void {
    if (this.#index === undefined) {
      return;
    }
    this.#index.byId.delete(id);
    for (const [key, source] of this.#index.byKey) {
      if (source === id) {
        this.#index.byKey.delete(key);
      }
    }
    for (const held of this.#index.byThread.values()) {
      held.delete(id);
    }
  }

  #needKey(): void {
    this.#records.needKey();
  }

  #bound(): NotesOfSources {
    if (this.#notes === undefined) {
      throw new TypeError("the sources are not bound to the notes");
    }
    return this.#notes;
  }
}
