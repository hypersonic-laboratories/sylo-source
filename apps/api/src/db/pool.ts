import pg from "pg";
import type { DatabaseConfig } from "../config.ts";
import { errFields } from "../errors.ts";
import type { Logger } from "../log.ts";

const INT8_OID = 20;

/** `bigint` columns as numbers, refused above 2^53 - 1 so a large value fails loudly instead of rounding. */
export function parseInt8(value: string): number {
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed)) {
    throw new RangeError("int8 value outside the safe integer range");
  }
  return parsed;
}

// Per connection rather than pg.types.setTypeParser, which would change every pg user in the process.
const TYPES: pg.CustomTypesConfig = {
  getTypeParser: (oid: number, format?: "text" | "binary") => (oid === INT8_OID && format !== "binary" ? parseInt8 : pg.types.getTypeParser(oid, format)),
};

/** Connection settings shared by the pool and the migration runner's single client. */
export function clientConfig(config: DatabaseConfig): pg.ClientConfig {
  return {
    host: config.host,
    port: config.port,
    user: config.user,
    password: config.password,
    database: config.database,
    ssl: config.tls === "off" ? false : { rejectUnauthorized: true, ...(config.caCert === undefined ? {} : { ca: config.caCert }) },
    types: TYPES,
    application_name: "sylo-api",
    connectionTimeoutMillis: 5_000,
    query_timeout: 30_000,
  };
}

export function createPool(config: DatabaseConfig, log: Logger): pg.Pool {
  const pool = new pg.Pool({ ...clientConfig(config), max: config.poolMax, idleTimeoutMillis: 30_000, maxLifetimeSeconds: 1_800 });
  // An idle client's connection can drop (a failover, a restart); without a listener that error would crash the process.
  pool.on("error", (error) => log.event("db.pool_error", errFields(error)));
  return pool;
}
