import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DatabaseConfig } from "../config.ts";
import { createLogger } from "../log.ts";
import { createTestDatabase, type TestDatabase } from "../test/database.ts";
import { clientConfig, createPool, parseInt8 } from "./pool.ts";

const BASE: DatabaseConfig = {
  host: "postgres.example.invalid",
  port: 5432,
  user: "sylo",
  password: "pw",
  database: "railway",
  tls: "verify",
  caCert: undefined,
  poolMax: 4,
};

describe("parseInt8", () => {
  it("reads integers up to 2^53 - 1 and refuses anything past it", () => {
    expect(parseInt8("9007199254740991")).toBe(Number.MAX_SAFE_INTEGER);
    expect(parseInt8("-42")).toBe(-42);
    expect(() => parseInt8("9007199254740992")).toThrow(RangeError);
  });
});

describe("clientConfig", () => {
  it("verifies the server's certificate unless TLS is off", () => {
    expect(clientConfig(BASE).ssl).toEqual({ rejectUnauthorized: true });
    expect(clientConfig({ ...BASE, caCert: "-----BEGIN CERTIFICATE-----" }).ssl).toEqual({ rejectUnauthorized: true, ca: "-----BEGIN CERTIFICATE-----" });
    expect(clientConfig({ ...BASE, tls: "off" }).ssl).toBe(false);
  });
});

describe("createPool", () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await createTestDatabase();
  });
  afterAll(async () => {
    await db.drop();
  });

  it("returns bigint columns as numbers, and fails a query whose bigint can't be one", async () => {
    const pool = createPool(
      db.config,
      createLogger(() => undefined),
    );
    try {
      const { rows } = await pool.query("SELECT 9007199254740991::BIGINT AS big, count(*) AS n FROM generate_series(1, 3)");
      expect(rows[0]).toEqual({ big: Number.MAX_SAFE_INTEGER, n: 3 });
      await expect(pool.query("SELECT 9007199254740992::BIGINT AS big")).rejects.toThrow(RangeError);
    } finally {
      await pool.end();
    }
  });
});
