import { env, runInDurableObject } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { countRows, SqlRows, statementShape } from "./sql-rows.ts";
import { syloStub } from "./sylo.ts";

function fakeSql(read: (query: string) => number): SqlStorage {
  return {
    exec: (query: string) => ({ rowsRead: read(query) }),
    databaseSize: 7,
  } as unknown as SqlStorage;
}

describe("the rows a statement reads", () => {
  it("names a statement by its shape, with the literals cut", () => {
    expect(statementShape("SELECT * FROM notes WHERE title = 'a''b' AND day = 20260101\n  LIMIT 5")).toBe(
      "SELECT * FROM notes WHERE title = ? AND day = ? LIMIT ?",
    );
    expect(statementShape(`SELECT ${"x, ".repeat(100)} FROM t`).length).toBe(110);
  });

  it("counts each statement's rows by shape, most first, and starts over once drained", () => {
    const rows = new SqlRows();
    const sql = fakeSql((query) => (query.includes("scan") ? 5000 : 3));
    rows.install(sql);
    sql.exec("SELECT count(*) FROM scan_table");
    sql.exec("SELECT count(*) FROM scan_table");
    sql.exec("SELECT 1 FROM small WHERE id = 7");
    sql.exec("SELECT 1 FROM small WHERE id = 8");
    const first = rows.drain();
    expect(first.total).toBe(10_006);
    expect(first.calls).toBe(4);
    expect(first.top.map((line) => [line.shape, line.rows, line.calls])).toEqual([
      ["SELECT count(*) FROM scan_table", 10_000, 2],
      ["SELECT ? FROM small WHERE id = ?", 6, 2],
    ]);
    expect(rows.drain()).toEqual({ total: 0, calls: 0, top: [] });
  });

  it("leaves the rest of the storage as it was", () => {
    const sql = fakeSql(() => 0);
    new SqlRows().install(sql);
    expect(sql.databaseSize).toBe(7);
  });

  it("reads a scan's rows off the platform's own storage, patched in place", async () => {
    await runInDurableObject(syloStub(env, "counted rows"), (_instance, state) => {
      const { sql } = state.storage;
      sql.exec("CREATE TABLE IF NOT EXISTS counted_rows_probe (id INTEGER PRIMARY KEY, label TEXT)");
      for (let id = 1; id <= 300; id += 1) {
        sql.exec("INSERT OR REPLACE INTO counted_rows_probe (id, label) VALUES (?, ?)", id, `l${id}`);
      }
      const rows = new SqlRows();
      rows.install(sql);
      expect(state.storage.sql.exec).toBe(sql.exec);
      sql.exec("SELECT count(*) AS n FROM counted_rows_probe WHERE label = 'l7'").one();
      sql.exec("SELECT label FROM counted_rows_probe WHERE id = ?", 7).one();
      const read = rows.drain();
      expect(read.top[0]?.shape).toBe("SELECT count(*) AS n FROM counted_rows_probe WHERE label = ?");
      expect(read.top[0]?.rows).toBeGreaterThanOrEqual(300);
      expect(read.top[1]?.rows).toBeLessThanOrEqual(2);
    });
  });

  it("counts on staging and a local run, never on production", async () => {
    await runInDurableObject(syloStub(env, "counted deployments"), (_instance, state) => {
      const before = state.storage.sql.exec;
      expect(countRows(state, "production")).toBeUndefined();
      expect(countRows(state, undefined)).toBeUndefined();
      expect(state.storage.sql.exec).toBe(before);
      expect(countRows(state, "staging")).toBeDefined();
      expect(state.storage.sql.exec).not.toBe(before);
    });
  });
});
