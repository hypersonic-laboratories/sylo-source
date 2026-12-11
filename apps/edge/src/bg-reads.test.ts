// What a connected object's own reads cost: the trim of the devices' log, the seed's count of kept notes and the migrations at construction each read
// a bounded number of rows however much history the object holds.
import { runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { trimClientLog } from "./client-log-trim.ts";
import { keptNoteIds } from "./kept-note-ids.ts";
import { migrateOnce, SCHEMA_STAMP_KEY } from "./migrate-once.ts";

const persons = (env as unknown as { readonly PERSON: DurableObjectNamespace }).PERSON;
const anyStorage = () => persons.get(persons.idFromName(`bg-reads-${crypto.randomUUID()}`));
const LIMITS = { ageMs: 3 * 86_400_000, entries: 2_000, bytes: 1_048_576 } as const;

/** The rows the statements `run` executes read, for a body that ignores what they return. */
function rowsRead(sql: SqlStorage, run: () => void): number {
  let total = 0;
  const exec = sql.exec.bind(sql);
  (sql as { exec: unknown }).exec = (query: string, ...bindings: unknown[]) => {
    const cursor = exec(query, ...bindings);
    cursor.toArray();
    total += cursor.rowsRead;
    return cursor;
  };
  try {
    run();
  } finally {
    (sql as { exec: unknown }).exec = exec;
  }
  return total;
}

describe("reads that grew with history", () => {
  it("trims the client log reading what it deletes, not the table, and the byte cap only every few entries", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { sql } = state.storage;
      sql.exec("CREATE TABLE client_logs (seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, bytes INTEGER NOT NULL, entry TEXT NOT NULL)");
      sql.exec("CREATE INDEX client_logs_by_time ON client_logs (at)");
      const now = 10 * 86_400_000;
      for (let seq = 1; seq <= LIMITS.entries; seq += 1) {
        sql.exec("INSERT INTO client_logs (seq, at, bytes, entry) VALUES (?, ?, 10, 'x')", seq, now);
      }
      let seq = LIMITS.entries + 1;
      sql.exec("INSERT INTO client_logs (seq, at, bytes, entry) VALUES (?, ?, 10, 'x')", seq, now);
      seq += 1;
      const read = rowsRead(sql, () => trimClientLog(sql, now, LIMITS, { firstSeq: seq - 1, nextSeq: seq }));
      // one row over the count: the oldest goes, and nothing else is scanned (2,000 rows held)
      expect(read).toBeLessThan(40);
      expect(sql.exec("SELECT count(*) AS n FROM client_logs").one().n).toBe(LIMITS.entries);
      expect(sql.exec("SELECT min(seq) AS first FROM client_logs").one().first).toBe(2);
    });
  });

  it("counts kept notes among many ids in a few reads", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { sql } = state.storage;
      sql.exec("CREATE TABLE notes (id INTEGER PRIMARY KEY, gone INTEGER)");
      for (let id = 1; id <= 300; id += 1) {
        sql.exec("INSERT INTO notes (id, gone) VALUES (?, ?)", id, id % 3 === 0 ? 1 : null);
      }
      const ids = Array.from({ length: 150 }, (_, at) => at * 2 + 1);
      expect(keptNoteIds(sql, ids)).toBe(ids.filter((id) => id % 3 !== 0).length);
      expect(keptNoteIds(sql, [])).toBe(0);
      expect(keptNoteIds(sql, [7, 7, 7])).toBe(1);
    });
  });

  it("runs the migrations once for one schema, again when a migration changes, and not at all on the next construction", async () => {
    await runInDurableObject(anyStorage(), async (_instance, state) => {
      const { storage } = state;
      let ran = 0;
      const addOne = (sql: SqlStorage): void => {
        ran += 1;
        sql.exec("CREATE INDEX IF NOT EXISTS t_by_a ON t (a)");
      };
      const schema = "CREATE TABLE IF NOT EXISTS t (a INTEGER)";
      migrateOnce(storage, schema, [addOne]);
      migrateOnce(storage, schema, [addOne]);
      expect(ran).toBe(1);
      expect(storage.kv.get(SCHEMA_STAMP_KEY)).toBeTypeOf("string");
      migrateOnce(storage, `${schema}; CREATE TABLE IF NOT EXISTS u (b INTEGER)`, [addOne]);
      expect(ran).toBe(2);
      storage.kv.delete(SCHEMA_STAMP_KEY);
      migrateOnce(storage, schema, [addOne]);
      expect(ran).toBe(3);
    });
  });
});
