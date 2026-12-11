// The chats list your Sylo keeps (client protocol, rules 1105 to 1107, capability `chats`): an entry for every chat but the main one, with its kind, its
// id, when it began (`made`), its newest message (`last`) and when the entry last changed. The title, pin and archive stay where rule 90 keeps them
// (`SideThreadStore`) and are read beside the entry. In a sealed store each entry is sealed under `conversation` in this object's storage only, never in
// the outbox, as titles, pins and archives are (rule 91); in the clear beside it are only its kind, its id and its three times, which the transcript
// already holds in the clear for every message (its `thread` and `at`). So are the backfill's record and the place it reached, sealed the same way.
//
// Entries follow the transcript rather than every place that stores a message: `catchUp` reads the side threads' messages stored since it last ran (in the
// clear: their thread and time), and writes or moves each one's entry. The first run is the backfill (rule 1107): it starts from the first message and
// also writes an entry for a thread that has a mark and no message. Running it again is harmless (each entry keeps the earliest `made` and the
// latest `last`), so a run whose record doesn't open starts over. It needs keys; without them a store holds what would change an entry until a session
// brings them.

import type { SideThread, SideThreadStore } from "@sylo/loop/store";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { ChatKind } from "@sylo/protocol/client/frames";
import type { Log } from "./log.ts";
import type { RecordContext } from "./sealed-store.ts";
import { blob, buffer, integer, string } from "./sql-values.ts";

/** A record's version, or 0 where the column is empty: no record has version 0, so it opens nothing. */
function versionOf(value: SqlStorageValue | undefined): number {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : 0;
}

/** A column that may be empty, as text: empty reads as no record, which opens nothing. */
function optionalString(value: SqlStorageValue | undefined): string {
  return typeof value === "string" ? value : "";
}

/** The record kinds the entries and the backfill's record are sealed under: fixed words, never content (backend API spec, rule 30). */
export const CHAT_RECORD_KIND = "chat";
export const CHATS_STATE_RECORD_KIND = "chats-state";

/** The tables this store writes, for the checks that read all of the object's storage. */
export const CHAT_TABLES = ["chats", "chats_state"] as const;

/** The same in a sealed store and in the plain one: a plain store leaves `record`, `version` and `sealed` empty. */
export const CHAT_SCHEMA = `
  CREATE TABLE IF NOT EXISTS chats (
    kind TEXT NOT NULL,
    id TEXT NOT NULL,
    made INTEGER NOT NULL,
    last INTEGER NOT NULL,
    at INTEGER NOT NULL,
    record TEXT UNIQUE,
    version INTEGER,
    sealed BLOB,
    PRIMARY KEY (kind, id)
  );
  CREATE INDEX IF NOT EXISTS chats_by_last ON chats (last DESC, id DESC, kind DESC);
  CREATE TABLE IF NOT EXISTS chats_state (id INTEGER PRIMARY KEY CHECK (id = 1), seq INTEGER NOT NULL, record TEXT, version INTEGER, sealed BLOB);
`;

/** One chat entry as kept, without what rule 90 keeps. */
export interface ChatRow {
  readonly kind: ChatKind;
  readonly id: string;
  readonly made: number;
  readonly last: number;
  readonly at: number;
}

/** One chat entry with the title, pin and archive rule 90 keeps; `at` is when either last changed. */
export interface Chat extends ChatRow {
  readonly title?: string;
  readonly pinned: boolean;
  readonly archived: boolean;
}

/** Where a page of the list starts: after the entry with this `last` and `id` (rule 1106). */
export interface ChatsBefore {
  readonly last: number;
  readonly id: string;
}

/** What a sealed store gives the entries: its sealing of a record, which throws without a key. */
export interface ChatSealing {
  readonly sealer: { readonly unlocked: boolean };
  sealJson(ctx: RecordContext, value: unknown): Uint8Array;
  openJson(ctx: RecordContext, envelope: SqlStorageValue | Uint8Array | undefined): Record<string, unknown>;
  /** Throws, as the sealed store does, when no key is held. */
  needKey(): void;
}

export interface ChatEntryStore {
  /** Whether the backfill is done (rule 1107): false in a sealed store without keys, or where its record doesn't open. */
  done(): boolean;
  /**
   * Writes and moves the entries for the side threads' messages stored since the last run; the first run is the backfill. Answers how many entries it
   * wrote. Throws without keys in a sealed store, keeping nothing.
   */
  catchUp(now: number): number;
  /** Up to `limit` entries after `before` (or from the newest), newest `last` first, ties by id; `more` when any follow. */
  page(limit: number, before?: ChatsBefore): { readonly rows: readonly ChatRow[]; readonly more: boolean };
  /** One entry, or none. */
  get(kind: ChatKind, id: string): ChatRow | undefined;
  /**
   * Gives a side thread that has no entry one beginning and ending at `at`, its mark's time, as the backfill does for a thread with a mark and no message
   * (rule 1107). Whether it wrote one. Throws without keys in a sealed store.
   */
  mark(thread: string, at: number, now: number): boolean;
  /**
   * Fits a side thread's entry to the messages it has left, once one is deleted: the first and newest left, or its mark's time where none is, or no entry
   * where it has neither. Runs in the caller's step, so no deleted message's time outlives it. Throws without keys in a sealed store.
   */
  refit(thread: string, now: number): void;
}

type Row = Record<string, SqlStorageValue>;

const COLUMNS = "kind, id, made, last, at, record, version, sealed";

/** The entries over the tables a store already has (`transcript`, `threads`), sealed where `sealing` is given. */
export class ChatEntries implements ChatEntryStore {
  readonly #storage: DurableObjectStorage;
  readonly #sealing: ChatSealing | undefined;
  readonly #log: Log;
  /**
   * The backfill's sealed record as it last opened or was written, so a run with nothing new (one for each change told, and each sync) reads the row and
   * opens nothing: the row is opened again whenever any of it differs, so a record written over or damaged is still read as not there. It holds while a
   * store's `conversation` key never changes, as today (only this object writes its storage, and a run first checks keys are there); were a later
   * session to bring a different key, this would have to go with the old one, or the record would be taken as read and no backfill run under the new.
   */
  #stateOpened: { readonly seq: number; readonly record: string; readonly version: number; readonly sealed: Uint8Array } | undefined;

  constructor(storage: DurableObjectStorage, sealing: ChatSealing | undefined, log: Log) {
    this.#storage = storage;
    this.#sealing = sealing;
    this.#log = log;
  }

  done(): boolean {
    if (this.#sealing !== undefined && !this.#sealing.sealer.unlocked) {
      return false;
    }
    return this.#state() !== undefined;
  }

  catchUp(now: number): number {
    const { sql } = this.#storage;
    return this.#storage.transactionSync(() => {
      this.#sealing?.needKey();
      const state = this.#state();
      const top = integer(sql.exec("SELECT coalesce(max(seq), 0) AS top FROM transcript").one().top);
      // A transcript that started over below the place reached is read again from its start: each entry keeps its earliest and latest times.
      const from = state === undefined || state > top ? 0 : state;
      if (state !== undefined && from === top) {
        return 0;
      }
      const threads = sql
        .exec("SELECT thread, min(at) AS made, max(at) AS last FROM transcript WHERE seq > ? AND thread IS NOT NULL GROUP BY thread", from)
        .toArray()
        .map((row) => ({ thread: string(row.thread), made: integer(row.made), last: integer(row.last) }));
      // The backfill: a thread with a mark and no message begins and ends at its mark (rule 1107). Read after the messages' entries are written.
      const marks = (): { thread: string; made: number; last: number }[] =>
        state === undefined
          ? sql
              .exec("SELECT thread, at FROM threads WHERE thread NOT IN (SELECT id FROM chats WHERE kind = 'side')")
              .toArray()
              .map((row) => ({ thread: string(row.thread), made: integer(row.at), last: integer(row.at) }))
          : [];
      const wrote = this.#writeAll(threads, now) + this.#writeAll(marks(), now);
      this.#keepState(top);
      return wrote;
    });
  }

  /** Writes a side entry for each, answering how many changed. */
  #writeAll(threads: readonly { readonly thread: string; readonly made: number; readonly last: number }[], now: number): number {
    return threads.filter(({ thread, made, last }) => this.#write("side", thread, made, last, now)).length;
  }

  page(limit: number, before?: ChatsBefore): { readonly rows: readonly ChatRow[]; readonly more: boolean } {
    const { sql } = this.#storage;
    const found =
      before === undefined
        ? sql.exec(`SELECT ${COLUMNS} FROM chats ORDER BY last DESC, id DESC, kind DESC LIMIT ?`, limit + 1).toArray()
        : sql
            .exec(
              `SELECT ${COLUMNS} FROM chats WHERE last < ? OR (last = ? AND id < ?) ORDER BY last DESC, id DESC, kind DESC LIMIT ?`,
              before.last,
              before.last,
              before.id,
              limit + 1,
            )
            .toArray();
    const rows = found.slice(0, limit).flatMap((row) => this.#read(row) ?? []);
    return { rows, more: found.length > limit };
  }

  get(kind: ChatKind, id: string): ChatRow | undefined {
    const row = this.#storage.sql.exec(`SELECT ${COLUMNS} FROM chats WHERE kind = ? AND id = ?`, kind, id).toArray()[0];
    return row === undefined ? undefined : this.#read(row);
  }

  mark(thread: string, at: number, now: number): boolean {
    return this.#storage.transactionSync(() => {
      this.#sealing?.needKey();
      if (this.get("side", thread) !== undefined) {
        return false;
      }
      // A thread whose messages the entries haven't read yet begins at its first message, as the run that reads them would write it.
      const span = this.#span(thread);
      return this.#write("side", thread, span?.made ?? at, span?.last ?? at, now);
    });
  }

  refit(thread: string, now: number): void {
    const { sql } = this.#storage;
    if (sql.exec("SELECT 1 FROM chats WHERE kind = 'side' AND id = ?", thread).toArray().length === 0) {
      return;
    }
    this.#sealing?.needKey();
    const span = this.#span(thread);
    if (span !== undefined) {
      this.#write("side", thread, span.made, span.last, now, true);
      return;
    }
    // No message left: a thread with a mark stays listed at the mark's time (which `threads` holds in the clear), as the backfill lists one (rule 1107).
    const mark = sql.exec("SELECT at FROM threads WHERE thread = ?", thread).toArray()[0];
    if (mark === undefined) {
      sql.exec("DELETE FROM chats WHERE kind = 'side' AND id = ?", thread);
      return;
    }
    this.#write("side", thread, integer(mark.at), integer(mark.at), now, true);
  }

  /** The first and newest of a side thread's messages stored, or none where it has none. */
  #span(thread: string): { readonly made: number; readonly last: number } | undefined {
    const row = this.#storage.sql.exec("SELECT min(at) AS made, max(at) AS last FROM transcript WHERE thread = ?", thread).one();
    return row.made === null || row.made === undefined ? undefined : { made: integer(row.made), last: integer(row.last) };
  }

  /**
   * Writes an entry beginning at `made` and ending at `last`, over the one kept: the earliest beginning and the latest end, or exactly these where `exact`.
   * Whether it changed.
   */
  #write(kind: ChatKind, id: string, made: number, last: number, now: number, exact = false): boolean {
    const { sql } = this.#storage;
    const before = sql.exec(`SELECT ${COLUMNS} FROM chats WHERE kind = ? AND id = ?`, kind, id).toArray()[0];
    const was = before === undefined ? undefined : this.#read(before);
    // An entry kept that doesn't open (damaged, or written over) is rebuilt from all of its thread's messages, not only those read this run, so its
    // beginning stays its first message's.
    const whole = before !== undefined && was === undefined && kind === "side" ? this.#span(id) : undefined;
    const base = exact ? undefined : (was ?? whole);
    const next = { made: Math.min(base?.made ?? made, made), last: Math.max(base?.last ?? last, last) };
    if (was !== undefined && was.made === next.made && was.last === next.last) {
      return false;
    }
    const at = Math.max(now, was?.at ?? 0);
    if (this.#sealing === undefined) {
      sql.exec("INSERT OR REPLACE INTO chats (kind, id, made, last, at) VALUES (?, ?, ?, ?, ?)", kind, id, next.made, next.last, at);
      return true;
    }
    // The record's id is random, never the chat's: a thread erased and written in again starts a record of its own.
    const record = before === undefined || before.record === null ? encodeBase64url(crypto.getRandomValues(new Uint8Array(16))) : string(before.record);
    const version = before === undefined || before.version === null ? 1 : integer(before.version) + 1;
    const sealed = this.#sealing.sealJson(chatContext(record, version), { v: 1, kind, id, made: next.made, last: next.last });
    sql.exec(`INSERT OR REPLACE INTO chats (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, kind, id, next.made, next.last, at, record, version, buffer(sealed));
    return true;
  }

  /** A row's entry, or undefined, with a log, for one whose sealed payload says other than its columns. */
  #read(row: Row): ChatRow | undefined {
    const kind = string(row.kind);
    if (kind !== "side" && kind !== "group" && kind !== "direct") {
      return undefined;
    }
    const entry: ChatRow = { kind, id: string(row.id), made: integer(row.made), last: integer(row.last), at: integer(row.at) };
    if (this.#sealing === undefined) {
      return entry;
    }
    const payload = this.#opened(chatContext(optionalString(row.record), versionOf(row.version)), row.sealed);
    // The context names the record, not the chat: a payload of another chat, or of other times, is nothing of this one's.
    if (payload === undefined || payload.kind !== entry.kind || payload.id !== entry.id || payload.made !== entry.made || payload.last !== entry.last) {
      this.#log("chat.unread", {});
      return undefined;
    }
    return entry;
  }

  /** The place in the transcript the entries reached, once the backfill is done; none before, or where its sealed record says otherwise. */
  #state(): number | undefined {
    const row = this.#storage.sql.exec("SELECT seq, record, version, sealed FROM chats_state WHERE id = 1").toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    const seq = integer(row.seq);
    if (this.#sealing === undefined) {
      return seq;
    }
    const record = optionalString(row.record);
    const version = versionOf(row.version);
    const sealed = row.sealed instanceof ArrayBuffer ? new Uint8Array(row.sealed) : undefined;
    const seen = this.#stateOpened;
    if (
      seen !== undefined &&
      sealed !== undefined &&
      seen.seq === seq &&
      seen.record === record &&
      seen.version === version &&
      sameBytes(seen.sealed, sealed)
    ) {
      return seq;
    }
    this.#stateOpened = undefined;
    const payload = this.#opened(stateContext(record, version), row.sealed);
    if (payload === undefined || payload.done !== true || payload.seq !== seq) {
      this.#log("chats.state_unread", {});
      return undefined;
    }
    if (sealed !== undefined) {
      this.#stateOpened = { seq, record, version, sealed: sealed.slice() };
    }
    return seq;
  }

  /**
   * A sealed record opened, or undefined for one that doesn't open with the keys held (written over, or damaged): it is read as not there, and the next
   * run writes it again. Without keys the throw stands, so nothing is taken for missing that only waits for a session.
   */
  #opened(ctx: RecordContext, sealed: SqlStorageValue | undefined): Record<string, unknown> | undefined {
    const sealing = this.#sealing as ChatSealing;
    try {
      return sealing.openJson(ctx, blob(sealed));
    } catch (error) {
      if (!sealing.sealer.unlocked) {
        throw error;
      }
      return undefined;
    }
  }

  #keepState(seq: number): void {
    const { sql } = this.#storage;
    if (this.#sealing === undefined) {
      sql.exec("INSERT OR REPLACE INTO chats_state (id, seq) VALUES (1, ?)", seq);
      return;
    }
    const before = sql.exec("SELECT record, version FROM chats_state WHERE id = 1").toArray()[0];
    const record = before === undefined || before.record === null ? encodeBase64url(crypto.getRandomValues(new Uint8Array(16))) : string(before.record);
    const version = before === undefined || before.version === null ? 1 : integer(before.version) + 1;
    const sealed = this.#sealing.sealJson(stateContext(record, version), { v: 1, done: true, seq });
    sql.exec("INSERT OR REPLACE INTO chats_state (id, seq, record, version, sealed) VALUES (1, ?, ?, ?, ?)", seq, record, version, buffer(sealed));
    // What was sealed opens: a step undone leaves the row as it was, which then differs from this and is opened again.
    this.#stateOpened = { seq, record, version, sealed: sealed.slice() };
  }
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

function chatContext(record: string, version: number): RecordContext {
  return { use: "record", scope: "conversation", kind: CHAT_RECORD_KIND, id: record, version };
}

function stateContext(record: string, version: number): RecordContext {
  return { use: "record", scope: "conversation", kind: CHATS_STATE_RECORD_KIND, id: record, version };
}

/** An entry with what rule 90 keeps of its thread: `at` is the later of the two changes. */
export function withThread(row: ChatRow, thread: SideThread | undefined): Chat {
  return {
    ...row,
    at: Math.max(row.at, thread?.at ?? 0),
    ...(thread?.title === undefined ? {} : { title: thread.title }),
    pinned: thread?.pinned ?? false,
    archived: thread?.archived ?? false,
  };
}

/** Entries with what rule 90 keeps of each side thread, read from `threads`. */
export async function chatsOf(rows: readonly ChatRow[], threads: SideThreadStore): Promise<Chat[]> {
  const chats: Chat[] = [];
  for (const row of rows) {
    chats.push(withThread(row, row.kind === "side" ? await threads.get(row.id) : undefined));
  }
  return chats;
}
