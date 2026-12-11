// The sealed store of the pictures and files a person attaches (client protocol, rules 554 and 555): one record of `core` for each attachment's
// reference and one for each chunk of each of its parts, kept only in this object's storage, as the feed's pictures are: never in the outbox, so
// the backend holds none. In the clear beside an attachment: its id, when it was kept, the id of the message that named it and the bytes it holds;
// its name, type and size in pixels are sealed with it, and every part is sealed in chunks of at most `ATTACH_CHUNK_BYTES`.
import {
  ATTACH_CHUNK_BYTES,
  type AttachmentPart,
  type AttachmentRef,
  AttachmentRefused,
  type AttachmentStore,
  attachmentBytes,
  checkedAttachment,
  chunksOf,
  hasRoom,
  joinChunks,
  type NewAttachment,
} from "@sylo/loop/attachment-store";
import { attachmentRefSchema } from "@sylo/protocol/client/attachments";
import type { RecordContext, Sealer } from "./sealed-store.ts";

/** The kind of a sealed attachment record: a fixed word, never content (backend API spec, rule 30). */
export const ATTACHMENT_KIND = "attachment";

/** The tables this store writes, for the checks that read all of the object's storage. */
export const ATTACHMENT_TABLES = ["attachments", "attachment_chunks"] as const;

export const ATTACHMENT_SCHEMA = `
  CREATE TABLE IF NOT EXISTS attachments (
    id TEXT PRIMARY KEY,
    at INTEGER NOT NULL,
    by TEXT,
    bytes INTEGER NOT NULL,
    record TEXT NOT NULL UNIQUE,
    version INTEGER NOT NULL,
    sealed BLOB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS attachments_by_message ON attachments (by);
  CREATE INDEX IF NOT EXISTS attachments_by_time ON attachments (at);
  CREATE TABLE IF NOT EXISTS attachment_chunks (
    id TEXT NOT NULL,
    part TEXT NOT NULL CHECK (part IN ('main', 'thumb', 'text')),
    idx INTEGER NOT NULL,
    record TEXT NOT NULL UNIQUE,
    version INTEGER NOT NULL,
    sealed BLOB NOT NULL,
    PRIMARY KEY (id, part, idx)
  );
`;

/** What this store needs of the sealed store's shared part. */
export interface AttachmentRecords {
  readonly storage: DurableObjectStorage;
  readonly sql: SqlStorage;
  readonly sealer: Sealer;
  recordId(local: string | number): string;
  /** Throws, as the sealed store does, when no key is held. */
  needKey(): void;
}

type Row = Record<string, SqlStorageValue>;

const encoder = new TextEncoder();

function context(record: string): RecordContext {
  return { use: "record", scope: "core", kind: ATTACHMENT_KIND, id: record, version: 1 };
}

function buffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.slice().buffer;
}

function blob(value: SqlStorageValue | undefined): Uint8Array {
  if (!(value instanceof ArrayBuffer)) {
    throw new TypeError("expected a blob column");
  }
  return new Uint8Array(value);
}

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

function placeholders(count: number): string {
  return new Array<string>(count).fill("?").join(", ");
}

export class SealedAttachments implements AttachmentStore {
  readonly #records: AttachmentRecords;
  readonly #room: number | undefined;

  /** `room` is the most bytes the person keeps in all (rule 551): none where the place's own disk is the limit. */
  constructor(records: AttachmentRecords, room: number | undefined) {
    this.#records = records;
    this.#room = room;
  }

  async put(input: NewAttachment): Promise<void> {
    const kept = checkedAttachment(input);
    this.#records.needKey();
    const { sql, storage, sealer } = this.#records;
    const id = kept.ref.id;
    storage.transactionSync(() => {
      if (sql.exec("SELECT id FROM attachments WHERE id = ?", id).toArray().length > 0) {
        throw new AttachmentRefused("duplicate");
      }
      const bytes = attachmentBytes(kept);
      if (!hasRoom(this.#held(), bytes, this.#room)) {
        throw new AttachmentRefused("quota");
      }
      const record = this.#records.recordId(`a${id}`);
      sql.exec(
        "INSERT INTO attachments (id, at, by, bytes, record, version, sealed) VALUES (?, ?, NULL, ?, ?, 1, ?)",
        id,
        kept.at,
        bytes,
        record,
        buffer(sealer.seal(context(record), encoder.encode(JSON.stringify({ v: 1, id, ref: kept.ref })))),
      );
      this.#putPart(id, "main", kept.main);
      if (kept.thumb !== undefined) {
        this.#putPart(id, "thumb", kept.thumb);
      }
      if (kept.text !== undefined) {
        this.#putPart(id, "text", encoder.encode(kept.text));
      }
    });
  }

  async refs(ids: readonly string[]): Promise<readonly AttachmentRef[]> {
    this.#records.needKey();
    return ids.flatMap((id) => {
      const row = this.#row(id);
      return row === undefined ? [] : (this.#ref(row) ?? []);
    });
  }

  async held(ids?: readonly string[]): Promise<readonly string[]> {
    const { sql } = this.#records;
    if (ids === undefined) {
      return sql
        .exec("SELECT id FROM attachments ORDER BY at, id")
        .toArray()
        .map((row) => string(row.id));
    }
    return ids.filter((id) => sql.exec("SELECT 1 FROM attachments WHERE id = ?", id).toArray().length > 0);
  }

  async claim(ids: readonly string[], clientMessageId: string): Promise<readonly AttachmentRef[] | undefined> {
    this.#records.needKey();
    const { sql, storage } = this.#records;
    return storage.transactionSync(() => {
      const rows = ids.map((id) => this.#row(id));
      const refs = rows.map((row) => (row === undefined ? undefined : this.#ref(row)));
      const free = rows.every((row) => row !== undefined && (row.by === null || row.by === clientMessageId));
      if (!free || refs.some((ref) => ref === undefined)) {
        return undefined;
      }
      for (const id of ids) {
        sql.exec("UPDATE attachments SET by = ? WHERE id = ? AND by IS NULL", clientMessageId, id);
      }
      return refs as AttachmentRef[];
    });
  }

  async part(id: string, which: AttachmentPart): Promise<Uint8Array | string | undefined> {
    this.#records.needKey();
    const { sql, sealer } = this.#records;
    if (this.#row(id) === undefined) {
      return undefined;
    }
    const rows = sql.exec("SELECT record, version, sealed FROM attachment_chunks WHERE id = ? AND part = ? ORDER BY idx", id, which).toArray();
    if (rows.length === 0) {
      return undefined;
    }
    const bytes = joinChunks(rows.map((row) => sealer.open(context(string(row.record)), blob(row.sealed))));
    return which === "text" ? new TextDecoder().decode(bytes) : bytes;
  }

  async usage(): Promise<{ readonly count: number; readonly bytes: number }> {
    const row = this.#records.sql.exec("SELECT count(*) AS count, coalesce(sum(bytes), 0) AS bytes FROM attachments").one();
    return { count: integer(row.count), bytes: integer(row.bytes) };
  }

  async prune(now: number, unsentMs: number): Promise<readonly string[]> {
    const gone = this.#records.sql
      .exec("SELECT id FROM attachments WHERE by IS NULL AND at <= ?", now - unsentMs)
      .toArray()
      .map((row) => string(row.id));
    this.#forget(gone);
    return gone;
  }

  async remove(ids: readonly string[]): Promise<number> {
    return this.#forget(ids);
  }

  /** Lets go of every attachment a message of `clientMessageIds` named, with its chunks, in the step that takes the messages (rule 555). */
  forgetOf(clientMessageIds: readonly string[]): number {
    const ids = clientMessageIds.flatMap((by) =>
      this.#records.sql
        .exec("SELECT id FROM attachments WHERE by = ?", by)
        .toArray()
        .map((row) => string(row.id)),
    );
    return this.#forget(ids);
  }

  #held(): number {
    return integer(this.#records.sql.exec("SELECT coalesce(sum(bytes), 0) AS bytes FROM attachments").one().bytes);
  }

  #forget(ids: readonly string[]): number {
    const { sql, storage } = this.#records;
    let gone = 0;
    storage.transactionSync(() => {
      // Few at a time: a statement takes a limited number of bound values.
      for (let at = 0; at < ids.length; at += 32) {
        const batch = ids.slice(at, at + 32);
        sql.exec(`DELETE FROM attachment_chunks WHERE id IN (${placeholders(batch.length)})`, ...batch);
        gone += sql.exec(`DELETE FROM attachments WHERE id IN (${placeholders(batch.length)}) RETURNING id`, ...batch).toArray().length;
      }
    });
    return gone;
  }

  #putPart(id: string, part: AttachmentPart, bytes: Uint8Array): void {
    chunksOf(bytes).forEach((chunk, idx) => {
      if (chunk.length > ATTACH_CHUNK_BYTES) {
        throw new AttachmentRefused("invalid");
      }
      const record = this.#records.recordId(`a${id}.${part}.${idx}`);
      this.#records.sql.exec(
        "INSERT INTO attachment_chunks (id, part, idx, record, version, sealed) VALUES (?, ?, ?, ?, 1, ?)",
        id,
        part,
        idx,
        record,
        buffer(this.#records.sealer.seal(context(record), chunk)),
      );
    });
  }

  #row(id: string): Row | undefined {
    return this.#records.sql.exec("SELECT id, at, by, bytes, record, version, sealed FROM attachments WHERE id = ?", id).toArray()[0];
  }

  /** The reference a row holds, or none for one that doesn't read as the attachment its id names (another's payload sealed under its record, or damage). */
  #ref(row: Row): AttachmentRef | undefined {
    const payload: unknown = JSON.parse(new TextDecoder().decode(this.#records.sealer.open(context(string(row.record)), blob(row.sealed))));
    if (typeof payload !== "object" || payload === null) {
      return undefined;
    }
    const { id, ref } = payload as { id?: unknown; ref?: unknown };
    const read = attachmentRefSchema.safeParse(ref);
    return id === string(row.id) && read.success && read.data.id === id ? read.data : undefined;
  }
}
