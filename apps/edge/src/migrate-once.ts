export const SCHEMA_STAMP_KEY = "schema.stamp";

/** Bump when a change to what a migration calls (a helper, a constant, a SQL string kept elsewhere) does not change the migration's own code or the schema text. */
const MIGRATIONS_REV = 1;

/** FNV-1a over the text: a fingerprint for change, not a secret. */
function fingerprint(text: string): string {
  let hash = 0x811c9dc5;
  for (let at = 0; at < text.length; at += 1) {
    hash = Math.imul(hash ^ text.charCodeAt(at), 0x01000193) >>> 0;
  }
  return `${text.length}:${hash.toString(36)}`;
}

/**
 * Creates the schema and runs the column and index migrations, unless this exact schema and these exact migrations already ran on this storage: each
 * migration reads the table's columns to learn whether it has work, so every construction paid thousands of row reads for nothing. The stamp is the
 * fingerprint of the schema text and of the migrations' own code, so changing either (a new column, a new migration) runs them all again once, and
 * it is written only after every one finished.
 */
export function migrateOnce(storage: DurableObjectStorage, schema: string, migrations: readonly ((sql: SqlStorage) => void)[]): void {
  const stamp = fingerprint(`${MIGRATIONS_REV}\n${schema}` + migrations.map((migrate) => migrate.toString()).join("\n"));
  if (storage.kv.get(SCHEMA_STAMP_KEY) === stamp) {
    return;
  }
  storage.sql.exec(schema);
  for (const migrate of migrations) {
    migrate(storage.sql);
  }
  storage.kv.put(SCHEMA_STAMP_KEY, stamp);
}
