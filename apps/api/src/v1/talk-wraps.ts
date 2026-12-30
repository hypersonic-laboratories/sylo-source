// Talk wraps (docs/specs/backend-api/v1.md, rule 244, from change `talk-wraps`; crypto objects rules 389 and 390): a talk secret of the account's,
// sealed to the recipient key of a web entry, which a full device puts when the person gave that browser their chats, and the web device reads to open
// them. The backend can't open one, and a wrap it forged opens nothing a web device uses, so what it checks is only that a wrap is the one its place
// says: the device the head lists, a count of rotations the chain has reached, the context and the recipient key the head lists. It can't read the
// `device` record that says whether the browser has chats (rule 152), and doesn't look: a full device decides whom it posts for. Closed where no chat
// is open: on every deployment held as `production` is, a standalone one too (rule 228), as `put_talk_card` is (rule 236).

import { TALK_WRAPS_PER_DEVICE } from "@sylo/protocol/api/routes";
import { sameValue } from "@sylo/protocol/api/rules";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type pg from "pg";
import * as z from "zod";
import { type Deployment, isLenient } from "../config.ts";
import type { Core, DecodedHead } from "../core.ts";
import { type Answer, ok, refusal } from "./answers.ts";
import type { ChainCache } from "./chains.ts";
import type { RouteHandler } from "./pipeline.ts";
import { asUser, withChain } from "./transaction.ts";
import { isRetired, newestDecodedHead, webEntryOf } from "./web-device.ts";

type Queryable = Pick<pg.Pool, "query">;

export interface TalkWrapDeps {
  readonly pool: pg.Pool;
  readonly core: Core;
  readonly chains: ChainCache;
  readonly deployment: Deployment;
}

const wrapRow = z.strictObject({ rotations: z.coerce.number().int(), n: z.coerce.number().int(), envelope: z.instanceof(Uint8Array) });

/** Rule 389's context for a talk wrap of this account, device, count of rotations and number: the only one a wrap for them may carry. */
export function talkWrapContext(account: Uint8Array, device: Uint8Array, rotations: number, n: number) {
  return { use: "talk-wrap", account, device, rotations, n };
}

/** Rule 244's refusal on a deployment with no chats, before anything is read. */
function closed(deployment: Deployment): Answer | undefined {
  return isLenient(deployment) ? undefined : refusal("card_refused", "closed");
}

interface Wrap {
  readonly account: Uint8Array;
  readonly device: Uint8Array;
  readonly rotations: number;
  readonly n: number;
  readonly envelope: Uint8Array;
}

// Rule 244's checks of the envelope, after the device is known to be a live web entry and the numbers in reach: its header, its context, its recipient.
function envelopeRefusal(core: Core, head: DecodedHead, wrap: Wrap): Answer | undefined {
  const { account, device, rotations, n, envelope } = wrap;
  const decoded = core.decodeEnvelope(envelope, envelope.length);
  if (!decoded.ok) {
    return refusal("invalid_envelope", decoded.code);
  }
  if (!sameValue(decoded.header.ctx, talkWrapContext(account, device, rotations, n))) {
    return refusal("wrong_context");
  }
  const recipient = webEntryOf(head, device)?.recipient;
  if (recipient === undefined || decoded.header.kem !== recipient.kem || !sameValue(decoded.header.kid, recipient.kid)) {
    return refusal("wrong_recipient");
  }
  return undefined;
}

// A 1025th wrap for the device: one more than it holds, unless it replaces the one held for the same numbers.
async function overQuota(client: pg.PoolClient, userId: string, wrap: Wrap): Promise<boolean> {
  const { rows } = await client.query("SELECT count(*)::int AS n FROM api.talk_wraps WHERE user_id = $1 AND device = $2 AND NOT (rotations = $3 AND n = $4)", [
    userId,
    wrap.device,
    wrap.rotations,
    wrap.n,
  ]);
  return Number(rows[0]?.n ?? 0) >= TALK_WRAPS_PER_DEVICE;
}

// Rule 244's checks after the device, in its order: the count of rotations, the envelope, then the device's quota.
async function wrapRefusal(client: pg.PoolClient, deps: TalkWrapDeps, sent: { readonly userId: string; readonly head: DecodedHead; readonly wrap: Wrap }) {
  const { userId, head, wrap } = sent;
  // A count of rotations the stored chain hasn't reached names a talk secret no full device can have made yet; the path held `n` to 1 to 2^32 - 1.
  const reached = await withChain(deps.chains, client, userId, (chain) => chain.lineState().rotations);
  if (wrap.rotations > reached) {
    return refusal("invalid_request");
  }
  return envelopeRefusal(deps.core, head, wrap) ?? ((await overQuota(client, userId, wrap)) ? refusal("quota_exceeded") : undefined);
}

/**
 * `put_talk_wrap` (rule 244), after the request pipeline refused every proof but a full device's (rule 148). The user's row is held for the checks and the
 * write, as a head's is, so a head that drops the device can't land between them and leave a wrap behind it.
 */
export function putTalkWrap(deps: TalkWrapDeps): RouteHandler {
  return ({ user, params, body, now }) => {
    const shut = closed(deps.deployment);
    if (shut !== undefined) {
      return Promise.resolve(shut);
    }
    return asUser(deps.pool, user.id, async (client) => {
      const device = decodeBase64url(String(params.device)) ?? new Uint8Array();
      const head = await newestDecodedHead(client, deps.core, user.id);
      if (user.account === null || head === undefined || webEntryOf(head, device) === undefined || (await isRetired(client, user.id, device))) {
        return refusal("unknown_device");
      }
      const { envelope } = body as { readonly envelope: Uint8Array };
      const wrap: Wrap = { account: new Uint8Array(user.account), device, rotations: Number(params.rotations), n: Number(params.n), envelope };
      const refused = await wrapRefusal(client, deps, { userId: user.id, head, wrap });
      if (refused !== undefined) {
        return refused;
      }
      await client.query(
        "INSERT INTO api.talk_wraps (user_id, device, rotations, n, envelope, at) VALUES ($1, $2, $3, $4, $5, $6) " +
          "ON CONFLICT (user_id, device, rotations, n) DO UPDATE SET envelope = EXCLUDED.envelope, at = EXCLUDED.at",
        [user.id, device, wrap.rotations, wrap.n, envelope, now],
      );
      return ok({});
    });
  };
}

/**
 * `get_talk_wraps` (rule 244), after the pipeline checked that the proof is by a device the newest head lists: every wrap held for the device the path
 * names, oldest number first, which only that device's own proof reads. An answer with none is how its key page learns its chats were taken back.
 */
export function getTalkWraps(deps: TalkWrapDeps): RouteHandler {
  return async ({ user, params, proof }) => {
    const shut = closed(deps.deployment);
    if (shut !== undefined) {
      return shut;
    }
    const device = decodeBase64url(String(params.device)) ?? new Uint8Array();
    if (proof === undefined || !Buffer.from(proof.device).equals(device)) {
      return refusal("wrong_device");
    }
    const { rows } = await deps.pool.query("SELECT rotations, n, envelope FROM api.talk_wraps WHERE user_id = $1 AND device = $2 ORDER BY rotations, n", [
      user.id,
      device,
    ]);
    const wraps = rows
      .map((row: unknown) => wrapRow.parse(row))
      .map((wrap) => ({ rotations: wrap.rotations, n: wrap.n, envelope: encodeBase64url(wrap.envelope) }));
    return { ...ok({ wraps }), log: { wraps: wraps.length } };
  };
}

/**
 * `delete_talk_wraps` (rule 244), after the pipeline refused every proof but a full device's (rule 148): every talk wrap of the device the path names,
 * which a full device sends when the person takes that browser's chats back (rule 152). A device with none answers the same.
 */
export function deleteTalkWraps(deps: TalkWrapDeps): RouteHandler {
  return async ({ user, params }) => {
    const shut = closed(deps.deployment);
    if (shut !== undefined) {
      return shut;
    }
    await deleteTalkWrapsOf(deps.pool, user.id, decodeBase64url(String(params.device)) ?? new Uint8Array());
    return ok({});
  };
}

/** Every talk wrap held for a device: when it is retired (rule 150), or its chats are taken back (rule 152). */
export async function deleteTalkWrapsOf(db: Queryable, userId: string, device: Uint8Array): Promise<void> {
  await db.query("DELETE FROM api.talk_wraps WHERE user_id = $1 AND device = $2", [userId, device]);
}

/** Rule 244, for a head that was just stored: the talk wraps of a device it no longer lists as a web entry. Run in the transaction that stores the head. */
export async function pruneTalkWraps(db: Queryable, userId: string, head: DecodedHead): Promise<void> {
  await db.query("DELETE FROM api.talk_wraps WHERE user_id = $1 AND NOT (device = ANY ($2::bytea[]))", [userId, head.web.map((entry) => entry.id)]);
}
