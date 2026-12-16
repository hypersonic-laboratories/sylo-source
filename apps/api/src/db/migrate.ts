import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import type pg from "pg";
import * as z from "zod";
import { ApiError } from "../errors.ts";
import type { Logger } from "../log.ts";

// Forward-only migrations: files NNNN_snake_case.sql, contiguous from 0001, never edited, renamed or deleted once merged. Each file runs with its
// schema_migrations row in one transaction, unless its first line is NO_TRANSACTION_MARKER: then it holds SET lines and one CONCURRENTLY
// statement, sent one at a time, because a multi-statement query is an implicit transaction and CONCURRENTLY refuses to run inside one.

export type MigrateErrorCode =
  | "migrate.bad_name"
  | "migrate.duplicate"
  | "migrate.gap"
  | "migrate.bad_no_transaction_file"
  | "migrate.lock_timeout"
  | "migrate.unknown_version"
  | "migrate.checksum_mismatch"
  | "migrate.failed"
  | "migrate.invalid_index";

export class MigrateError extends ApiError<MigrateErrorCode> {}

export interface Migration {
  readonly version: number;
  readonly name: string;
  readonly sql: string;
  readonly checksum: string;
  readonly transactional: boolean;
}

export interface MigrateOptions {
  /** The schema whose `schema_migrations` table records what ran; created if missing. A constant, never input. */
  readonly schema: string;
  readonly migrations: readonly Migration[];
  readonly log: Logger;
  /** How long to wait for another runner to finish; it holds the lock for as long as its migrations take. */
  readonly lockWaitMs?: number;
}

export interface MigrateResult {
  readonly applied: readonly number[];
}

/** The backend's own schema: its tables, and the record of the migrations that made them. */
export const API_SCHEMA = "api";
export const NO_TRANSACTION_MARKER = "-- sylo:no-transaction";
const FILE_NAME = /^([0-9]{4})_([a-z0-9]+(?:_[a-z0-9]+)*)\.sql$/;
const SCHEMA_NAME = /^[a-z_][a-z0-9_]{0,62}$/;
// Every runner of every service takes this one lock, so two deploys that start together migrate one after the other. "Sylo" in ASCII.
const LOCK_KEY = 0x53796c6f;
const LOCK_POLL_MS = 250;
const DEFAULT_LOCK_WAIT_MS = 15 * 60_000;

const appliedRowSchema = z.strictObject({
  version: z.int().positive(),
  name: z.string().max(200),
  checksum: z.string().regex(/^[0-9a-f]{64}$/),
});

/** The checksum Git's line endings can't change: CRLF is read as LF. */
export function checksumOf(sql: string): string {
  return createHash("sha256").update(sql.replaceAll("\r\n", "\n")).digest("hex");
}

export function parseMigration(fileName: string, sql: string): Migration {
  const [, digits, words] = fileName.match(FILE_NAME) ?? [];
  if (digits === undefined || words === undefined) {
    throw new MigrateError("migrate.bad_name", `${fileName} is not NNNN_snake_case.sql`);
  }
  const transactional = sql.replaceAll("\r\n", "\n").split("\n", 1)[0]?.trim() !== NO_TRANSACTION_MARKER;
  const migration = { version: Number(digits), name: `${digits}_${words}`, sql, checksum: checksumOf(sql), transactional };
  if (!transactional) {
    noTransactionStatements(migration);
  }
  return migration;
}

/** Orders the files and checks they run 1..N with no gap or repeat. */
export function orderMigrations(migrations: readonly Migration[]): Migration[] {
  const ordered = [...migrations].sort((a, b) => a.version - b.version);
  for (const [index, migration] of ordered.entries()) {
    if (migration.version < index + 1) {
      throw new MigrateError("migrate.duplicate", `two files are version ${migration.version}`);
    }
    if (migration.version > index + 1) {
      throw new MigrateError("migrate.gap", `version ${index + 1} is missing`);
    }
  }
  return ordered;
}

/** Reads every `.sql` file in `dir`; other files (a linter's config, say) are left alone. */
export async function readMigrations(dir: URL): Promise<Migration[]> {
  const names = (await readdir(dir)).filter((name) => name.endsWith(".sql"));
  const migrations = await Promise.all(names.map(async (name) => parseMigration(name, await readFile(new URL(name, dir), "utf8"))));
  return orderMigrations(migrations);
}

// The statements of a no-transaction file, comments dropped: SET lines, then exactly one statement using CONCURRENTLY.
function noTransactionStatements(migration: Pick<Migration, "name" | "sql">): string[] {
  const text = migration.sql
    .replaceAll("\r\n", "\n")
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
  const statements = text
    .split(/;\s*(?:\n|$)/)
    .map((statement) => statement.trim())
    .filter((statement) => statement !== "");
  const others = statements.filter((statement) => !/^SET\s/i.test(statement));
  if (others.length !== 1 || !/\bCONCURRENTLY\b/i.test(others[0] ?? "")) {
    throw new MigrateError("migrate.bad_no_transaction_file", `${migration.name} must hold SET lines and one CONCURRENTLY statement`);
  }
  return statements;
}

async function takeLock(client: pg.Client, waitMs: number): Promise<void> {
  const deadline = Date.now() + waitMs;
  for (;;) {
    const { rows } = await client.query("SELECT pg_try_advisory_lock($1) AS locked", [LOCK_KEY]);
    if (z.strictObject({ locked: z.boolean() }).parse(rows[0]).locked) {
      return;
    }
    if (Date.now() >= deadline) {
      throw new MigrateError("migrate.lock_timeout", `another runner held the migration lock for ${waitMs} ms`);
    }
    await sleep(LOCK_POLL_MS);
  }
}

async function appliedMigrations(client: pg.Client, table: string): Promise<z.infer<typeof appliedRowSchema>[]> {
  const { rows } = await client.query(`SELECT version, name, checksum FROM ${table} ORDER BY version`);
  return rows.map((row: unknown) => appliedRowSchema.parse(row));
}

function checkApplied(applied: readonly z.infer<typeof appliedRowSchema>[], migrations: readonly Migration[]): void {
  for (const [index, row] of applied.entries()) {
    const migration = migrations[row.version - 1];
    if (row.version !== index + 1 || migration === undefined) {
      throw new MigrateError("migrate.unknown_version", `the database has version ${row.version}, which this build doesn't know`);
    }
    if (row.name !== migration.name || row.checksum !== migration.checksum) {
      throw new MigrateError("migrate.checksum_mismatch", `${migration.name} changed after it was applied`);
    }
  }
}

async function applyInTransaction(client: pg.Client, table: string, migration: Migration): Promise<void> {
  await client.query("BEGIN");
  try {
    await client.query(migration.sql);
    await client.query(`INSERT INTO ${table} (version, name, checksum) VALUES ($1, $2, $3)`, [migration.version, migration.name, migration.checksum]);
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  }
}

async function applyWithoutTransaction(client: pg.Client, schema: string, table: string, migration: Migration): Promise<void> {
  for (const statement of noTransactionStatements(migration)) {
    await client.query(statement);
  }
  // A failed CONCURRENTLY build leaves an invalid index that IF NOT EXISTS then skips: refuse it until someone drops it and deploys again.
  const { rows } = await client.query(
    "SELECT count(*) AS invalid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid JOIN pg_namespace n ON n.oid = c.relnamespace " +
      "WHERE n.nspname = $1 AND NOT i.indisvalid",
    [schema],
  );
  if (z.strictObject({ invalid: z.int() }).parse(rows[0]).invalid > 0) {
    throw new MigrateError("migrate.invalid_index", `${migration.name} left an invalid index in ${schema}`);
  }
  await client.query(`INSERT INTO ${table} (version, name, checksum) VALUES ($1, $2, $3)`, [migration.version, migration.name, migration.checksum]);
}

/**
 * Applies what the database lacks, under a session advisory lock, on a connected client the caller owns. It refuses to start when an applied
 * file changed, or when the database has a version this build doesn't know (an older build deploying after a newer one).
 */
export async function migrate(client: pg.Client, options: MigrateOptions): Promise<MigrateResult> {
  if (!SCHEMA_NAME.test(options.schema)) {
    throw new RangeError("schema must be a lower-case identifier");
  }
  const migrations = orderMigrations(options.migrations);
  const table = `"${options.schema}".schema_migrations`;
  const started = performance.now();
  await takeLock(client, options.lockWaitMs ?? DEFAULT_LOCK_WAIT_MS);
  try {
    await client.query("SET lock_timeout = '10s'");
    await client.query(`CREATE SCHEMA IF NOT EXISTS "${options.schema}"`);
    await client.query(
      `CREATE TABLE IF NOT EXISTS ${table} (version BIGINT PRIMARY KEY CHECK (version > 0), name TEXT NOT NULL CHECK (char_length(name) <= 200), ` +
        "checksum TEXT NOT NULL CHECK (checksum ~ '^[0-9a-f]{64}$'), applied_at TIMESTAMPTZ NOT NULL DEFAULT now())",
    );
    await client.query("RESET ALL");
    const applied = await appliedMigrations(client, table);
    checkApplied(applied, migrations);
    const done: number[] = [];
    for (const migration of migrations.slice(applied.length)) {
      const fileStarted = performance.now();
      try {
        if (migration.transactional) {
          await applyInTransaction(client, table, migration);
        } else {
          await applyWithoutTransaction(client, options.schema, table, migration);
        }
      } catch (cause) {
        throw cause instanceof MigrateError ? cause : new MigrateError("migrate.failed", `${migration.name} failed`, { cause });
      } finally {
        // A file's SET lines would otherwise carry into the next file.
        await client.query("RESET ALL").catch(() => undefined);
      }
      done.push(migration.version);
      options.log.event("migrate.applied", { version: migration.version, ms: Math.round(performance.now() - fileStarted) });
    }
    options.log.event("migrate.done", { applied: done.length, version: migrations.length, ms: Math.round(performance.now() - started) });
    return { applied: done };
  } finally {
    // If the connection broke, the session's end has released the lock already.
    await client.query("SELECT pg_advisory_unlock($1)", [LOCK_KEY]).catch(() => undefined);
  }
}

/** The highest version recorded in `schema`, or 0 before the first migration. For health checks; it takes no lock. */
export async function schemaVersion(queryable: Pick<pg.Pool, "query">, schema: string): Promise<number> {
  if (!SCHEMA_NAME.test(schema)) {
    throw new RangeError("schema must be a lower-case identifier");
  }
  const { rows } = await queryable.query("SELECT to_regclass($1) IS NOT NULL AS present", [`"${schema}".schema_migrations`]);
  if (!z.strictObject({ present: z.boolean() }).parse(rows[0]).present) {
    return 0;
  }
  const result = await queryable.query(`SELECT coalesce(max(version), 0) AS version FROM "${schema}".schema_migrations`);
  return z.strictObject({ version: z.int().nonnegative() }).parse(result.rows[0]).version;
}
