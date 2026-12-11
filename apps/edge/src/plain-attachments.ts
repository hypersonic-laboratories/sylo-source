// The plaintext store of attachments, for test data only (see plain-store.ts): the same contract as the sealed one, in plain columns.
import {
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

export const PLAIN_ATTACHMENT_SCHEMA = `
  CREATE TABLE IF NOT EXISTS attachments (id TEXT PRIMARY KEY, at INTEGER NOT NULL, by TEXT, bytes INTEGER NOT NULL, ref TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS attachment_chunks (
    id TEXT NOT NULL,
    part TEXT NOT NULL CHECK (part IN ('main', 'thumb', 'text')),
    idx INTEGER NOT NULL,
    bytes BLOB NOT NULL,
    PRIMARY KEY (id, part, idx)
  );
`;

function placeholders(count: number): string {
  return new Array<string>(count).fill("?").join(", ");
}

export class SqlAttachments implements AttachmentStore {
  readonly #storage: DurableObjectStorage;
  readonly #room: number | undefined;

  /** `room` is the most bytes the person keeps in all (rule 551): none where the place's own disk is the limit. */
  constructor(storage: DurableObjectStorage, room: number | undefined) {
    this.#storage = storage;
    this.#room = room;
  }

  async put(input: NewAttachment): Promise<void> {
    const kept = checkedAttachment(input);
    const { sql } = this.#storage;
    this.#storage.transactionSync(() => {
      if (sql.exec("SELECT id FROM attachments WHERE id = ?", kept.ref.id).toArray().length > 0) {
        throw new AttachmentRefused("duplicate");
      }
      const bytes = attachmentBytes(kept);
      if (!hasRoom(Number(sql.exec("SELECT coalesce(sum(bytes), 0) AS held FROM attachments").one().held), bytes, this.#room)) {
        throw new AttachmentRefused("quota");
      }
      sql.exec("INSERT INTO attachments (id, at, by, bytes, ref) VALUES (?, ?, NULL, ?, ?)", kept.ref.id, kept.at, bytes, JSON.stringify(kept.ref));
      const parts: [AttachmentPart, Uint8Array][] = [["main", kept.main]];
      if (kept.thumb !== undefined) {
        parts.push(["thumb", kept.thumb]);
      }
      if (kept.text !== undefined) {
        parts.push(["text", new TextEncoder().encode(kept.text)]);
      }
      for (const [part, bytesOf] of parts) {
        chunksOf(bytesOf).forEach((chunk, idx) => {
          sql.exec("INSERT INTO attachment_chunks (id, part, idx, bytes) VALUES (?, ?, ?, ?)", kept.ref.id, part, idx, chunk.slice().buffer);
        });
      }
    });
  }

  async refs(ids: readonly string[]): Promise<readonly AttachmentRef[]> {
    return ids.flatMap((id) => this.#ref(id) ?? []);
  }

  async held(ids?: readonly string[]): Promise<readonly string[]> {
    const { sql } = this.#storage;
    if (ids === undefined) {
      return sql
        .exec("SELECT id FROM attachments ORDER BY at, id")
        .toArray()
        .map((row) => String(row.id));
    }
    return ids.filter((id) => sql.exec("SELECT 1 FROM attachments WHERE id = ?", id).toArray().length > 0);
  }

  async claim(ids: readonly string[], clientMessageId: string): Promise<readonly AttachmentRef[] | undefined> {
    const { sql } = this.#storage;
    return this.#storage.transactionSync(() => {
      const found = ids.map((id) => ({ ref: this.#ref(id), by: sql.exec("SELECT by FROM attachments WHERE id = ?", id).toArray()[0]?.by }));
      if (found.some((each) => each.ref === undefined || (each.by !== null && each.by !== clientMessageId))) {
        return undefined;
      }
      for (const id of ids) {
        sql.exec("UPDATE attachments SET by = ? WHERE id = ? AND by IS NULL", clientMessageId, id);
      }
      return found.map((each) => each.ref as AttachmentRef);
    });
  }

  async part(id: string, which: AttachmentPart): Promise<Uint8Array | string | undefined> {
    const rows = this.#storage.sql.exec("SELECT bytes FROM attachment_chunks WHERE id = ? AND part = ? ORDER BY idx", id, which).toArray();
    if (rows.length === 0) {
      return undefined;
    }
    const bytes = joinChunks(rows.map((row) => new Uint8Array(row.bytes as ArrayBuffer)));
    return which === "text" ? new TextDecoder().decode(bytes) : bytes;
  }

  async usage(): Promise<{ readonly count: number; readonly bytes: number }> {
    const row = this.#storage.sql.exec("SELECT count(*) AS count, coalesce(sum(bytes), 0) AS bytes FROM attachments").one();
    return { count: Number(row.count), bytes: Number(row.bytes) };
  }

  async prune(now: number, unsentMs: number): Promise<readonly string[]> {
    const gone = this.#storage.sql
      .exec("SELECT id FROM attachments WHERE by IS NULL AND at <= ?", now - unsentMs)
      .toArray()
      .map((row) => String(row.id));
    this.#forget(gone);
    return gone;
  }

  async remove(ids: readonly string[]): Promise<number> {
    return this.#forget(ids);
  }

  /** Lets go of every attachment a message of `clientMessageIds` named, in the step that takes the messages (rule 555). */
  forgetOf(clientMessageIds: readonly string[]): number {
    return this.#forget(
      clientMessageIds.flatMap((by) =>
        this.#storage.sql
          .exec("SELECT id FROM attachments WHERE by = ?", by)
          .toArray()
          .map((row) => String(row.id)),
      ),
    );
  }

  #forget(ids: readonly string[]): number {
    const { sql } = this.#storage;
    let gone = 0;
    this.#storage.transactionSync(() => {
      for (let at = 0; at < ids.length; at += 32) {
        const batch = ids.slice(at, at + 32);
        sql.exec(`DELETE FROM attachment_chunks WHERE id IN (${placeholders(batch.length)})`, ...batch);
        gone += sql.exec(`DELETE FROM attachments WHERE id IN (${placeholders(batch.length)}) RETURNING id`, ...batch).toArray().length;
      }
    });
    return gone;
  }

  #ref(id: string): AttachmentRef | undefined {
    const row = this.#storage.sql.exec("SELECT ref FROM attachments WHERE id = ?", id).toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    const read = attachmentRefSchema.safeParse(JSON.parse(String(row.ref)));
    return read.success ? read.data : undefined;
  }
}
