// The sources in the plaintext store: one row each, for test data only. A source's members that the sealed store keeps inside the seal sit in
// one JSON column; the rest are columns. The lookup (`originKey`) is a column here, which the sealed store keeps in memory only.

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
import { ForgottenImports, plainReadCodec, SqlReadLedger } from "./import-read-ledger.ts";
import { amended, backfilledWeights, readSource, sealedParts, withoutWords } from "./note-sources.ts";
import { SqlBodies } from "./plain-source-body.ts";

type Row = Record<string, SqlStorageValue>;

/** What the sources read of the notes, and do to them, in the step that needs it. Implemented by the notes beside them. */
export interface NotesOfSources {
  /** The refs of every kept note, by id. */
  refs(): { readonly id: number; readonly sources?: readonly SourceRef[]; readonly combined?: boolean; readonly told?: boolean }[];
  /** Every source id any note row still names, a note removed within its put-back among them (one past it, as of `at`, names none). */
  namedSources(at: number): Set<string>;
  /** Removes these notes for good (no put-back), cutting the pages that cited them. */
  removeForGood(ids: readonly number[], at: number, citingOthers?: readonly number[]): void;
  /** Sets a kept note's refs, nothing else changing. */
  trim(id: number, sources: readonly SourceRef[]): void;
  /** A removed note within its put-back that cited only `source` can no longer be put back. */
  noPutBack(source: string): void;
  /** Notes written before sources: their id, time, author, origin members and refs, kept notes only. */
  unsourced(limit: number): BackfillNote[];
  /** Cuts the quote of every ref to one of `deleted` from every kept note, a version on, `changed` as it was; says whether any note lost one. */
  stripQuotes(deleted: readonly string[]): boolean;
  /** Gives a note written before sources its refs and weights. */
  give(id: number, sources: readonly SourceRef[], weights: { readonly importance: number; readonly confidence: number }, at: number): void;
}

const COLUMNS = "id, at, version, state, deleted_at, lookup, thread, data";

function integer(value: SqlStorageValue | undefined): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new TypeError("expected an integer column");
  }
  return value;
}

function string(value: SqlStorageValue | undefined): string {
  if (typeof value !== "string") {
    throw new TypeError("expected a text column");
  }
  return value;
}

export class SqlSources implements SourceStore {
  readonly #storage: DurableObjectStorage;
  readonly bodies: SourceBodies;
  readonly read: SqlReadLedger;
  /** The ids of the forgotten imports, in the clear. */
  readonly #forgotten: ForgottenImports;
  #notes: NotesOfSources | undefined;
  #pruned = 0;
  #swept: string[] = [];

  constructor(storage: DurableObjectStorage) {
    this.#storage = storage;
    this.bodies = new SqlBodies(storage);
    this.read = new SqlReadLedger(storage.sql, plainReadCodec);
    this.#forgotten = new ForgottenImports(storage.kv);
  }

  bind(notes: NotesOfSources): void {
    this.#notes = notes;
  }

  /** Where a message sits, from the transcript: `{}` main, `{ thread }` a side thread, undefined for one no longer there. */
  placeOf = (seq: number): { readonly thread?: string } | undefined => {
    const row = this.#storage.sql.exec("SELECT thread FROM transcript WHERE seq = ?", seq).toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    return row.thread === null ? {} : { thread: string(row.thread) };
  };

  async sourceFor(origin: SourceOrigin, at: number): Promise<Source> {
    const checked = checkedSourceOrigin(origin);
    return this.#storage.transactionSync(() => this.made(checked, at));
  }

  /** `sourceFor` inside the caller's step. */
  made(origin: SourceOrigin, at: number): Source {
    const lookup = originKey(origin);
    if (lookup !== undefined) {
      const found = this.#storage.sql.exec(`SELECT ${COLUMNS} FROM sources WHERE lookup = ?`, lookup).toArray()[0];
      const source = found === undefined ? undefined : this.#read(found);
      if (source !== undefined && source.state !== "forgotten") {
        return source;
      }
    }
    this.#room(1, at);
    const source = madeSource(
      origin,
      newSourceId((length) => crypto.getRandomValues(new Uint8Array(length))),
      at,
    );
    this.#insert(source);
    return source;
  }

  async find(origin: SourceOrigin): Promise<Source | undefined> {
    const lookup = originKey(checkedSourceOrigin(origin));
    const found = lookup === undefined ? undefined : this.#storage.sql.exec(`SELECT ${COLUMNS} FROM sources WHERE lookup = ?`, lookup).toArray()[0];
    return found === undefined ? undefined : this.#read(found);
  }

  async get(source: string): Promise<Source | undefined> {
    return this.#find(source);
  }

  async list(page: { readonly limit: number; readonly before?: SourceCursor; readonly kind?: SourceKind }): Promise<readonly Source[]> {
    return listedSources(this.#all(), page);
  }

  async count(): Promise<number> {
    return this.#count();
  }

  async adopt(sources: readonly Source[]): Promise<number> {
    return this.#storage.transactionSync(() => this.#adopt(sources));
  }

  async forget(source: string, at: number): Promise<SourceForget> {
    return this.#storage.transactionSync((): SourceForget => {
      const was = this.#find(source);
      if (was === undefined) {
        return { outcome: "gone" };
      }
      if (was.state !== "kept") {
        return { outcome: "done", source: was };
      }
      const next = withoutWords(forgottenSource(was, at));
      this.#write(next);
      this.bodies.remove(source);
      this.read.forget(source);
      return { outcome: "done", source: next };
    });
  }

  async amend(source: string, change: SourceAmend): Promise<Source | undefined> {
    return this.#storage.transactionSync(() => {
      const was = this.#find(source);
      if (was === undefined) {
        return undefined;
      }
      const next = amended(was, change);
      this.#write(next);
      return next;
    });
  }

  async deleteWords(source: string, at: number): Promise<DeletedWords> {
    return this.#storage.transactionSync((): DeletedWords => {
      const was = this.#find(source);
      if (was === undefined || was.state !== "kept" || was.hasBody !== true) {
        return { outcome: "gone" };
      }
      const next = withoutWords(forgottenSource(was, at));
      this.#write(next);
      this.bodies.remove(source);
      // What it read stays read: the facts stay. Only the lines it skipped, which nothing resumes now, go.
      this.read.unresume(source);
      return { outcome: "done", source: next, notesChanged: this.#bound().stripQuotes([source]) };
    });
  }

  async tombstoneThread(thread: string, at: number): Promise<readonly string[]> {
    return this.#storage.transactionSync(() => this.tombstone(thread, at));
  }

  /** `tombstoneThread` inside the caller's step. */
  tombstone(thread: string, at: number): string[] {
    this.#withdrawForgotten(thread);
    const ids: string[] = [];
    for (const row of this.#storage.sql.exec(`SELECT ${COLUMNS} FROM sources WHERE thread = ? ORDER BY id`, thread).toArray()) {
      const source = this.#read(row);
      if (source === undefined || (source.kind !== "message" && source.kind !== "conversation")) {
        continue;
      }
      if (source.state === "kept") {
        this.#write(withoutWords(forgottenSource(source, at)));
      }
      ids.push(source.source);
    }
    return ids;
  }

  /**
   * What erasing `thread` does to sources and the notes that cite them, in the caller's step: its sources turn deleted and every note loses
   * the quote of a ref to one. Runs on every erasure, so one the first run did not finish (a restart) is finished by the next.
   */
  erased(thread: string, at: number): { readonly sources: string[]; readonly notesChanged: boolean } {
    const sources = this.tombstone(thread, at);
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
    return this.#storage.transactionSync((): ForgottenFacts => {
      const was = this.#find(source);
      // A forgotten import is a tombstone: nothing is left of it to forget.
      if (was === undefined || was.state === "forgotten") {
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
      this.bodies.remove(source);
      this.read.forget(source);
      // An import stays as a tombstone, so every screen can say it was forgotten; any other source goes for good.
      if (was.kind === "import") {
        this.#forgotten.add(source);
        this.#write(tombstonedSource(was, at));
      } else {
        this.#delete(source);
      }
      const moved = this.#moveKnownGone(source);
      const done: DoneForgetting = {
        outcome: "done",
        removed: plan.remove,
        trimmed: plan.trim.map((each) => each.id),
        ...(plan.remove.some((id) => told.has(id)) ? { told: plan.remove.filter((id) => told.has(id)).length } : {}),
        ...(moved.length === 0 ? {} : { moved }),
      };
      remember?.(done);
      return done;
    });
  }

  /** Whether a source is kept, deleted or not. */
  has(source: string): boolean {
    return this.#find(source) !== undefined;
  }

  /** Whether a source is kept and deleted. */
  deleted(source: string): boolean {
    return this.#find(source)?.state === "deleted";
  }

  /**
   * Deletes, in the caller's step, each of `candidates` that no note names any more, no put-back that can still be taken among them: a
   * source nothing cites holds nothing worth keeping. Says how many went.
   */
  sweep(candidates: readonly string[], at: number): number {
    // A forgotten import is named by no fact, and is not swept for that: it goes with its thread, or with the account.
    const present = [...new Set(candidates)].filter((source) => {
      const found = this.#find(source);
      return found !== undefined && found.state !== "forgotten";
    });
    if (present.length === 0) {
      return 0;
    }
    const named = this.#bound().namedSources(at);
    // An import keeps its words until the person deletes them, whether or not a fact cites it (it may have found none).
    const gone = present.filter((source) => !named.has(source) && !this.bodies.has(source));
    for (const source of gone) {
      this.#delete(source);
      this.read.forget(source);
      this.#swept.push(source);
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
    return this.#storage.transactionSync(() => {
      const notes = this.#bound();
      const made = this.#adopt(plan.sources);
      for (const each of plan.refs) {
        notes.trim(each.id, each.sources);
      }
      return { notes: plan.refs.length, sources: made, removed: this.sweep(plan.shared, at) };
    });
  }

  async backfill(at: number, chunk = 100): Promise<BackfillDone> {
    const done = { notes: 0, sources: 0 };
    for (;;) {
      const step = this.#storage.transactionSync(() => this.#backfillChunk(at, chunk));
      if (step.notes === 0) {
        return done;
      }
      done.notes += step.notes;
      done.sources += step.sources;
    }
  }

  #backfillChunk(at: number, chunk: number): BackfillDone {
    const notes = this.#bound();
    const waiting = notes.unsourced(chunk);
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
    const free = this.#all()
      .filter((source) => source.state !== "forgotten" && !named.has(source.source) && !this.bodies.has(source.source))
      .sort((one, other) => one.at - other.at || (one.source < other.source ? -1 : 1));
    if (free.length < excess) {
      throw new SourcesFull();
    }
    for (const source of free.slice(0, excess)) {
      this.bodies.remove(source.source);
      this.#delete(source.source);
      this.read.forget(source.source);
      this.#swept.push(source.source);
    }
    this.#pruned += excess;
  }

  #adopt(sources: readonly Source[]): number {
    const fresh = sources.filter((source) => this.#find(source.source) === undefined);
    if (this.#count() + fresh.length > MAX_SOURCES) {
      throw new SourcesFull();
    }
    for (const source of fresh) {
      this.#insert(source);
    }
    return fresh.length;
  }

  #insert(source: Source): void {
    const clear = inTheClear(source);
    this.#storage.sql.exec(
      "INSERT INTO sources (id, at, version, state, deleted_at, lookup, thread, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      clear.source,
      clear.at,
      clear.version,
      clear.state,
      clear.deletedAt ?? null,
      source.state === "forgotten" ? null : (sourceKey(source) ?? null),
      threadOf(source) ?? null,
      JSON.stringify(sealedParts(source)),
    );
  }

  #write(source: Source): void {
    const clear = inTheClear(source);
    this.#storage.sql.exec(
      "UPDATE sources SET at = ?, version = ?, state = ?, deleted_at = ?, lookup = ?, data = ? WHERE id = ?",
      clear.at,
      clear.version,
      clear.state,
      clear.deletedAt ?? null,
      source.state === "forgotten" ? null : (sourceKey(source) ?? null),
      JSON.stringify(sealedParts(source)),
      clear.source,
    );
  }

  #find(source: string): Source | undefined {
    const row = this.#storage.sql.exec(`SELECT ${COLUMNS} FROM sources WHERE id = ?`, source).toArray()[0];
    return row === undefined ? undefined : this.#read(row);
  }

  #all(): Source[] {
    return this.#storage.sql
      .exec(`SELECT ${COLUMNS} FROM sources`)
      .toArray()
      .flatMap((row) => this.#read(row) ?? []);
  }

  /** How many sources are kept: a forgotten import's tombstone holds a place for nothing and counts for none. */
  #count(): number {
    const all = integer(this.#storage.sql.exec("SELECT count(*) AS held FROM sources").one().held);
    const forgotten = this.#forgotten.ids();
    if (forgotten.size === 0) {
      return all;
    }
    let tombstones = 0;
    for (const row of this.#storage.sql.exec("SELECT id FROM sources WHERE state = 'deleted'")) {
      tombstones += forgotten.has(string(row.id)) ? 1 : 0;
    }
    return all - tombstones;
  }

  /** Removes a source's row for good. */
  #delete(source: string): void {
    this.#storage.sql.exec("DELETE FROM sources WHERE id = ?", source);
    this.#forgotten.remove(source);
  }

  #read(row: Row): Source | undefined {
    let sealed: unknown;
    try {
      sealed = JSON.parse(string(row.data));
    } catch {
      return undefined;
    }
    const state = row.state === "deleted" ? "deleted" : "kept";
    return readSource(
      {
        source: string(row.id),
        at: integer(row.at),
        version: integer(row.version),
        state,
        ...(row.deleted_at === null ? {} : { deletedAt: integer(row.deleted_at) }),
      },
      typeof sealed === "object" && sealed !== null ? (sealed as Record<string, unknown>) : {},
    );
  }

  /**
   * `forgotten` was forgotten: each import whose known lines rested on it now says (in its reading's `knownGone`) how many of those lines no kept import holds, in this
   * step. Ids alone come back, for the caller to tell.
   */
  #moveKnownGone(forgotten: string): string[] {
    const moved: string[] = [];
    const tombstones = this.#forgotten.ids();
    const kept = (id: string): boolean => this.#find(id) !== undefined && !tombstones.has(id);
    for (const { source, gone } of this.read.rested(forgotten, kept)) {
      const was = this.#find(source);
      const next = was === undefined ? undefined : withKnownGone(was, gone);
      if (next !== undefined) {
        this.#write(next);
        moved.push(source);
      }
    }
    return moved;
  }

  /** The forgotten imports that came in `thread` go for good with it, told as swept: a tombstone outlives nothing it was said in. */
  #withdrawForgotten(thread: string): void {
    for (const source of this.#all()) {
      if (source.state === "forgotten" && source.anchor !== undefined && "thread" in source.anchor && source.anchor.thread === thread) {
        this.#delete(source.source);
        this.#swept.push(source.source);
      }
    }
  }

  #bound(): NotesOfSources {
    if (this.#notes === undefined) {
      throw new TypeError("the sources are not bound to the notes");
    }
    return this.#notes;
  }
}
