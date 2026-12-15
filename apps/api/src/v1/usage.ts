// Storage use (docs/specs/backend-api/v1.md, rules 79, 145 and 146): the bytes a user's records and blobs hold, which the one quota bounds at what their
// plan gives, and `get_usage`, which answers them. It opens no record and no blob, so it takes no Unlock Log entry and spends no read budget.
import type { putStorageRoomBodySchema } from "@sylo/protocol/api/routes";
import { ACCOUNT_PLANS, type AccountPlan, PLAN_STORAGE, STORAGE_RESERVE, STORAGE_RESERVE_BLOBS } from "@sylo/protocol/api/rules";
import { MEMORY_KINDS } from "@sylo/protocol/client/drive";
import type pg from "pg";
import * as z from "zod";
import { type Deployment, isLenient } from "../config.ts";
import { ok, refusal } from "./answers.ts";
import type { RouteHandler } from "./pipeline.ts";

/**
 * What bounds a deployment's storage (rule 79): the plan; the plan, or a test limit standing in for it, where the deployment is lenient; or, on a
 * standalone server, no plan at all, so the disk it runs on is the only limit (rule 228).
 */
export type StorageBound = "plan" | "plan_or_test" | "disk";

/** The bound `deployment`'s storage has. */
export function storageBoundOf(deployment: Deployment): StorageBound {
  if (deployment === "standalone") {
    return "disk";
  }
  return isLenient(deployment) ? "plan_or_test" : "plan";
}

/** What a blob tombstone counts at most (rule 52), as a record's deletion does (rule 79): never more than the blob counted first uploaded. */
export const TOMBSTONE_BYTES = 256;

const usedRow = z.strictObject({
  records: z.int(),
  blobs: z.int(),
  plan: z.enum(ACCOUNT_PLANS),
  extra: z.int(),
  testLimit: z.int().nullable(),
  docs: z.boolean(),
});

/** What a user's bytes are measured against (rule 79): the limit, the reserve kept inside it and the room past the plan their balance carries. */
export interface StorageRoom {
  readonly limit: number;
  readonly reserve: number;
  readonly extra: number;
}

/**
 * A user's bytes as rule 79 counts them: their records' newest versions and their blobs, a deletion or tombstone at most 256, read at once, with
 * the plan that bounds them and the room past it (rule 176). A home account's packages count as blobs do (rule 162): with its vault, they are what the plan's storage holds for it.
 * `bound` is what bounds this deployment's storage: a stored test limit is read only where it may stand in for the plan, and ignored elsewhere.
 */
export async function storageUsed(
  db: Pick<pg.Pool, "query">,
  userId: string,
  bound: StorageBound,
): Promise<{ readonly records: number; readonly blobs: number; readonly plan: AccountPlan } & StorageRoom> {
  const { rows } = await db.query(
    "SELECT (SELECT coalesce(sum(size), 0)::bigint FROM api.records WHERE user_id = $1) AS records, " +
      "(SELECT coalesce(sum(CASE WHEN object IS NULL THEN least($2::bigint, first_size) ELSE coalesce(octet_length(header), 0) + payload END), 0)::bigint " +
      "FROM api.blobs WHERE user_id = $1) AS blobs, " +
      "coalesce((SELECT plan FROM api.users WHERE id = $1), 'free') AS plan, " +
      "coalesce((SELECT storage_extra FROM api.users WHERE id = $1), 0)::bigint AS extra, " +
      '(SELECT storage_test_limit FROM api.users WHERE id = $1)::bigint AS "testLimit", ' +
      "coalesce((SELECT docs_in_blobs FROM api.users WHERE id = $1), false) AS docs",
    [userId, TOMBSTONE_BYTES],
  );
  const row = rows[0] as Record<string, unknown>;
  const used = usedRow.parse({
    ...row,
    records: Number(row.records),
    blobs: Number(row.blobs),
    extra: Number(row.extra),
    testLimit: row.testLimit === null ? null : Number(row.testLimit),
  });
  return {
    records: used.records,
    blobs: used.blobs,
    plan: used.plan,
    ...roomUnder(bound, used),
  };
}

// The room `bound` gives a user: their plan's, a test limit's where one may stand in for it, or, where no plan bounds storage, the largest whole
// number with nothing kept back, beside what their balance carries.
function roomUnder(
  bound: StorageBound,
  user: { readonly plan: AccountPlan; readonly extra: number; readonly testLimit: number | null; readonly docs: boolean },
): StorageRoom {
  if (bound === "disk") {
    return { limit: Number.MAX_SAFE_INTEGER, reserve: 0, extra: user.extra };
  }
  const tests = bound === "plan_or_test";
  return roomOf(user.plan, user.extra, tests ? user.testLimit : null, tests && user.docs);
}

/**
 * The room of a plan (rule 79): its storage and the reserve, or a test limit with no reserve, and the extra a balance carries (rule 176). The reserve is
 * `STORAGE_RESERVE_BLOBS` for an account whose documents are held here as blobs (`docs`, which only a deployment that is not production ever sets or reads).
 */
export function roomOf(plan: AccountPlan, extra: number, testLimit: number | null, docs = false): StorageRoom {
  return testLimit === null
    ? { limit: PLAN_STORAGE[plan], reserve: docs ? STORAGE_RESERVE_BLOBS : STORAGE_RESERVE, extra }
    : { limit: testLimit, reserve: 0, extra };
}

const partsRow = z.strictObject({ used: z.int(), memory: z.int(), files: z.int() });

/**
 * What a user's counted bytes hold that the Drive's bar names (rule 145): `used`, the memory and journal kinds of `core`, and the whole of `files`. Nothing else
 * is split out, so the answer cannot say how much the vault, the connectors or a routine's scope hold, as `list_kinds` and `list_blobs` leave the vault out too
 * (rules 169 and 170).
 */
export interface StorageParts {
  readonly used: number;
  readonly memory: number;
  readonly files: number;
}

/**
 * The bytes rule 79 counts for the user, with the two shares the bar names, in one statement so that they and their sum are one instant. A record counts its
 * row's `size` (its envelope, or 256 for a deletion) and a blob what `storageUsed` counts it as; neither is opened, only its scope and kind, which the backend
 * holds in the clear.
 */
export async function storageParts(db: Pick<pg.Pool, "query">, userId: string): Promise<StorageParts> {
  const blob = blobBytesSql("$2::bigint");
  const { rows } = await db.query(
    "SELECT (SELECT coalesce(sum(size), 0)::bigint FROM api.records WHERE user_id = $1) + " +
      `(SELECT coalesce(sum(${blob}), 0)::bigint FROM api.blobs WHERE user_id = $1) AS used, ` +
      "(SELECT coalesce(sum(size), 0)::bigint FROM api.records WHERE user_id = $1 AND scope = 'core' AND kind = ANY($3::text[])) AS memory, " +
      "(SELECT coalesce(sum(size), 0)::bigint FROM api.records WHERE user_id = $1 AND scope = 'files') + " +
      `(SELECT coalesce(sum(${blob}), 0)::bigint FROM api.blobs WHERE user_id = $1 AND scope = 'files') AS files`,
    [userId, TOMBSTONE_BYTES, [...MEMORY_KINDS]],
  );
  const row = rows[0] as Record<string, unknown>;
  return partsRow.parse({ used: Number(row.used), memory: Number(row.memory), files: Number(row.files) });
}

/** What one blob counts as in the quota, as SQL over `api.blobs` columns; `tombstone` is the SQL of the bytes an object-less row counts at most. */
export function blobBytesSql(tombstone: string): string {
  return `CASE WHEN object IS NULL THEN least(${tombstone}, first_size) ELSE coalesce(octet_length(header), 0) + payload END`;
}

/** How many bytes the one quota has left after `used` under the user's plan and the room past it (rule 79), negative past it. */
export function quotaLeft(used: { readonly records: number; readonly blobs: number } & StorageRoom): number {
  return used.limit - used.reserve + used.extra - used.records - used.blobs;
}

/**
 * `get_usage` (rule 145): the bytes rule 79 counts for the user now, the share that is memory and the share that is files, the limit and the reserve
 * kept for what only the person's object holds, and from 1.40 the room past the plan their balance carries.
 */
export function getUsage(pool: Pick<pg.Pool, "query">, bound: StorageBound): RouteHandler {
  return async ({ user }) => {
    const [counted, room] = await Promise.all([storageParts(pool, user.id), roomFor(pool, user.id, bound)]);
    return ok({ used: counted.used, limit: room.limit, reserve: room.reserve, memory: counted.memory, files: counted.files, extra: room.extra });
  };
}

const roomRow = z.strictObject({
  plan: z.enum(ACCOUNT_PLANS),
  extra: z.coerce.number().int(),
  testLimit: z.coerce.number().int().nullable(),
  docs: z.boolean(),
});

async function roomFor(db: Pick<pg.Pool, "query">, userId: string, bound: StorageBound): Promise<StorageRoom> {
  const { rows } = await db.query(
    "SELECT coalesce((SELECT plan FROM api.users WHERE id = $1), 'free') AS plan, coalesce((SELECT storage_extra FROM api.users WHERE id = $1), 0)::bigint AS extra, " +
      '(SELECT storage_test_limit FROM api.users WHERE id = $1)::bigint AS "testLimit", ' +
      "coalesce((SELECT docs_in_blobs FROM api.users WHERE id = $1), false) AS docs",
    [userId],
  );
  return roomUnder(bound, roomRow.parse(rows[0]));
}

/**
 * `put_storage_room` (rule 176): the edge tells the backend how many bytes past the plan the user's Sparks balance carries, and, off production only, a limit
 * smaller than the plan's for a test (null clears it) and where the account's documents are held (`docs`). It deletes nothing and opens no record or blob; the CHECKs of `storage_extra` and `storage_test_limit`
 * bound what a wrong edge can set.
 */
export function putStorageRoom(pool: Pick<pg.Pool, "query">, bound: StorageBound): RouteHandler {
  return async ({ user, body }) => {
    const { extra, test_limit: testLimit, docs } = body as z.infer<typeof putStorageRoomBodySchema>;
    // A test limit and where the documents are held are staging aids: where the deployment isn't lenient either is refused and nothing changes.
    if ((testLimit !== undefined || docs !== undefined) && bound !== "plan_or_test") {
      return refusal("caller_not_allowed");
    }
    const sets = ["storage_extra = $2"];
    const values: unknown[] = [user.id, extra];
    if (testLimit !== undefined) {
      values.push(testLimit);
      sets.push(`storage_test_limit = $${values.length}`);
    }
    if (docs !== undefined) {
      values.push(docs === "blobs");
      sets.push(`docs_in_blobs = $${values.length}`);
    }
    const { rowCount } = await pool.query(`UPDATE api.users SET ${sets.join(", ")} WHERE id = $1`, values);
    if (rowCount === 0) {
      return refusal("unknown_account");
    }
    const room = await roomFor(pool, user.id, bound);
    return ok({ extra: room.extra, limit: room.limit, reserve: room.reserve });
  };
}
