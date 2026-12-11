// The recovery wrap (docs/specs/backend-api/v1.md, rules 95 to 97): the account root key sealed to the person's recovery words, kept as given and
// served to the person's apps. The backend can't open one or make one, so it checks what it can without the words: an envelope, sealed with
// this account's recovery context, authenticated. Its recipient's key is never sent, so nothing here can check whom it is sealed to.
import { sameValue } from "@sylo/protocol/api/rules";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type pg from "pg";
import * as z from "zod";
import type { Core } from "../core.ts";
import { queueNotice } from "../mail/outbox.ts";
import { ok, refusal } from "./answers.ts";
import type { ChainCache } from "./chains.ts";
import type { RouteHandler } from "./pipeline.ts";
import { asUser } from "./transaction.ts";

const storedRow = z.strictObject({ id: z.instanceof(Uint8Array), at: z.int() });
const wrapRow = z.strictObject({ wrap: z.instanceof(Uint8Array), id: z.instanceof(Uint8Array), at: z.int() });

/** The context a recovery wrap is sealed with (rule 95; crypto objects spec, rule 89). */
export function recoveryContext(account: Uint8Array) {
  return { use: "ark-wrap", account, method: "recovery" };
}

/**
 * `put_ark_wrap` (rule 96): while the chain commits no recovery key, the wrap replaces the one held, which leaves the table in the same
 * statement. From the first head that carries `recovery` on, a wrap is stored only with the head that names it (rule 196), so this route
 * stores none: any wrap but the one held is `wrap_mismatch`. The same bytes again (the same id, which covers the whole envelope) change
 * nothing and answer as they did, so a retry is safe. The user's row is held, as a head's store holds it, so a head that commits a key
 * can't land between the check and the write.
 */
export function putArkWrap(pool: pg.Pool, core: Core, chains: ChainCache): RouteHandler {
  return async ({ user, body, now }) => {
    const { wrap } = body as { readonly wrap: Uint8Array };
    const decoded = core.decodeEnvelope(wrap, wrap.length);
    if (!decoded.ok) {
      return refusal("invalid_envelope", decoded.code);
    }
    if (user.account === null || !sameValue(decoded.header.ctx, recoveryContext(user.account))) {
      return refusal("wrong_context");
    }
    if (decoded.header.auth !== true) {
      return refusal("not_authenticated");
    }
    const { id } = decoded;
    if (id === null) {
      throw new Error("the core decoded a whole envelope without its id");
    }
    return asUser(pool, user.id, async (client) => {
      // An account whose heads are gone has no chain to commit a key, and its wrap is stored as 1.51 stored it. A stored chain the core
      // refuses is another matter: whether it commits a key can't be read, so nothing is replaced on its account.
      const committed = await chains.with(client, user.id, async (held) => {
        if (held !== undefined && !held.ok) {
          throw new Error("a user's stored chain is refused where a wrap would be stored beside it");
        }
        return held?.chain.trust().committed === true;
      });
      if (committed) {
        const held = await client.query("SELECT id, at FROM api.ark_wraps WHERE user_id = $1", [user.id]);
        const row = held.rows.length === 0 ? undefined : storedRow.parse(held.rows[0]);
        return row !== undefined && Buffer.from(row.id).equals(id) ? ok({ id: encodeBase64url(row.id), at: row.at }) : refusal("wrap_mismatch");
      }
      const stored = await storeWrap(client, user.id, wrap, id, now);
      const { rows } = stored.rows.length > 0 ? stored : await client.query("SELECT id, at FROM api.ark_wraps WHERE user_id = $1", [user.id]);
      const row = storedRow.parse(rows[0]);
      return ok({ id: encodeBase64url(row.id), at: row.at });
    });
  };
}

/**
 * Stores `wrap` in place of the one held, unless it is that one (the same id): answers the stored row, or none when nothing changed. A wrap that
 * took another's place is new words, and rule 212's notice is queued with it, sent once the request commits; the first wrap, and the same one
 * again, queue none. The caller holds the user's row, so nothing else stores a wrap between the two statements.
 */
async function storeWrap(client: pg.PoolClient, userId: string, wrap: Uint8Array, id: Uint8Array, now: number) {
  const before = await client.query("SELECT 1 FROM api.ark_wraps WHERE user_id = $1", [userId]);
  const stored = await client.query(
    "INSERT INTO api.ark_wraps (user_id, wrap, id, at) VALUES ($1, $2, $3, $4) " +
      "ON CONFLICT (user_id) DO UPDATE SET wrap = EXCLUDED.wrap, id = EXCLUDED.id, at = EXCLUDED.at WHERE api.ark_wraps.id <> EXCLUDED.id " +
      "RETURNING id, at",
    [userId, wrap, id, now],
  );
  if (before.rows.length > 0 && stored.rows.length > 0) {
    await queueNotice(client, userId, { kind: "recovery" }, now);
  }
  return stored;
}

/** `get_ark_wrap` (rule 97): the user's recovery wrap, for a device joining the account with the words; `wrap_not_found` without one. */
export function getArkWrap(pool: pg.Pool): RouteHandler {
  return async ({ user }) => {
    const { rows } = await pool.query("SELECT wrap, id, at FROM api.ark_wraps WHERE user_id = $1", [user.id]);
    if (rows.length === 0) {
      return refusal("wrap_not_found");
    }
    const row = wrapRow.parse(rows[0]);
    return ok({ wrap: encodeBase64url(row.wrap), id: encodeBase64url(row.id), at: row.at });
  };
}
