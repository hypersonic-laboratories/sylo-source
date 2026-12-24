// The records of what two people's Sylos sent each other with words (the people spec, rule 68): one sealed record for each `request` and `ask`, sent or received, and
// beside it a row in the clear with no word and no kind, by which a Sylo expires, counts and deletes without a key. `people_items` is the person's own, which a package
// carries and the backend keeps a copy of; the rows are this object's, made again from the records.
import { decodeBase64url } from "@sylo/protocol/base64url";
import { type PeerItemRecord, peerItemRecordSchema } from "@sylo/protocol/client/requests";
import type { RecordContext, RecordCopies } from "./sealed-store.ts";
import type { SyloKeys } from "./sylo-keys.ts";

export const PEER_ITEM_KIND = "peer-item";

const RECORDS = `
  CREATE TABLE IF NOT EXISTS people_items (
    id TEXT PRIMARY KEY,
    version INTEGER NOT NULL,
    sealed BLOB NOT NULL
  );
`;
const ROWS = `
  CREATE TABLE IF NOT EXISTS peer_cards (
    record TEXT PRIMARY KEY,
    version INTEGER NOT NULL,
    way TEXT NOT NULL CHECK (way IN ('in', 'out')),
    account BLOB NOT NULL,
    item BLOB NOT NULL,
    kept INTEGER NOT NULL,
    at INTEGER,
    exp INTEGER,
    state TEXT NOT NULL,
    closed INTEGER,
    size INTEGER NOT NULL,
    noted INTEGER NOT NULL CHECK (noted IN (0, 1)),
    answer TEXT CHECK (answer IN ('sending', 'sent', 'failed'))
  );
`;

/** The table of the sealed records alone: the one a package carries. */
export function makeItemRecords(sql: SqlStorage): void {
  sql.exec(RECORDS);
}

/** The records and the rows beside them, made where they aren't, and brought forward where an earlier build made them. */
export function makeRecordTables(sql: SqlStorage): void {
  makeItemRecords(sql);
  sql.exec(ROWS);
  const columns = sql.exec("PRAGMA table_info(peer_cards)").toArray();
  if (!columns.some((column) => column.name === "answer")) {
    sql.exec("ALTER TABLE peer_cards ADD COLUMN answer TEXT CHECK (answer IN ('sending', 'sent', 'failed'))");
  }
}

export function peerItemContext(id: string, version: number): RecordContext {
  return { use: "record", scope: "core", kind: PEER_ITEM_KIND, id, version };
}

/** Bytes as SQLite takes a BLOB: a buffer of exactly these bytes. */
export const blob = (value: Uint8Array): ArrayBuffer => value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength) as ArrayBuffer;
export const bytes = (value: unknown): Uint8Array => new Uint8Array(value as ArrayBuffer);
export const decoded = (text: string): Uint8Array => decodeBase64url(text) ?? new Uint8Array();
export const newId = (): Uint8Array => crypto.getRandomValues(new Uint8Array(16));

const encoder = new TextEncoder();

export interface RecordsHost {
  readonly storage: DurableObjectStorage;
  readonly keys: Pick<SyloKeys, "seal" | "open">;
  readonly copies: RecordCopies | undefined;
}

export class PeerRecords {
  readonly #host: RecordsHost;
  readonly #sql: SqlStorage;
  /** Records that don't open under the keys held now, so they are not tried at every pass; in memory, so a restart tries them again. */
  readonly #unread = new Set<string>();
  /** The records written or deleted since the devices were last told (`changes`), and who tells them. */
  #touched = new Set<string>();
  #told: (() => void) | undefined;
  /** Whether that call is on its way: apart from what is touched, which stays when a call fails. */
  #queued: boolean = false;

  constructor(host: RecordsHost) {
    this.#host = host;
    this.#sql = host.storage.sql;
  }

  /** Calls `told` once for the records a step of this object's changed, when that step is done: a write that was undone meanwhile is found undone. */
  watch(told: () => void): void {
    this.#told = told;
  }

  /** A card changed, by its record or by what is kept beside it. */
  touch(id: string): void {
    this.#touched.add(id);
    if (this.#queued || this.#told === undefined) {
      return;
    }
    this.#queued = true;
    queueMicrotask(() => {
      this.#queued = false;
      this.#told?.();
    });
  }

  /** The records that changed since the last call. */
  changes(): ReadonlySet<string> {
    const touched = this.#touched;
    this.#touched = new Set();
    return touched;
  }

  has(id: string): boolean {
    return this.#sql.exec("SELECT 1 FROM people_items WHERE id = ?", id).toArray().length > 0;
  }

  read(id: string): PeerItemRecord | undefined {
    const row = this.#sql.exec("SELECT version, sealed FROM people_items WHERE id = ?", id).toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    try {
      const parsed = peerItemRecordSchema.safeParse(
        JSON.parse(new TextDecoder().decode(this.#host.keys.open(peerItemContext(id, Number(row.version)), bytes(row.sealed)))),
      );
      return parsed.success ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }

  /** Writes a record at its next version, its row beside it and its copy for the backend: one step, in the caller's transaction. */
  write(id: string, record: PeerItemRecord): void {
    const before = this.#sql.exec("SELECT version FROM people_items WHERE id = ?", id).toArray()[0];
    const version = Number(before?.version ?? 0) + 1;
    const context = peerItemContext(id, version);
    const sealed = this.#host.keys.seal(context, encoder.encode(JSON.stringify(peerItemRecordSchema.parse(record))));
    this.#sql.exec("INSERT OR REPLACE INTO people_items (id, version, sealed) VALUES (?, ?, ?)", id, version, blob(sealed));
    this.#row(id, version, record, sealed.length);
    this.#host.copies?.put(context, sealed);
    this.touch(id);
  }

  /** Deletes a record with its row and the backend's copy, in the caller's transaction. It needs no key. */
  drop(id: string): void {
    const kept = this.#sql.exec("SELECT version FROM people_items WHERE id = ?", id).toArray()[0];
    this.#sql.exec("DELETE FROM people_items WHERE id = ?", id);
    this.#sql.exec("DELETE FROM peer_cards WHERE record = ?", id);
    if (kept !== undefined) {
      this.#host.copies?.drop(peerItemContext(id, Number(kept.version)));
      this.touch(id);
    }
  }

  /** The rows of the records that have none (rule 68): after a move, an import or a reinstall. Gives each record it made one for. */
  remake(): { readonly id: string; readonly record: PeerItemRecord }[] {
    const made: { readonly id: string; readonly record: PeerItemRecord }[] = [];
    for (const row of this.#sql
      .exec("SELECT id, version, length(sealed) AS size FROM people_items WHERE id NOT IN (SELECT record FROM peer_cards)")
      .toArray()) {
      const id = String(row.id);
      const record = this.#unread.has(id) ? undefined : this.read(id);
      if (record === undefined) {
        this.#unread.add(id);
        continue;
      }
      this.#row(id, Number(row.version), record, Number(row.size));
      made.push({ id, record });
    }
    return made;
  }

  /** Records the backend kept, after this storage was lost: taken where none is held under their id. */
  restore(records: readonly { readonly record: string; readonly version: number; readonly envelope: Uint8Array }[]): void {
    for (const { record, version, envelope } of records) {
      this.#sql.exec("INSERT OR IGNORE INTO people_items (id, version, sealed) VALUES (?, ?, ?)", record, version, blob(envelope));
    }
    this.#unread.clear();
  }

  #row(id: string, version: number, record: PeerItemRecord, size: number): void {
    this.#sql.exec(
      "INSERT OR REPLACE INTO peer_cards (record, version, way, account, item, kept, at, exp, state, closed, size, noted, answer) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)",
      id,
      version,
      record.way,
      blob(decoded(record.account)),
      blob(decoded(record.item.id)),
      record.made,
      record.item.at ?? null,
      record.item.exp ?? null,
      record.state,
      record.closed ?? null,
      size,
      record.way === "in" ? (record.answer?.state ?? null) : null,
    );
  }
}

/** A record by the id of the item it was made for, one way, of one account. */
export function recordOf(sql: SqlStorage, way: "in" | "out", account: Uint8Array, item: Uint8Array): string | undefined {
  const row = sql.exec("SELECT record FROM peer_cards WHERE way = ? AND account = ? AND item = ?", way, blob(account), blob(item)).toArray()[0];
  return row === undefined ? undefined : String(row.record);
}
