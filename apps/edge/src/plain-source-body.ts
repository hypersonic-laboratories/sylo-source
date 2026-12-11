// The pasted words in the plaintext store, for test data only: an import's parts while it is not whole, and the body of its source in parts. The
// sealed store keeps the same two things sealed (`sealed-source-body.ts`); what is the same in both is in `@sylo/loop/sources`.

import { bodyParts, type SourceBodies, utf8Bytes } from "@sylo/loop/sources";
import { integer, string } from "./sql-values.ts";

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS import_parts (
    import TEXT NOT NULL,
    part INTEGER NOT NULL,
    at INTEGER NOT NULL,
    bytes INTEGER NOT NULL,
    text TEXT NOT NULL,
    PRIMARY KEY (import, part)
  );
  CREATE TABLE IF NOT EXISTS source_bodies (
    source TEXT NOT NULL,
    part INTEGER NOT NULL,
    bytes INTEGER NOT NULL,
    text TEXT NOT NULL,
    PRIMARY KEY (source, part)
  );
`;

export class SqlBodies implements SourceBodies {
  readonly #sql: SqlStorage;

  constructor(storage: Pick<DurableObjectStorage, "sql">) {
    this.#sql = storage.sql;
    this.#sql.exec(SCHEMA);
  }

  stage(importId: string, part: number, text: string, at: number): void {
    this.#sql.exec("INSERT OR IGNORE INTO import_parts (import, part, at, bytes, text) VALUES (?, ?, ?, ?, ?)", importId, part, at, utf8Bytes(text), text);
  }

  staged(importId: string): readonly { readonly part: number; readonly text: string }[] {
    return this.#sql
      .exec("SELECT part, text FROM import_parts WHERE import = ? ORDER BY part", importId)
      .toArray()
      .map((row) => ({ part: integer(row.part), text: string(row.text) }));
  }

  stagedCount(importId: string): { readonly parts: number; readonly bytes: number } {
    const row = this.#sql.exec("SELECT count(*) AS parts, coalesce(sum(bytes), 0) AS bytes FROM import_parts WHERE import = ?", importId).one();
    return { parts: integer(row.parts), bytes: integer(row.bytes) };
  }

  unstage(importId: string): void {
    this.#sql.exec("DELETE FROM import_parts WHERE import = ?", importId);
  }

  keep(source: string, body: string, _at: number): number {
    const parts = bodyParts(body);
    this.remove(source);
    parts.forEach((text, index) => {
      this.#sql.exec("INSERT INTO source_bodies (source, part, bytes, text) VALUES (?, ?, ?, ?)", source, index + 1, utf8Bytes(text), text);
    });
    return parts.length;
  }

  part(source: string, part: number): { readonly part: number; readonly parts: number; readonly text: string } | undefined {
    const parts = integer(this.#sql.exec("SELECT count(*) AS parts FROM source_bodies WHERE source = ?", source).one().parts);
    const row = this.#sql.exec("SELECT text FROM source_bodies WHERE source = ? AND part = ?", source, part).toArray()[0];
    return row === undefined ? undefined : { part, parts, text: string(row.text) };
  }

  body(source: string): string | undefined {
    const rows = this.#sql.exec("SELECT text FROM source_bodies WHERE source = ? ORDER BY part", source).toArray();
    return rows.length === 0 ? undefined : rows.map((row) => string(row.text)).join("");
  }

  has(source: string): boolean {
    return this.#sql.exec("SELECT 1 FROM source_bodies WHERE source = ? LIMIT 1", source).toArray().length > 0;
  }

  remove(source: string): boolean {
    return this.#sql.exec("DELETE FROM source_bodies WHERE source = ? RETURNING part", source).toArray().length > 0;
  }

  bytes(): number {
    return integer(this.#sql.exec("SELECT coalesce(sum(bytes), 0) AS bytes FROM source_bodies").one().bytes);
  }
}
