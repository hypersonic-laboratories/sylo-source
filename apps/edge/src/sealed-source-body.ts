// The pasted words in the sealed store: an import's parts while it is not whole, and the body of its source in parts, each a record of `core` of
// its own (kind `source-body`) sealed through the outbox, so a storage lost can be read back and a deleted body can be taken back from the backend.
// Nothing here is in the clear but ids, numbers and the bytes of each part. A part is written once, at its first version; removing a body takes
// each part's record back (`SourceRecords`-style `forget`), whether it waits in the outbox, travels in a changeset or is at the backend.

import { bodyParts, type SourceBodies, utf8Bytes } from "@sylo/loop/sources";
import { buffer, integer, string } from "./sql-values.ts";

/** The kind of a body part's record (backend API spec, rule 30): a fixed word, never content. */
export const BODY_KIND = "source-body";
/** The kind a staged part is sealed under; it is never sent, so it is no record of the backend's. */
const STAGED_KIND = "import-part";

export interface BodyContext {
  readonly use: "record";
  readonly scope: "core";
  readonly kind: string;
  readonly id: string;
  readonly version: number;
}

/** What the bodies need of the sealed store's records: `Records` in the sealed store is one. */
export interface BodyRecords {
  readonly sql: SqlStorage;
  readonly storeId: string;
  readonly sealer: { seal(ctx: BodyContext, bytes: Uint8Array): Uint8Array };
  recordId(local: string | number): string;
  sealJson(ctx: BodyContext, value: unknown): Uint8Array;
  openJson(ctx: BodyContext, envelope: SqlStorageValue | Uint8Array | undefined): Record<string, unknown>;
  needKey(): void;
  send(ctx: BodyContext, envelope: Uint8Array): number;
  forget(ctx: BodyContext): string | undefined;
  remake(batch: string, filler: number): void;
}

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS import_parts (
    import TEXT NOT NULL,
    part INTEGER NOT NULL,
    at INTEGER NOT NULL,
    bytes INTEGER NOT NULL,
    sealed BLOB NOT NULL,
    PRIMARY KEY (import, part)
  );
  CREATE TABLE IF NOT EXISTS source_bodies (
    source TEXT NOT NULL,
    part INTEGER NOT NULL,
    record TEXT NOT NULL UNIQUE,
    bytes INTEGER NOT NULL,
    version INTEGER NOT NULL,
    sealed BLOB NOT NULL,
    PRIMARY KEY (source, part)
  );
`;

/** A body part read back from the backend: its source, which of how many, its words, and the record as the backend holds it. */
export interface RestoredBody {
  readonly store: string;
  readonly source: string;
  readonly part: number;
  readonly parts: number;
  readonly text: string;
  readonly record: string;
  readonly version: number;
  readonly envelope: Uint8Array;
}

export function bodyContext(record: string, version = 1): BodyContext {
  return { use: "record", scope: "core", kind: BODY_KIND, id: record, version };
}

export class SealedBodies implements SourceBodies {
  readonly #records: BodyRecords;

  constructor(records: BodyRecords) {
    this.#records = records;
    records.sql.exec(SCHEMA);
  }

  stage(importId: string, part: number, text: string, at: number): void {
    this.#records.needKey();
    const ctx = stagedContext(importId, part);
    const sealed = this.#records.sealJson(ctx, { v: 1, import: importId, part, text });
    this.#records.sql.exec(
      "INSERT OR IGNORE INTO import_parts (import, part, at, bytes, sealed) VALUES (?, ?, ?, ?, ?)",
      importId,
      part,
      at,
      utf8Bytes(text),
      buffer(sealed),
    );
  }

  staged(importId: string): readonly { readonly part: number; readonly text: string }[] {
    this.#records.needKey();
    return this.#records.sql
      .exec("SELECT part, sealed FROM import_parts WHERE import = ? ORDER BY part", importId)
      .toArray()
      .map((row) => {
        const part = integer(row.part);
        const payload = this.#records.openJson(stagedContext(importId, part), row.sealed);
        return { part, text: typeof payload.text === "string" ? payload.text : "" };
      });
  }

  stagedCount(importId: string): { readonly parts: number; readonly bytes: number } {
    const row = this.#records.sql.exec("SELECT count(*) AS parts, coalesce(sum(bytes), 0) AS bytes FROM import_parts WHERE import = ?", importId).one();
    return { parts: integer(row.parts), bytes: integer(row.bytes) };
  }

  unstage(importId: string): void {
    this.#records.sql.exec("DELETE FROM import_parts WHERE import = ?", importId);
  }

  keep(source: string, body: string, _at: number): number {
    this.#records.needKey();
    this.remove(source);
    const parts = bodyParts(body);
    parts.forEach((text, index) => {
      const part = index + 1;
      const record = this.#records.recordId(`b${source}${String(part).padStart(2, "0")}`);
      const ctx = bodyContext(record);
      const sealed = this.#records.sealJson(ctx, { v: 1, store: this.#records.storeId, source, part, parts: parts.length, text });
      this.#records.sql.exec(
        "INSERT INTO source_bodies (source, part, record, bytes, version, sealed) VALUES (?, ?, ?, ?, 1, ?)",
        source,
        part,
        record,
        utf8Bytes(text),
        buffer(sealed),
      );
      this.#records.send(ctx, sealed);
    });
    return parts.length;
  }

  part(source: string, part: number): { readonly part: number; readonly parts: number; readonly text: string } | undefined {
    this.#records.needKey();
    const parts = integer(this.#records.sql.exec("SELECT count(*) AS parts FROM source_bodies WHERE source = ?", source).one().parts);
    const row = this.#records.sql.exec("SELECT record, version, sealed FROM source_bodies WHERE source = ? AND part = ?", source, part).toArray()[0];
    if (row === undefined) {
      return undefined;
    }
    const payload = this.#records.openJson(bodyContext(string(row.record), integer(row.version)), row.sealed);
    return payload.source === source && payload.part === part && typeof payload.text === "string" ? { part, parts, text: payload.text } : undefined;
  }

  body(source: string): string | undefined {
    const parts = integer(this.#records.sql.exec("SELECT count(*) AS parts FROM source_bodies WHERE source = ?", source).one().parts);
    if (parts === 0) {
      return undefined;
    }
    const texts: string[] = [];
    for (let part = 1; part <= parts; part++) {
      const read = this.part(source, part);
      if (read === undefined) {
        return undefined;
      }
      texts.push(read.text);
    }
    return texts.join("");
  }

  has(source: string): boolean {
    return this.#records.sql.exec("SELECT 1 FROM source_bodies WHERE source = ? LIMIT 1", source).toArray().length > 0;
  }

  remove(source: string): boolean {
    const { sql } = this.#records;
    const rows = sql.exec("SELECT record, version FROM source_bodies WHERE source = ?", source).toArray();
    if (rows.length === 0) {
      return false;
    }
    sql.exec("DELETE FROM source_bodies WHERE source = ?", source);
    const unloaded = new Set<string>();
    let filler: number | undefined;
    for (const row of rows) {
      const ctx = bodyContext(string(row.record), integer(row.version));
      const carried = this.#records.forget(ctx);
      if (carried !== undefined) {
        unloaded.add(carried);
      }
    }
    // A changeset already made carried some parts: it is not sent again as it was, with the words the person has now deleted.
    if (unloaded.size > 0) {
      filler = this.#filler();
    }
    for (const batch of unloaded) {
      if (filler !== undefined) {
        this.#records.remake(batch, filler);
      }
    }
    return true;
  }

  /**
   * Puts back the parts of bodies a history read from the backend holds, as they are there (record, version and envelope), queueing nothing. Only a
   * body whole (every part 1 to `parts`, none missing) of a source that has none here comes back; the rest is left, and the caller scrubs it.
   * Returns the sources that hold a body now, put back or already here.
   */
  restore(found: readonly RestoredBody[]): string[] {
    const { sql } = this.#records;
    const restored: string[] = [];
    const bySource = new Map<string, RestoredBody[]>();
    for (const part of found) {
      bySource.set(part.source, [...(bySource.get(part.source) ?? []), part]);
    }
    for (const [source, parts] of bySource) {
      const total = parts[0]?.parts ?? 0;
      const whole = parts.length === total && parts.every((each) => each.parts === total) && new Set(parts.map((each) => each.part)).size === total;
      if (this.has(source)) {
        restored.push(source);
        continue;
      }
      if (!whole) {
        continue;
      }
      for (const part of parts) {
        sql.exec(
          "INSERT OR IGNORE INTO source_bodies (source, part, record, bytes, version, sealed) VALUES (?, ?, ?, ?, ?, ?)",
          source,
          part.part,
          part.record,
          utf8Bytes(part.text),
          part.version,
          buffer(part.envelope),
        );
      }
      restored.push(source);
    }
    return restored;
  }

  /** Takes back from the backend the parts of a body a history found there that this storage does not keep (a deleted source's, a partial body): their delete is queued. */
  scrub(found: readonly { readonly record: string; readonly version: number }[]): void {
    for (const part of found) {
      this.#queue("delete", bodyContext(part.record, part.version + 1));
    }
  }

  /** The newest change waiting unsent for a body part, which takes the place of a changeset left with no change. */
  #filler(): number | undefined {
    const row = this.#records.sql.exec("SELECT id FROM outbox WHERE kind = ? AND batch IS NULL ORDER BY id DESC LIMIT 1", BODY_KIND).toArray()[0];
    return row === undefined ? undefined : integer(row.id);
  }

  bytes(): number {
    return integer(this.#records.sql.exec("SELECT coalesce(sum(bytes), 0) AS bytes FROM source_bodies").one().bytes);
  }

  /**
   * Makes the backend hold a body part's record as this store does, when it holds `held` as the record's newest version instead of what a
   * change sent expected (backend API spec, rule 40), or refused the change: a part still kept is sealed again under the version after
   * `held` and queued; one removed has its delete queued under that version, unless nothing is left there to delete. Says whether something
   * was queued. Runs in the caller's transaction.
   */
  resettle(record: string, held: number, how: { readonly apart: boolean; readonly ended: boolean }): boolean {
    const { sql, sealer } = this.#records;
    sql.exec("DELETE FROM outbox WHERE scope = 'core' AND kind = ? AND record = ?", BODY_KIND, record);
    const found = sql.exec("SELECT source, part, version, sealed FROM source_bodies WHERE record = ?", record).toArray()[0];
    const ctx = bodyContext(record, held + 1);
    if (found !== undefined) {
      const opened = this.#records.openJson(bodyContext(record, integer(found.version)), found.sealed);
      const sealed = sealer.seal(ctx, new TextEncoder().encode(JSON.stringify(opened)));
      sql.exec("UPDATE source_bodies SET sealed = ?, version = ? WHERE record = ?", buffer(sealed), ctx.version, record);
      this.#queue("put", ctx, sealed, how.apart);
      return true;
    }
    if (held > 0 && !how.ended) {
      this.#queue("delete", ctx, undefined, how.apart);
      return true;
    }
    return false;
  }

  #queue(op: "put" | "delete", ctx: BodyContext, envelope?: Uint8Array, apart = false): void {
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
}

function stagedContext(importId: string, part: number): BodyContext {
  return { use: "record", scope: "core", kind: STAGED_KIND, id: `${importId}.${part}`, version: 1 };
}
