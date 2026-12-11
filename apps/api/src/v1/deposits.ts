// Deposits (docs/specs/backend-api/v1.md, rules 99 to 104): a routine's, task's or renewal's scope keys, sealed by a device to the key-release
// Worker's recipient and kept here as given, for that Worker alone. The backend can't open one: it checks the intent a deposit is for and the
// envelope's form and context, keeps one per intent, and deletes it with the cancel that ends it or once its intent has expired.
import { sameValue } from "@sylo/protocol/api/rules";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type pg from "pg";
import * as z from "zod";
import type { Core, CoreResult, VerifiedIntent } from "../core.ts";
import { deleteInBatches } from "../db/sweep.ts";
import { type Answer, ok, refusal } from "./answers.ts";
import type { ChainCache } from "./chains.ts";
import { cancelRecords, chainOrRefusal, type Registered, registeredIntent } from "./intents.ts";
import type { RouteHandler } from "./pipeline.ts";
import { asUser } from "./transaction.ts";

type Queryable = Pick<pg.Pool, "query">;

/** The kinds a deposit is made for (rule 99): the intents the key-release Worker redeems. */
const DEPOSIT_KINDS = new Set(["routine", "task", "renewal", "web"]);
const depositRow = z.strictObject({ deposit: z.instanceof(Uint8Array), at: z.int() });

/** The context a deposit is sealed with (rule 100, step 6; crypto objects spec, rule 83). */
export function depositContext(intent: Uint8Array) {
  return { use: "deposit", intent };
}

/** A deposit's intent once rule 100's steps 1 to 4 passed: what it verified as, and the routine or task its root names. */
interface DepositIntent {
  readonly verified: VerifiedIntent;
  readonly routine: string | null;
  readonly task: string | null;
}

interface Store {
  readonly core: Core;
  readonly chains: ChainCache;
}

// Rule 100's steps 1 to 4: the intent's form, its kind, a renewal's root registered for this user, then the intent verified as rule 27
// verifies one, with the user's cancel records, at `now`.
async function depositIntent(store: Store, client: pg.PoolClient, userId: string, intent: Uint8Array, now: number): Promise<DepositIntent | Answer> {
  const decoded = store.core.decodeIntent(intent);
  if (!decoded.ok) {
    return refusal("intent_refused", decoded.code);
  }
  if (!DEPOSIT_KINDS.has(decoded.kind)) {
    return refusal("intent_refused", "wrong_audience");
  }
  const parent = decoded.kind === "renewal" ? await renewed(client, userId, decoded.parent) : undefined;
  if (parent === null) {
    return refusal("unknown_intent");
  }
  const cancelled = await cancelRecords(client, userId);
  const verified = await store.chains.with(client, userId, async (held): Promise<CoreResult<VerifiedIntent> | { readonly answer: Answer }> => {
    const chain = chainOrRefusal(held);
    return "answer" in chain ? chain : chain.chain.verifyIntent({ intent, now, parent: parent?.intent ?? null, cancelled });
  });
  if ("answer" in verified) {
    return verified.answer;
  }
  if (!verified.ok) {
    return refusal("intent_refused", verified.code);
  }
  // A renewal names no routine or task of its own: it serves its root's, which a cancel naming that routine or task ends too.
  const work = parent === undefined ? verified : store.core.decodeIntent(parent.intent);
  return { verified, routine: work.ok ? work.routine : null, task: work.ok ? work.task : null };
}

// A renewal's root, registered for this user (rule 27); null when it names none or one not registered.
async function renewed(client: pg.PoolClient, userId: string, parent: Uint8Array | null): Promise<Registered | null> {
  return (parent === null ? undefined : await registeredIntent(client, userId, parent)) ?? null;
}

/**
 * `put_deposit` (rule 100): the intent decoded, its kind, a renewal's root looked up, the intent verified as rule 27 verifies one, then the
 * envelope and its context, in that order. It replaces the deposit held for the intent, so putting one again is how a device makes it again.
 * The checks and the write hold the user's row, as recording a cancel does, so a cancel is either seen here or deletes what this stored.
 */
export function putDeposit(pool: pg.Pool, core: Core, chains: ChainCache): RouteHandler {
  return ({ user, body, now }) =>
    asUser(pool, user.id, async (client) => {
      const { intent, deposit } = body as { readonly intent: Uint8Array; readonly deposit: Uint8Array };
      const checked = await depositIntent({ core, chains }, client, user.id, intent, now);
      if ("status" in checked) {
        return checked;
      }
      const { verified } = checked;
      const envelope = core.decodeEnvelope(deposit, deposit.length);
      if (!envelope.ok) {
        return refusal("invalid_envelope", envelope.code);
      }
      if (!sameValue(envelope.header.ctx, depositContext(verified.id))) {
        return refusal("wrong_context");
      }
      await client.query(
        "INSERT INTO api.deposits (user_id, intent, root, routine, task, deposit, exp, at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) " +
          "ON CONFLICT (user_id, intent) DO UPDATE SET deposit = EXCLUDED.deposit, at = EXCLUDED.at",
        [user.id, verified.id, verified.root, checked.routine, checked.task, deposit, verified.exp, now],
      );
      return ok({ intent: encodeBase64url(verified.id), at: now });
    });
}

/** `get_deposit` (rule 101), the key-release Worker's alone: the deposit held for an intent of this account, as stored. */
export function getDeposit(pool: pg.Pool): RouteHandler {
  return async ({ user, params }) => {
    const intent = decodeBase64url(String(params.intent)) ?? new Uint8Array();
    const { rows } = await pool.query("SELECT deposit, at FROM api.deposits WHERE user_id = $1 AND intent = $2", [user.id, intent]);
    if (rows.length === 0) {
      return refusal("deposit_not_found");
    }
    const row = depositRow.parse(rows[0]);
    return ok({ deposit: encodeBase64url(row.deposit), at: row.at });
  };
}

/** `delete_deposit` (rule 102): deletes the deposit held for an intent, if any. */
export function deleteDeposit(pool: pg.Pool): RouteHandler {
  return async ({ user, params }) => {
    const intent = decodeBase64url(String(params.intent)) ?? new Uint8Array();
    await pool.query("DELETE FROM api.deposits WHERE user_id = $1 AND intent = $2", [user.id, intent]);
    return ok({});
  };
}

/** What a cancel record names, as `post_cancel` records it: an intent by its id in base64url, a routine or a task by its id. */
export interface Cancelled {
  readonly names: "intent" | "routine" | "task";
  readonly target: string;
}

/** Rule 103: the deposits a cancel ends, deleted in the transaction that records it: of the intent and its renewals, or of the routine or task. */
export async function deleteCancelledDeposits(db: Queryable, userId: string, cancelled: Cancelled): Promise<void> {
  if (cancelled.names === "intent") {
    const intent = decodeBase64url(cancelled.target) ?? new Uint8Array();
    await db.query("DELETE FROM api.deposits WHERE user_id = $1 AND (intent = $2 OR root = $2)", [userId, intent]);
  } else if (cancelled.names === "routine") {
    await db.query("DELETE FROM api.deposits WHERE user_id = $1 AND routine = $2", [userId, cancelled.target]);
  } else {
    await db.query("DELETE FROM api.deposits WHERE user_id = $1 AND task = $2", [userId, cancelled.target]);
  }
}

/** Forgets the deposits whose intent has expired (rule 103 deletes them within a day after), and answers how many went. */
export function sweepDeposits(db: Queryable, now: number): Promise<number> {
  return deleteInBatches(db, "DELETE FROM api.deposits WHERE ctid IN (SELECT ctid FROM api.deposits WHERE exp < $1 LIMIT $2)", now);
}
