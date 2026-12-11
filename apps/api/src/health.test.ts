import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { migrate, parseMigration } from "./db/migrate.ts";
import { createPool } from "./db/pool.ts";
import { createHealthCheck } from "./health.ts";
import { createLogger, type LogFields } from "./log.ts";
import { createTestDatabase, type TestDatabase } from "./test/database.ts";

const ONE = parseMigration("0001_one.sql", "SET lock_timeout = '2s';\nCREATE TABLE app.one (id BIGINT PRIMARY KEY);\n");
const quiet = createLogger(() => undefined);

describe("createHealthCheck", () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await createTestDatabase();
  });
  afterAll(async () => {
    await db.drop();
  });

  it("is healthy only once the database has every migration this build ships, and a newer one is fine", async () => {
    const pool = createPool(db.config, quiet);
    const logged: LogFields[] = [];
    const log = createLogger(() => undefined);
    const record = { event: (_event: string, fields: LogFields = {}) => logged.push(fields) };
    try {
      const check = (expectedVersion: number) => createHealthCheck({ pool, schema: "app", expectedVersion, isDraining: () => false, log: record })();
      expect(await check(1)).toBe("schema_behind");
      expect(logged).toEqual([{ problem: "schema_behind", version: 0, expected: 1 }]);
      const client = await db.connect();
      await migrate(client, { schema: "app", migrations: [ONE], log }).finally(() => client.end());
      expect(await check(1)).toBeUndefined();
      expect(await check(0)).toBeUndefined();
    } finally {
      await pool.end();
    }
  });

  it("says draining first, without asking the database", async () => {
    let asked = false;
    const pool = {
      query: () => {
        asked = true;
        return Promise.reject(new Error("unreachable"));
      },
    };
    const check = createHealthCheck({ pool, schema: "app", expectedVersion: 1, isDraining: () => true, log: quiet });
    expect(await check()).toBe("draining");
    expect(asked).toBe(false);
  });

  it("reports an unreachable database, and a slow one, as unavailable", async () => {
    const unreachable = createPool({ ...db.config, host: "127.0.0.1", port: 1 }, quiet);
    try {
      const check = createHealthCheck({ pool: unreachable, schema: "app", expectedVersion: 1, isDraining: () => false, log: quiet });
      expect(await check()).toBe("database_unavailable");
    } finally {
      await unreachable.end();
    }
    const slow = { query: () => new Promise<never>(() => undefined) };
    const check = createHealthCheck({ pool: slow, schema: "app", expectedVersion: 1, isDraining: () => false, log: quiet, timeoutMs: 50 });
    expect(await check()).toBe("database_unavailable");
  });
});
