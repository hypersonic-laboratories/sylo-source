// The index search by meaning reads (docs/architecture/memory-search.md): one sealed row for each part of each message and one for each note, in this
// object's storage only. A row is sealed like a record, to the scope of what it indexes, under an id and a version that the sealing binds, and holds a
// vector and the hashes of a text's word stems (`@sylo/loop/memory-index`). The rows are derived and can be made again, so they are never put in the
// outbox: the backend holds none, and a history read back from it starts the index over.
// - A message's rows go with the message, in the same step (`ON DELETE CASCADE` as well as the explicit delete in the transcript's drops), so a deleted
//   message or an erased thread leaves no vector behind. A note's rows go when the note is removed.
// - Reading needs a key, as every sealed read does; nothing is in the clear but numbers. The desk may hold opened payloads in memory while the keys last.
// - Only numbers are kept in the clear: seq, part, note id, version, and where the pass has got to.
import { decodePayload, encodePayload, type Payload } from "@sylo/loop/memory-index";
import { blob, buffer, integer } from "./sql-values.ts";

/** The part of the object's sealer the index uses, and the context it seals under: the store's own (`RecordContext`, `Sealer`) meet them by shape. */
interface RowContext {
  readonly use: "record";
  readonly scope: "conversation" | "core";
  readonly kind: string;
  readonly id: string;
  readonly version: number;
}

interface RowSealer {
  readonly unlocked: boolean;
  seal(ctx: RowContext, plaintext: Uint8Array): Uint8Array;
  open(ctx: RowContext, envelope: Uint8Array): Uint8Array;
}

const STATE_KEY = "memory-index.state";
/** A message has at most this many rows, the parts of a long one (`MAX_PARTS`), so a row's key is its message's seq and its part together. */
export const PARTS_PER_MESSAGE = 4;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS memory_messages (
    seq INTEGER NOT NULL REFERENCES transcript (seq) ON DELETE CASCADE,
    part INTEGER NOT NULL,
    version INTEGER NOT NULL,
    record TEXT NOT NULL,
    sealed BLOB,
    PRIMARY KEY (seq, part)
  );
  CREATE TABLE IF NOT EXISTS memory_notes (
    id INTEGER PRIMARY KEY,
    note_version INTEGER NOT NULL,
    version INTEGER NOT NULL,
    record TEXT NOT NULL,
    sealed BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS memory_journal (
    id INTEGER PRIMARY KEY,
    item_version INTEGER NOT NULL,
    version INTEGER NOT NULL,
    record TEXT NOT NULL,
    sealed BLOB NOT NULL
  );
`;

/** Where the index has got to, and what it was made with: numbers and a model's id, no word. */
interface State {
  /** The model and dimension the rows were made with: a different one makes them again. */
  readonly model: string;
  /** Every message above this seq is looked at by the top range; everything at or below it was indexed or passed over. */
  readonly settled?: number;
  /** While the first sweep from the newest message down is going: the lowest seq it has dealt with, and the highest seq when it began. */
  readonly below?: number;
  readonly from?: number;
}

/** A batch of messages the pass should index next, and which range of the transcript it came from. */
export interface MessageBatch {
  readonly seqs: readonly number[];
  readonly range: "top" | "sweep";
}

/** The rows of one message, as the pass has them made: none for a message with nothing worth finding. */
export interface MessageRows {
  readonly seq: number;
  readonly parts: readonly Payload[];
}

export interface MemoryIndexStore {
  /** Makes the rows again from the start when they were made with another model; true when they were dropped. */
  usingModel(model: string): boolean;
  /** The next messages to index, newest first: those after the last settled one, else the first sweep's next. Empty when everything is indexed. */
  pending(limit: number): MessageBatch;
  /** Puts the rows of a batch in one step, and moves the pass on. Throws `SealedStoreLocked` without a key. */
  putMessages(batch: MessageBatch, rows: readonly MessageRows[]): void;
  /** The note ids with a row, and the version of the note each was made from. */
  noteVersions(): ReadonlyMap<number, number>;
  putNote(id: number, noteVersion: number, payload: Payload): void;
  /** Drops the note rows for ids other than `live`; answers how many went. */
  keepNotes(live: ReadonlySet<number>): number;
  /** The newest `limit` rows of the messages, newest first, by key (`seq * PARTS_PER_MESSAGE + part`), with the version each is at: read without opening any. */
  messageKeys(limit: number): Map<number, number>;
  /** Opens the rows of `keys` and hands each payload to `visit` with its version; a row that is gone is left out, one that will not open is told to `unreadable`. Opening a row is the cost of a search. */
  openMessages(keys: readonly number[], visit: (key: number, version: number, payload: Payload) => void, unreadable?: (key: number) => void): number;
  scanNotes(visit: (id: number, payload: Payload) => void): number;
  /** The item numbers with a row, and the `updatedAt` of the item each was made from. */
  journalVersions(): ReadonlyMap<number, number>;
  /** The item numbers that have a row. */
  journalVectorsHeld(): ReadonlySet<number>;
  /** Puts the row of a journal item made from its words as of `updatedAt`, replacing the one there (a new version). Throws `SealedStoreLocked` without a key. */
  putJournal(seq: number, updatedAt: number, payload: Payload): void;
  /** Drops the journal rows for item numbers other than `live`; answers how many went. */
  keepJournal(live: ReadonlySet<number>): number;
  /** Opens every journal row and hands each payload to `visit`; a row that will not open is dropped (it is derived). */
  scanJournal(visit: (seq: number, payload: Payload) => void): number;
  /** How much is indexed, in numbers: messages with rows, rows, notes, journal items. */
  counts(): { readonly messages: number; readonly parts: number; readonly notes: number; readonly journal: number };
  /** Whether messages are still waiting to be indexed, without opening any. */
  behind(): boolean;
  /** How many messages are still to index, at most `limit`: every one not waiting to be sealed when no pass has begun yet, else those the next passes would take. */
  pendingCount(limit: number): number;
}

type Row = Record<string, SqlStorageValue>;

export class SealedMemoryIndex implements MemoryIndexStore {
  readonly #storage: DurableObjectStorage;
  readonly #sealer: RowSealer;
  readonly #recordId: (local: string) => string;
  /** The error a write or a read throws without a key: the store's own, which callers know. */
  readonly #locked: () => Error;
  /** Whether the store under it is a dev user's plaintext one, whose transcript has no rows waiting to be sealed and whose notes count their edits in `version`. */
  readonly #plain: boolean;

  constructor(
    storage: DurableObjectStorage,
    sealer: RowSealer,
    recordId: (local: string) => string,
    locked: () => Error,
    store: { readonly plain: boolean } = { plain: false },
  ) {
    this.#storage = storage;
    this.#sealer = sealer;
    this.#recordId = recordId;
    this.#locked = locked;
    this.#plain = store.plain;
    storage.sql.exec(SCHEMA);
  }

  #state(): State | undefined {
    const held: unknown = this.#storage.kv.get(STATE_KEY);
    if (typeof held !== "object" || held === null || typeof (held as State).model !== "string") {
      return undefined;
    }
    return held as State;
  }

  #setState(state: State): void {
    this.#storage.kv.put(STATE_KEY, state);
  }

  usingModel(model: string): boolean {
    const state = this.#state();
    if (state?.model === model) {
      return false;
    }
    const { sql } = this.#storage;
    this.#storage.transactionSync(() => {
      sql.exec("DELETE FROM memory_messages");
      sql.exec("DELETE FROM memory_notes");
      sql.exec("DELETE FROM memory_journal");
      this.#setState({ model });
    });
    return state !== undefined;
  }

  pending(limit: number): MessageBatch {
    const state = this.#state();
    if (state === undefined || limit <= 0) {
      return { seqs: [], range: "top" };
    }
    const { sql } = this.#storage;
    const missing = this.#missing();
    if (state.settled !== undefined) {
      const seqs = sql
        .exec(`SELECT t.seq FROM transcript t WHERE t.seq > ? AND ${missing} ORDER BY t.seq DESC LIMIT ?`, state.settled, limit)
        .toArray()
        .map((row) => integer(row.seq));
      if (seqs.length < limit && this.#nothingWaits()) {
        const latest = integer(sql.exec("SELECT COALESCE(MAX(seq), 0) AS seq FROM transcript").one().seq);
        // Nothing below this is still to do, and nothing waits to be sealed beneath it: the next look starts above it.
        if (seqs.length === 0 && latest > state.settled) {
          this.#setState({ ...state, settled: latest });
        }
      }
      return { seqs, range: "top" };
    }
    const from = state.from ?? integer(sql.exec("SELECT COALESCE(MAX(seq), 0) AS seq FROM transcript").one().seq);
    const below = state.below ?? from + 1;
    const seqs = sql
      .exec(`SELECT t.seq FROM transcript t WHERE t.seq < ? AND ${missing} ORDER BY t.seq DESC LIMIT ?`, below, limit)
      .toArray()
      .map((row) => integer(row.seq));
    if (seqs.length === 0) {
      // The first sweep reached the bottom: from here the top range looks after what comes.
      this.#setState({ model: state.model, settled: from });
      return this.pending(limit);
    }
    if (state.from === undefined) {
      this.#setState({ ...state, from, below });
    }
    return { seqs, range: "sweep" };
  }

  /** The rows of the transcript no pass has looked at: no mark of part 0, and (sealed) not waiting to be sealed. */
  #missing(): string {
    return `NOT EXISTS (SELECT 1 FROM memory_messages m WHERE m.seq = t.seq AND m.part = 0)${this.#plain ? "" : " AND t.waiting = 0"}`;
  }

  /** Whether no row of the transcript waits to be sealed: never one in a plaintext store. */
  #nothingWaits(): boolean {
    return this.#plain || this.#storage.sql.exec("SELECT 1 FROM transcript WHERE waiting = 1 LIMIT 1").toArray().length === 0;
  }

  putMessages(batch: MessageBatch, rows: readonly MessageRows[]): void {
    if (!this.#sealer.unlocked) {
      throw this.#locked();
    }
    const { sql } = this.#storage;
    this.#storage.transactionSync(() => {
      for (const { seq, parts } of rows) {
        sql.exec("DELETE FROM memory_messages WHERE seq = ?", seq);
        if (parts.length === 0) {
          // A message with nothing worth finding still gets its mark, so the pass does not come back to it.
          sql.exec(
            "INSERT INTO memory_messages (seq, part, version, record, sealed) SELECT ?, 0, 1, ?, NULL WHERE EXISTS (SELECT 1 FROM transcript WHERE seq = ?)",
            seq,
            this.#recordId(`i${seq}.0`),
            seq,
          );
          continue;
        }
        parts.forEach((payload, part) => {
          const record = this.#recordId(`i${seq}.${part}`);
          const sealed = this.#sealer.seal(messageContext(record, 1), encodePayload(payload));
          sql.exec(
            "INSERT INTO memory_messages (seq, part, version, record, sealed) SELECT ?, ?, 1, ?, ? WHERE EXISTS (SELECT 1 FROM transcript WHERE seq = ?)",
            seq,
            part,
            record,
            buffer(sealed),
            seq,
          );
        });
      }
      const state = this.#state();
      if (state === undefined) {
        return;
      }
      if (batch.range === "sweep" && state.settled === undefined && batch.seqs.length > 0) {
        this.#setState({ ...state, below: Math.min(...batch.seqs) });
      }
    });
  }

  noteVersions(): ReadonlyMap<number, number> {
    return new Map(
      this.#storage.sql
        .exec("SELECT id, note_version FROM memory_notes")
        .toArray()
        .map((row) => [integer(row.id), integer(row.note_version)] as const),
    );
  }

  putNote(id: number, noteVersion: number, payload: Payload): void {
    if (!this.#sealer.unlocked) {
      throw this.#locked();
    }
    const record = this.#recordId(`in${id}`);
    const before = this.#storage.sql.exec("SELECT version FROM memory_notes WHERE id = ?", id).toArray()[0];
    const version = before === undefined ? 1 : integer(before.version) + 1;
    const sealed = this.#sealer.seal(noteContext(record, version), encodePayload(payload));
    // Only for a note still kept at the version that was embedded: the call took a while, and a note forgotten or edited since must not get its words back.
    this.#storage.sql.exec(
      `INSERT OR REPLACE INTO memory_notes (id, note_version, version, record, sealed) SELECT ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM notes WHERE id = ? AND ${this.#plain ? "version" : "rev"} = ? AND gone IS NULL)`,
      id,
      noteVersion,
      version,
      record,
      buffer(sealed),
      id,
      noteVersion,
    );
  }

  keepNotes(live: ReadonlySet<number>): number {
    const { sql } = this.#storage;
    const gone = sql
      .exec("SELECT id FROM memory_notes")
      .toArray()
      .map((row) => integer(row.id))
      .filter((id) => !live.has(id));
    for (const id of gone) {
      sql.exec("DELETE FROM memory_notes WHERE id = ?", id);
    }
    return gone.length;
  }

  journalVersions(): ReadonlyMap<number, number> {
    return new Map(
      this.#storage.sql
        .exec("SELECT id, item_version FROM memory_journal")
        .toArray()
        .map((row) => [integer(row.id), integer(row.item_version)] as const),
    );
  }

  journalVectorsHeld(): ReadonlySet<number> {
    return new Set(this.journalVersions().keys());
  }

  putJournal(seq: number, updatedAt: number, payload: Payload): void {
    if (!this.#sealer.unlocked) {
      throw this.#locked();
    }
    const record = this.#recordId(`ij${seq}`);
    const before = this.#storage.sql.exec("SELECT version FROM memory_journal WHERE id = ?", seq).toArray()[0];
    const version = before === undefined ? 1 : integer(before.version) + 1;
    const sealed = this.#sealer.seal(journalContext(record, version), encodePayload(payload));
    this.#storage.sql.exec(
      "INSERT OR REPLACE INTO memory_journal (id, item_version, version, record, sealed) VALUES (?, ?, ?, ?, ?)",
      seq,
      updatedAt,
      version,
      record,
      buffer(sealed),
    );
  }

  keepJournal(live: ReadonlySet<number>): number {
    const { sql } = this.#storage;
    const gone = sql
      .exec("SELECT id FROM memory_journal")
      .toArray()
      .map((row) => integer(row.id))
      .filter((id) => !live.has(id));
    for (const id of gone) {
      sql.exec("DELETE FROM memory_journal WHERE id = ?", id);
    }
    return gone.length;
  }

  scanJournal(visit: (seq: number, payload: Payload) => void): number {
    let opened = 0;
    for (const row of this.#storage.sql.exec("SELECT id, version, record, sealed FROM memory_journal ORDER BY id").toArray()) {
      const payload = this.#open(journalContext(this.#recordId(`ij${integer(row.id)}`), integer(row.version)), row);
      if (payload !== undefined) {
        visit(integer(row.id), payload);
        opened += 1;
      } else {
        this.#storage.sql.exec("DELETE FROM memory_journal WHERE id = ?", integer(row.id));
      }
    }
    return opened;
  }

  messageKeys(limit: number): Map<number, number> {
    const live = new Map<number, number>();
    for (const row of this.#storage.sql
      .exec("SELECT seq, part, version FROM memory_messages WHERE sealed IS NOT NULL ORDER BY seq DESC, part DESC LIMIT ?", limit)
      .toArray()) {
      live.set(integer(row.seq) * PARTS_PER_MESSAGE + integer(row.part), integer(row.version));
    }
    return live;
  }

  openMessages(keys: readonly number[], visit: (key: number, version: number, payload: Payload) => void, unreadable?: (key: number) => void): number {
    let opened = 0;
    for (const key of keys) {
      const seq = Math.floor(key / PARTS_PER_MESSAGE);
      const part = key % PARTS_PER_MESSAGE;
      const row = this.#storage.sql
        .exec("SELECT version, record, sealed FROM memory_messages WHERE seq = ? AND part = ? AND sealed IS NOT NULL", seq, part)
        .toArray()[0];
      const payload = row === undefined ? undefined : this.#open(messageContext(this.#recordId(`i${seq}.${part}`), integer(row.version)), row);
      if (row !== undefined && payload !== undefined) {
        visit(key, integer(row.version), payload);
        opened += 1;
      } else if (row !== undefined) {
        unreadable?.(key);
      }
    }
    return opened;
  }

  scanNotes(visit: (id: number, payload: Payload) => void): number {
    let opened = 0;
    for (const row of this.#storage.sql.exec("SELECT id, version, record, sealed FROM memory_notes ORDER BY id").toArray()) {
      const payload = this.#open(noteContext(this.#recordId(`in${integer(row.id)}`), integer(row.version)), row);
      if (payload !== undefined) {
        visit(integer(row.id), payload);
        opened += 1;
      } else {
        // A row that will not open is derived: it goes, and the pass makes it again from the note's words.
        this.#storage.sql.exec("DELETE FROM memory_notes WHERE id = ?", integer(row.id));
      }
    }
    return opened;
  }

  /**
   * The payload of a row, or undefined when it will not open (damaged, or sealed under keys this session does not name). The seal is bound to the slot
   * the row is read from, never to the id it stores, so a row moved to another message's or note's slot does not open.
   */
  #open(ctx: RowContext, row: Row): Payload | undefined {
    try {
      return decodePayload(this.#sealer.open(ctx, blob(row.sealed)));
    } catch (error) {
      if (!this.#sealer.unlocked) {
        throw error;
      }
      return undefined;
    }
  }

  counts(): { readonly messages: number; readonly parts: number; readonly notes: number; readonly journal: number } {
    const { sql } = this.#storage;
    return {
      messages: integer(sql.exec("SELECT COUNT(*) AS n FROM memory_messages WHERE part = 0").one().n),
      parts: integer(sql.exec("SELECT COUNT(*) AS n FROM memory_messages WHERE sealed IS NOT NULL").one().n),
      notes: integer(sql.exec("SELECT COUNT(*) AS n FROM memory_notes").one().n),
      journal: integer(sql.exec("SELECT COUNT(*) AS n FROM memory_journal").one().n),
    };
  }

  behind(): boolean {
    return this.pending(1).seqs.length > 0;
  }

  pendingCount(limit: number): number {
    if (this.#state() !== undefined) {
      return this.pending(limit).seqs.length;
    }
    const waiting = this.#plain ? "" : " WHERE waiting = 0";
    return Math.min(limit, integer(this.#storage.sql.exec(`SELECT COUNT(*) AS n FROM transcript${waiting}`).one().n));
  }
}

/** A row sealer that seals nothing: a dev user's plaintext Sylo keeps test data alone, in the clear like the rest of its store. */
const PLAIN_ROWS: RowSealer = Object.freeze({
  unlocked: true,
  seal: (_ctx: RowContext, plaintext: Uint8Array) => plaintext,
  open: (_ctx: RowContext, envelope: Uint8Array) => envelope,
});

/**
 * The index of a dev user's plaintext Sylo (local only, `DEV_MEMORY_INDEX`): the same rows and passes as an account's, its payloads kept as they are, over a transcript
 * that seals nothing and so has nothing waiting. It lets a local bench search by meaning as an account's Sylo does.
 */
export function plainMemoryIndex(storage: DurableObjectStorage): SealedMemoryIndex {
  return new SealedMemoryIndex(
    storage,
    PLAIN_ROWS,
    (local) => local,
    () => new Error("a plaintext index is never locked"),
    { plain: true },
  );
}

/** A message's row is sealed in the conversation's scope, a note's in the core's: the scope and kind are written out where the context is made. */
function messageContext(record: string, version: number): RowContext {
  return { use: "record", scope: "conversation", kind: "memory-index", id: record, version };
}

function noteContext(record: string, version: number): RowContext {
  return { use: "record", scope: "core", kind: "memory-index-note", id: record, version };
}

/** A journal item's row is sealed in the core's scope, as a note's is. */
function journalContext(record: string, version: number): RowContext {
  return { use: "record", scope: "core", kind: "memory-index-journal", id: record, version };
}
