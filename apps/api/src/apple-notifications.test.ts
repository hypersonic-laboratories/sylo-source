import pg from "pg";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { APPLE_NOTIFICATION_KEEP_MS, sweepAppleNotifications } from "./apple-notifications.ts";
import { migrate, readMigrations } from "./db/migrate.ts";
import { clientConfig } from "./db/pool.ts";
import { createTestDatabase, type TestDatabase } from "./test/database.ts";

const MIGRATIONS_DIR = new URL("../migrations/", import.meta.url);
const NOW = Date.UTC(2026, 11, 13, 12, 0, 0);
const OLD = "11111111-1111-4111-8111-111111111111";
const EDGE = "22222222-2222-4222-8222-222222222222";
const NEW = "33333333-3333-4333-8333-333333333333";

let db: TestDatabase;
let pool: pg.Pool;

beforeEach(async () => {
  db = await createTestDatabase();
  const client = await db.connect();
  try {
    await migrate(client, { schema: "api", migrations: await readMigrations(MIGRATIONS_DIR), log: { event: () => undefined } });
  } finally {
    await client.end();
  }
  pool = new pg.Pool({ ...clientConfig(db.config), max: 4 });
  pool.on("error", () => undefined);
});
afterEach(async () => {
  await pool.end();
  await db.drop();
});

describe("the notification sweep", () => {
  it("forgets ids kept past 30 days and keeps the rest", async () => {
    for (const [id, receivedAt] of [
      [OLD, NOW - APPLE_NOTIFICATION_KEEP_MS - 1],
      [EDGE, NOW - APPLE_NOTIFICATION_KEEP_MS],
      [NEW, NOW],
    ] as const) {
      await pool.query("INSERT INTO api.apple_notifications (id, type, received_at) VALUES ($1, 'DID_RENEW', $2)", [id, receivedAt]);
    }
    expect(APPLE_NOTIFICATION_KEEP_MS).toBe(30 * 86_400_000);
    expect(await sweepAppleNotifications(pool, NOW)).toBe(1);
    const { rows } = await pool.query("SELECT id::text AS id FROM api.apple_notifications ORDER BY id");
    expect(rows.map((row: { id: string }) => row.id)).toEqual([EDGE, NEW]);
    expect(await sweepAppleNotifications(pool, NOW)).toBe(0);
  });
});
