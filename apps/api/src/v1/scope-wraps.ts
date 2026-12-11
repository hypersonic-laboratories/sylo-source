// Scope wraps (docs/specs/backend-api/v1.md, rules 149 and 151; crypto objects spec, rule 256): the secret of one epoch of a scope, sealed to the
// recipient key of a web entry, which a full device puts when a head adds the epoch and the web device reads to open the new epoch of what it
// holds. The backend can't open one, and a wrap it forged opens nothing a web device accepts, so what it checks here is only that a wrap is
// the one its place says: the device, the scope and the epoch the head lists, the context and the recipient key the head lists.

import { sameValue } from "@sylo/protocol/api/rules";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type pg from "pg";
import * as z from "zod";
import type { Core, DecodedHead } from "../core.ts";
import { type Answer, ok, refusal } from "./answers.ts";
import type { RouteHandler } from "./pipeline.ts";
import { asUser } from "./transaction.ts";
import { isRetired, newestDecodedHead, webEntryOf } from "./web-device.ts";

type Queryable = Pick<pg.Pool, "query">;

/** The scopes a web device may hold (crypto objects rule 253), in the order a head lists them. */
export const WRAP_SCOPES: ReadonlySet<string> = new Set(["connectors", "conversation", "core", "files", "profile", "vault"]);

const wrapRow = z.strictObject({ scope: z.string(), epoch: z.coerce.number().int(), envelope: z.instanceof(Uint8Array) });

/** Rule 256's context for a scope wrap of this account, device, scope and epoch: the only one a wrap for them may carry. */
export function scopeWrapContext(account: Uint8Array, device: Uint8Array, scope: string, epoch: number) {
  return { use: "scope-wrap", account, device, scope, epoch };
}

interface Wrap {
  readonly account: Uint8Array;
  readonly device: Uint8Array;
  readonly scope: string;
  readonly epoch: number;
  readonly envelope: Uint8Array;
}

// Rule 149's checks of a wrap, after the device is known to be a live web entry: the scope and epoch, then the envelope, its context, its recipient.
function wrapRefusal(core: Core, head: DecodedHead | undefined, wrap: Wrap): Answer | undefined {
  const { account, device, scope, epoch, envelope } = wrap;
  if (!WRAP_SCOPES.has(scope) || !(head?.epochs ?? []).some((entry) => entry.scope === scope && entry.epoch === epoch)) {
    return refusal("invalid_request");
  }
  const decoded = core.decodeEnvelope(envelope, envelope.length);
  if (!decoded.ok) {
    return refusal("invalid_envelope", decoded.code);
  }
  if (!sameValue(decoded.header.ctx, scopeWrapContext(account, device, scope, epoch))) {
    return refusal("wrong_context");
  }
  const recipient = webEntryOf(head, device)?.recipient;
  if (recipient === undefined || decoded.header.kem !== recipient.kem || !sameValue(decoded.header.kid, recipient.kid)) {
    return refusal("wrong_recipient");
  }
  return undefined;
}

/**
 * `put_scope_wrap` (rule 149), after the request pipeline refused every proof but a full device's (rule 148). The user's row is held for the checks and the
 * write, as a head's is, so a head that drops the device or the epoch can't land between them and leave a wrap behind it.
 */
export function putScopeWrap(pool: pg.Pool, core: Core): RouteHandler {
  return ({ user, params, body, now }) =>
    asUser(pool, user.id, async (client) => {
      const device = decodeBase64url(String(params.device)) ?? new Uint8Array();
      const scope = String(params.scope);
      const epoch = Number(params.epoch);
      const head = await newestDecodedHead(client, core, user.id);
      const { envelope } = body as { readonly envelope: Uint8Array };
      const refused =
        user.account === null || webEntryOf(head, device) === undefined || (await isRetired(client, user.id, device))
          ? refusal("unknown_device")
          : wrapRefusal(core, head, { account: new Uint8Array(user.account), device, scope, epoch, envelope });
      if (refused !== undefined) {
        return refused;
      }
      await client.query(
        "INSERT INTO api.scope_wraps (user_id, device, scope, epoch, envelope, at) VALUES ($1, $2, $3, $4, $5, $6) " +
          "ON CONFLICT (user_id, device, scope, epoch) DO UPDATE SET envelope = EXCLUDED.envelope, at = EXCLUDED.at",
        [user.id, device, scope, epoch, envelope, now],
      );
      return ok({});
    });
}

/**
 * `get_scope_wraps` (rule 149), after the pipeline checked that the proof is by a device the newest head lists: the wraps held for the device the path
 * names, which only that device's own proof reads, for every epoch the newest head still lists.
 */
export function getScopeWraps(pool: pg.Pool, core: Core): RouteHandler {
  return async ({ user, params, proof }) => {
    const device = decodeBase64url(String(params.device)) ?? new Uint8Array();
    if (proof === undefined || !Buffer.from(proof.device).equals(device)) {
      return refusal("wrong_device");
    }
    const head = await newestDecodedHead(pool, core, user.id);
    const { rows } = await pool.query("SELECT scope, epoch, envelope FROM api.scope_wraps WHERE user_id = $1 AND device = $2 ORDER BY scope, epoch", [
      user.id,
      device,
    ]);
    const wraps = rows
      .map((row: unknown) => wrapRow.parse(row))
      .filter((wrap) => (head?.epochs ?? []).some((entry) => entry.scope === wrap.scope && entry.epoch === wrap.epoch))
      .map((wrap) => ({ scope: wrap.scope, epoch: wrap.epoch, envelope: encodeBase64url(wrap.envelope) }));
    return { ...ok({ wraps }), log: { wraps: wraps.length } };
  };
}

/** Every wrap held for a device: when the device is retired, removed or past its end (rules 149 and 150). */
export async function deleteWrapsOf(db: Queryable, userId: string, device: Uint8Array): Promise<void> {
  await db.query("DELETE FROM api.scope_wraps WHERE user_id = $1 AND device = $2", [userId, device]);
}

/**
 * Rule 149, for a head that was just stored: the wraps of a device it no longer lists as a web entry, and those of an epoch it no longer lists. Run in
 * the transaction that stores the head.
 */
export async function pruneWraps(db: Queryable, userId: string, head: DecodedHead): Promise<void> {
  await db.query(
    "DELETE FROM api.scope_wraps w WHERE w.user_id = $1 AND (NOT (w.device = ANY ($2::bytea[])) " +
      "OR NOT EXISTS (SELECT 1 FROM unnest($3::text[], $4::bigint[]) AS e (scope, epoch) WHERE e.scope = w.scope AND e.epoch = w.epoch))",
    [userId, head.web.map((entry) => entry.id), head.epochs.map((entry) => entry.scope), head.epochs.map((entry) => entry.epoch)],
  );
}
