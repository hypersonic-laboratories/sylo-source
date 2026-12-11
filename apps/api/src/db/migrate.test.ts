import { readFile } from "node:fs/promises";
import type pg from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createLogger, type LogEvent, type LogFields, type Logger } from "../log.ts";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import {
  checksumOf,
  MigrateError,
  type Migration,
  migrate,
  NO_TRANSACTION_MARKER,
  orderMigrations,
  parseMigration,
  readMigrations,
  schemaVersion,
} from "./migrate.ts";

const SCHEMA = "app";
const MIGRATIONS_DIR = new URL("../../migrations/", import.meta.url);
const LOCK_KEY = 0x53796c6f;

// The first file waits while it holds the lock, so runners started together really do overlap.
const RUNS = parseMigration("0001_runs.sql", "SET lock_timeout = '2s';\nCREATE TABLE app.runs (id BIGINT PRIMARY KEY);\nSELECT pg_sleep(0.3);\n");
const FIRST_RUN = parseMigration("0002_first_run.sql", "INSERT INTO app.runs (id) VALUES (1);\n");
const NOTES = parseMigration("0003_notes.sql", "CREATE TABLE app.notes (id BIGINT PRIMARY KEY, body TEXT NOT NULL);\n");
const FILES: readonly Migration[] = [RUNS, FIRST_RUN, NOTES];

interface Recorded {
  readonly events: { readonly event: LogEvent; readonly fields: LogFields }[];
  readonly log: Logger;
}

function recorder(): Recorded {
  const events: { readonly event: LogEvent; readonly fields: LogFields }[] = [];
  return { events, log: { event: (event, fields = {}) => events.push({ event, fields }) } };
}

const quiet = createLogger(() => undefined);

async function codeOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
  } catch (error) {
    if (error instanceof MigrateError) {
      return error.code;
    }
    throw error;
  }
  throw new Error("expected a MigrateError");
}

describe("parseMigration and orderMigrations", () => {
  it("names a file by its number and words, and checksums it with LF line endings", () => {
    const lf = parseMigration("0007_add_index.sql", "SELECT 1;\nSELECT 2;\n");
    const crlf = parseMigration("0007_add_index.sql", "SELECT 1;\r\nSELECT 2;\r\n");
    expect(lf).toMatchObject({ version: 7, name: "0007_add_index", transactional: true });
    expect(crlf.checksum).toBe(lf.checksum);
    expect(lf.checksum).toBe(checksumOf("SELECT 1;\nSELECT 2;\n"));
  });

  it.each(["1_init.sql", "0001-init.sql", "0001_Init.sql", "0001_.sql", "0001_init.SQL", "0001_init__twice.sql"])("refuses the name %s", (name) => {
    expect(() => parseMigration(name, "SELECT 1;")).toThrow(expect.objectContaining({ code: "migrate.bad_name" }));
  });

  it("refuses a gap or a repeated version", () => {
    const one = parseMigration("0001_a.sql", "SELECT 1;");
    const two = parseMigration("0002_b.sql", "SELECT 1;");
    const three = parseMigration("0003_c.sql", "SELECT 1;");
    expect(orderMigrations([three, one, two]).map((m) => m.version)).toEqual([1, 2, 3]);
    expect(() => orderMigrations([one, three])).toThrow(expect.objectContaining({ code: "migrate.gap" }));
    expect(() => orderMigrations([two])).toThrow(expect.objectContaining({ code: "migrate.gap" }));
    const again = parseMigration("0001_again.sql", "SELECT 1;");
    expect(() => orderMigrations([one, again, two])).toThrow(expect.objectContaining({ code: "migrate.duplicate" }));
  });

  it("takes a no-transaction file only as SET lines and one CONCURRENTLY statement", () => {
    const good = `${NO_TRANSACTION_MARKER}\nSET lock_timeout = '2s';\n-- why\nCREATE INDEX CONCURRENTLY IF NOT EXISTS i ON app.t (x);\n`;
    expect(parseMigration("0004_index.sql", good).transactional).toBe(false);
    const plain = `${NO_TRANSACTION_MARKER}\nCREATE INDEX i ON app.t (x);\n`;
    const two = `${NO_TRANSACTION_MARKER}\nCREATE INDEX CONCURRENTLY i ON app.t (x);\nCREATE INDEX CONCURRENTLY j ON app.t (y);\n`;
    for (const bad of [plain, two]) {
      expect(() => parseMigration("0004_index.sql", bad)).toThrow(expect.objectContaining({ code: "migrate.bad_no_transaction_file" }));
    }
  });
});

describe("the backend's own migrations", () => {
  it("are contiguous, set their timeouts first, and apply to an empty database", async () => {
    const migrations = await readMigrations(MIGRATIONS_DIR);
    expect(migrations.length).toBeGreaterThan(0);
    for (const migration of migrations) {
      const text = await readFile(new URL(`${migration.name}.sql`, MIGRATIONS_DIR), "utf8");
      const lines = text.split("\n").filter((line) => line.trim() !== "" && !line.startsWith("--"));
      expect(lines.slice(0, 2).sort(), migration.name).toEqual([
        expect.stringMatching(/^SET lock_timeout = /),
        expect.stringMatching(/^SET statement_timeout = /),
      ]);
    }
    const db = await createTestDatabase();
    const client = await db.connect();
    try {
      await migrate(client, { schema: "api", migrations, log: quiet });
      expect(await schemaVersion(client, "api")).toBe(migrations.length);
    } finally {
      await client.end();
      await db.drop();
    }
  });
});

describe("migrate", () => {
  let db: TestDatabase;
  const clients: pg.Client[] = [];
  const connect = async (): Promise<pg.Client> => {
    const client = await db.connect();
    clients.push(client);
    return client;
  };

  beforeEach(async () => {
    db = await createTestDatabase();
  });
  afterEach(async () => {
    await Promise.all(clients.splice(0).map((client) => client.end()));
    await db.drop();
  });

  it("applies every file once, records each, and does nothing the second time", async () => {
    const client = await connect();
    const { log, events } = recorder();
    expect(await schemaVersion(client, SCHEMA)).toBe(0);
    expect(await migrate(client, { schema: SCHEMA, migrations: FILES, log })).toEqual({ applied: [1, 2, 3] });
    expect(await migrate(client, { schema: SCHEMA, migrations: FILES, log })).toEqual({ applied: [] });
    const { rows } = await client.query("SELECT version, name, checksum FROM app.schema_migrations ORDER BY version");
    expect(rows).toEqual(FILES.map(({ version, name, checksum }) => ({ version, name, checksum })));
    expect(await schemaVersion(client, SCHEMA)).toBe(3);
    expect(events.map((e) => e.event)).toEqual(["migrate.applied", "migrate.applied", "migrate.applied", "migrate.done", "migrate.done"]);
  });

  it("runs each file exactly once when several runners start together", async () => {
    const runners = await Promise.all(Array.from({ length: 6 }, () => connect()));
    const results = await Promise.all(runners.map((client) => migrate(client, { schema: SCHEMA, migrations: FILES, log: quiet })));
    expect(results.flatMap((result) => result.applied).sort()).toEqual([1, 2, 3]);
    expect(results.filter((result) => result.applied.length > 0)).toHaveLength(1);
    const check = await connect();
    const { rows } = await check.query("SELECT (SELECT count(*) FROM app.runs) AS runs, (SELECT count(*) FROM app.schema_migrations) AS versions");
    expect(rows[0]).toEqual({ runs: 1, versions: 3 });
  });

  it("applies only the new files on a later deploy", async () => {
    const client = await connect();
    await migrate(client, { schema: SCHEMA, migrations: [RUNS, FIRST_RUN], log: quiet });
    expect(await migrate(client, { schema: SCHEMA, migrations: FILES, log: quiet })).toEqual({ applied: [3] });
  });

  it("refuses to run when an applied file changed", async () => {
    const client = await connect();
    await migrate(client, { schema: SCHEMA, migrations: FILES, log: quiet });
    const edited = [RUNS, parseMigration("0002_first_run.sql", "INSERT INTO app.runs (id) VALUES (2);\n"), NOTES];
    expect(await codeOf(migrate(client, { schema: SCHEMA, migrations: edited, log: quiet }))).toBe("migrate.checksum_mismatch");
  });

  it("refuses to run a build older than the database", async () => {
    const client = await connect();
    await migrate(client, { schema: SCHEMA, migrations: FILES, log: quiet });
    expect(await codeOf(migrate(client, { schema: SCHEMA, migrations: [RUNS, FIRST_RUN], log: quiet }))).toBe("migrate.unknown_version");
  });

  it("rolls a failing file back whole, records nothing for it, and lets the next deploy retry", async () => {
    const client = await connect();
    const broken = parseMigration("0002_first_run.sql", "CREATE TABLE app.half (id BIGINT);\nINSERT INTO app.missing VALUES (1);\n");
    const error: unknown = await migrate(client, { schema: SCHEMA, migrations: [RUNS, broken], log: quiet }).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: "migrate.failed", cause: expect.objectContaining({ code: "42P01" }) });
    const { rows } = await client.query("SELECT to_regclass('app.half') IS NULL AS gone, (SELECT count(*) FROM app.schema_migrations) AS versions");
    expect(rows[0]).toEqual({ gone: true, versions: 1 });
    // The lock was released and the session left clean: another runner applies the fixed file.
    const other = await connect();
    expect(await migrate(other, { schema: SCHEMA, migrations: FILES, log: quiet })).toEqual({ applied: [2, 3] });
  });

  it("builds an index outside a transaction, and refuses one a failed build left invalid", async () => {
    const client = await connect();
    await migrate(client, { schema: SCHEMA, migrations: FILES, log: quiet });
    await client.query("INSERT INTO app.notes (id, body) VALUES (1, 'same'), (2, 'same')");
    const index = (kind: "UNIQUE INDEX" | "INDEX"): Migration =>
      parseMigration(
        "0004_notes_body.sql",
        `${NO_TRANSACTION_MARKER}\nSET lock_timeout = '2s';\nCREATE ${kind} CONCURRENTLY IF NOT EXISTS notes_body ON app.notes (body);\n`,
      );
    expect(await codeOf(migrate(client, { schema: SCHEMA, migrations: [...FILES, index("UNIQUE INDEX")], log: quiet }))).toBe("migrate.failed");
    // IF NOT EXISTS now skips the invalid index the failed build left behind; the check catches it.
    expect(await codeOf(migrate(client, { schema: SCHEMA, migrations: [...FILES, index("UNIQUE INDEX")], log: quiet }))).toBe("migrate.invalid_index");
    expect(await schemaVersion(client, SCHEMA)).toBe(3);
    await client.query("DROP INDEX CONCURRENTLY app.notes_body");
    expect(await migrate(client, { schema: SCHEMA, migrations: [...FILES, index("INDEX")], log: quiet })).toEqual({ applied: [4] });
  });

  it("gives up waiting when another runner holds the lock too long", async () => {
    const holder = await connect();
    await holder.query("SELECT pg_advisory_lock($1)", [LOCK_KEY]);
    const client = await connect();
    expect(await codeOf(migrate(client, { schema: SCHEMA, migrations: FILES, log: quiet, lockWaitMs: 300 }))).toBe("migrate.lock_timeout");
    expect(await schemaVersion(client, SCHEMA)).toBe(0);
  });

  it("refuses a schema name that isn't a plain identifier", async () => {
    const client = await connect();
    await expect(migrate(client, { schema: 'app"; DROP TABLE x; --', migrations: FILES, log: quiet })).rejects.toThrow(RangeError);
  });
});
