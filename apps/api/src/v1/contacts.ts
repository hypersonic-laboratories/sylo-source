// Contact rows (docs/specs/backend-api/v1.md, rules 232 and 234; docs/specs/people/v1.md, rules 53 and 58): each account's own record of whom it
// linked with, made only by a redemption (rule 188) and deleted only by its owner's `delete_contact` or `put_block` of the contact, by the
// inviter's "Not them" (rule 230) and by the purge (rule 121). An account lists its own rows alone, and learns nothing of whether the other side
// holds one. The same in lab and in the default mode (the people spec, rule 31).
import { CONTACT_LIMITS } from "@sylo/protocol/api/routes";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type pg from "pg";
import * as z from "zod";
import { type Answer, ok, refusal } from "./answers.ts";
import type { RouteHandler } from "./pipeline.ts";
import { inLockOrder, type Locks, userIdOf } from "./transaction.ts";

type Queryable = Pick<pg.Pool, "query">;

const contactRow = z.strictObject({ contact: z.instanceof(Uint8Array), made: z.int() });

/** The account a path or query names, as the route's schema checked it: b64u of 32 bytes. */
export function accountParam(text: string | number | undefined): Uint8Array {
  const account = typeof text === "string" ? decodeBase64url(text) : undefined;
  if (account?.length !== 32) {
    throw new Error("an account id the route's schema took is not 32 bytes");
  }
  return account;
}

/**
 * Deletes the user's own row naming `account` (rule 232), in a transaction that holds both accounts' user rows already: what `delete_contact`
 * and `put_block` do. It deletes no box: the user's last card to `account` stays, and `account` goes on reading it while its own row names the
 * user, so neither a removal nor a block shows on the other side (the people spec, rules 3, 57 and 58). The user, holding no row, can't
 * replace it (rule 233). One statement, whether or not the backend holds `account`.
 */
export async function unlink(client: Queryable, userId: string, account: Uint8Array): Promise<void> {
  await client.query("DELETE FROM api.contacts WHERE user_id = $1 AND contact = $2", [userId, account]);
}

/**
 * Runs `run` holding the user's row and the row of the user that holds `account`, if the backend holds one, in increasing order of user id
 * (rule 234), and answers `unauthenticated` where the user's own is gone (the purge took it). `run` gets the other user's id.
 */
export function holdingPair(
  pool: pg.Pool,
  userId: string,
  account: Uint8Array,
  run: (client: pg.PoolClient, otherId: string | undefined, locks: Locks) => Promise<Answer>,
): Promise<Answer> {
  return inLockOrder(pool, async (client, locks) => {
    const otherId = await userIdOf(client, account);
    if (!(await locks.users([userId, otherId])).has(userId)) {
      return refusal("unauthenticated");
    }
    return run(client, otherId, locks);
  });
}

/**
 * `list_contacts` (rule 232): the user's own rows in increasing order of the contact's account id's bytes, each `account` and `made`, at most
 * `limit` after the account `after`, and `next` when more follow.
 */
export function listContacts(pool: pg.Pool): RouteHandler {
  return async ({ user, params }) => {
    const limit = typeof params.limit === "number" ? params.limit : CONTACT_LIMITS.listPage;
    const after = params.after === undefined ? null : accountParam(params.after);
    const { rows } = await pool.query(
      "SELECT contact, made FROM api.contacts WHERE user_id = $1 AND ($2::bytea IS NULL OR contact > $2) ORDER BY contact LIMIT $3",
      [user.id, after, limit + 1],
    );
    const contacts = rows.slice(0, limit).map((raw: unknown) => {
      const row = contactRow.parse(raw);
      return { account: encodeBase64url(row.contact), made: row.made };
    });
    const last = contacts.at(-1);
    return ok(rows.length > limit && last !== undefined ? { contacts, next: last.account } : { contacts });
  };
}

/**
 * `delete_contact` (rule 232): in one transaction holding both accounts' rows (rule 234), the user's row naming `account` goes, and it answers
 * `{}` with one or none, with the same statements and locks whether or not the backend holds `account`, so it says nothing of an account the
 * user holds no row for. Never refused for standing or terms. The other side's row, its box to the user and the user's last box to it stay.
 */
export function deleteContact(pool: pg.Pool): RouteHandler {
  return ({ user, params }) => {
    const account = accountParam(params.account);
    return holdingPair(pool, user.id, account, async (client) => {
      await unlink(client, user.id, account);
      return ok({});
    });
  };
}
