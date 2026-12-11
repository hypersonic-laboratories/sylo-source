// Blocks (docs/specs/backend-api/v1.md, rule 178; docs/specs/people/v1.md, rules 1 to 4): the user's own record that an account is blocked,
// written and removed from a listed device, listed only to the user. A block names any well-formed account id but the user's own, whether or not
// the backend holds it, so no answer says whether an account exists, and none says whether someone blocked the caller. What a block does in this
// version is keep an invite either account made from opening for the other (the people spec, rule 19), which `blockedEitherWay` answers for the
// invite routes. The same in lab and in the default mode (rule 4 there).
import { MAX_BLOCKS } from "@sylo/protocol/api/routes";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type pg from "pg";
import * as z from "zod";
import { ok, refusal } from "./answers.ts";
import type { RouteHandler } from "./pipeline.ts";
import { asUser } from "./transaction.ts";

type Queryable = Pick<pg.Pool, "query">;

const blockRow = z.strictObject({ blocked: z.instanceof(Uint8Array), at: z.int() });

/** The account a path or query names, as the route's schema checked it: b64u of 32 bytes. */
function accountOf(text: string | number | undefined): Uint8Array {
  const account = typeof text === "string" ? decodeBase64url(text) : undefined;
  if (account?.length !== 32) {
    throw new Error("an account id the route's schema took is not 32 bytes");
  }
  return account;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return Buffer.from(a).equals(Buffer.from(b));
}

/**
 * `put_block` (rule 178): after rule 10, the user's own account is `own_account`, then 5000 blocks held, none of `account`, is `too_many_blocks`.
 * The count and the insert are in the transaction holding the user's row, so blocks sent at once can't pass the limit together. A retry answers
 * when the block was first stored.
 */
export function putBlock(pool: pg.Pool, max = MAX_BLOCKS): RouteHandler {
  return ({ user, params, now }) => {
    const blocked = accountOf(params.account);
    if (user.account !== null && sameBytes(user.account, blocked)) {
      return Promise.resolve(refusal("own_account"));
    }
    return asUser(pool, user.id, async (client) => {
      const held = await client.query("SELECT blocked, at FROM api.blocks WHERE user_id = $1 AND blocked = $2", [user.id, blocked]);
      if (held.rows.length > 0) {
        return ok({ account: encodeBase64url(blocked), at: blockRow.parse(held.rows[0]).at });
      }
      const { rows } = await client.query("SELECT count(*)::int AS n FROM api.blocks WHERE user_id = $1", [user.id]);
      if (Number(rows[0]?.n ?? 0) >= max) {
        return refusal("too_many_blocks");
      }
      await client.query("INSERT INTO api.blocks (user_id, blocked, at) VALUES ($1, $2, $3)", [user.id, blocked, now]);
      return ok({ account: encodeBase64url(blocked), at: now });
    });
  };
}

/** `delete_block` (rule 178): removes the user's block of `account`, with one or none, and answers `{}` either way. */
export function deleteBlock(pool: pg.Pool): RouteHandler {
  return ({ user, params }) =>
    asUser(pool, user.id, async (client) => {
      await client.query("DELETE FROM api.blocks WHERE user_id = $1 AND blocked = $2", [user.id, accountOf(params.account)]);
      return ok({});
    });
}

/** `list_blocks` (rule 178): the user's own blocks, by the blocked account id's bytes, at most `limit` after `after`, and `next` when more follow. */
export function listBlocks(pool: pg.Pool): RouteHandler {
  return async ({ user, params }) => {
    const limit = typeof params.limit === "number" ? params.limit : 1000;
    const after = params.after === undefined ? null : accountOf(params.after);
    const { rows } = await pool.query(
      "SELECT blocked, at FROM api.blocks WHERE user_id = $1 AND ($2::bytea IS NULL OR blocked > $2) ORDER BY blocked LIMIT $3",
      [user.id, after, limit + 1],
    );
    const blocks = rows.slice(0, limit).map((row: unknown) => {
      const block = blockRow.parse(row);
      return { account: encodeBase64url(block.blocked), at: block.at };
    });
    const last = blocks.at(-1);
    return ok(rows.length > limit && last !== undefined ? { blocks, next: last.account } : { blocks });
  };
}

/**
 * Whether a block names the two accounts either way round (the people spec, rules 1 and 19): what the invite routes ask before an invite opens.
 * The answer goes to no one but those routes, which refuse with the one code they refuse everything else about an invite with.
 */
export async function blockedEitherWay(db: Queryable, a: { readonly id: string; readonly account: Uint8Array }, b: Uint8Array): Promise<boolean> {
  const { rows } = await db.query(
    "SELECT 1 FROM api.blocks WHERE (user_id = $1 AND blocked = $2) OR (user_id = (SELECT id FROM api.users WHERE account = $2) AND blocked = $3) LIMIT 1",
    [a.id, b, a.account],
  );
  return rows.length > 0;
}
