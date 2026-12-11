import { randomUUID } from "node:crypto";
import pg from "pg";
import { inject } from "vitest";
import type { DatabaseConfig } from "../config.ts";
import { clientConfig } from "../db/pool.ts";

export interface TestDatabase {
  readonly config: DatabaseConfig;
  /** A connected client with the backend's settings; the caller ends it. */
  connect(): Promise<pg.Client>;
  drop(): Promise<void>;
}

function adminConfig(): DatabaseConfig {
  const url = new URL(inject("adminDatabaseUrl"));
  return {
    host: url.hostname.replace(/^\[(.*)\]$/, "$1"),
    port: url.port === "" ? 5432 : Number(url.port),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.slice(1)),
    tls: "off",
    caCert: undefined,
    poolMax: 4,
  };
}

async function asAdmin(sql: string): Promise<void> {
  const admin = new pg.Client(clientConfig(adminConfig()));
  await admin.connect();
  try {
    await admin.query(sql);
  } finally {
    await admin.end();
  }
}

/** A fresh, empty database on the test server, so each test starts from nothing and none sees another's tables. */
export async function createTestDatabase(): Promise<TestDatabase> {
  const name = `t_${randomUUID().replaceAll("-", "")}`;
  await asAdmin(`CREATE DATABASE ${name}`);
  const config: DatabaseConfig = { ...adminConfig(), database: name };
  return {
    config,
    async connect() {
      const client = new pg.Client(clientConfig(config));
      await client.connect();
      return client;
    },
    async drop() {
      await asAdmin(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    },
  };
}
