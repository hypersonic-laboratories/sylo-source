// Intents (docs/specs/backend-api/v1.md, rules 26 to 29, 61 and 83): your Sylo registers each intent before it uses it, and every request it
// makes under one is checked again, the intent against the user's chain and cancel records as they are now, then the activation the request
// came from. The Rust core runs both checks; the backend keeps what it registered and each root's read budget.
import { checkActivationReceipt, checkActivationRequest, checkIntentNow, type ScopeEpoch } from "@sylo/protocol/api/rules";
import { activationHeaders, serviceHeaders } from "@sylo/protocol/api/service";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type pg from "pg";
import * as z from "zod";
import type { User } from "../auth/users.ts";
import type { CancelRecord, Core, CoreResult, HeldChain, VerifiedIntent } from "../core.ts";
import { deleteInBatches } from "../db/sweep.ts";
import { receiptKeyFor } from "../keyrelease.ts";
import { type Answer, ok, refusal } from "./answers.ts";
import type { ChainCache } from "./chains.ts";
import type { PipelineDeps, RouteHandler } from "./pipeline.ts";

type Queryable = Pick<pg.Pool, "query">;

/** An intent a service request was made under, once rules 26 and 83 passed: what it grants, and its root's read budget. */
export interface GrantedIntent {
  /** The number the backend gave the registration: request logs name the intent by it, never by its id (rule 29). */
  readonly number: number;
  readonly id: Uint8Array;
  /** The intent itself, or the routine or task intent a renewal renews: whose `used` counts the reads (rule 28). */
  readonly root: Uint8Array;
  readonly kind: string;
  readonly scopes: readonly ScopeEpoch[];
  readonly reads: number;
  /** The activation key object the request came from, which its activation request verified against (rule 83). */
  readonly activation: Uint8Array;
  /** The receipt the request carried, when the intent had ended since the release it records (rule 26, step 3's exception): the entry is kept under a key derived from it. */
  readonly late?: Uint8Array;
}

const scopesSchema = z.array(z.strictObject({ scope: z.string(), epoch: z.int() }));
const registeredRow = z.strictObject({
  number: z.int(),
  kind: z.string(),
  root: z.instanceof(Uint8Array),
  intent: z.instanceof(Uint8Array),
  scopes: scopesSchema,
  reads: z.int(),
});
export type Registered = z.infer<typeof registeredRow>;

/** An intent registered for this user under its id, if there is one: intents are registered per account (rule 61). */
export async function registeredIntent(db: Queryable, userId: string, id: Uint8Array): Promise<Registered | undefined> {
  const { rows } = await db.query("SELECT number, kind, root, intent, scopes, reads FROM api.intents WHERE user_id = $1 AND id = $2", [userId, id]);
  return rows.length === 0 ? undefined : registeredRow.parse(rows[0]);
}

const cancelRow = z.strictObject({ names: z.enum(["intent", "routine", "task"]), target: z.string() });

/** The user's cancel records, which every verification of an intent takes (rule 88). */
export async function cancelRecords(db: Queryable, userId: string): Promise<CancelRecord[]> {
  const { rows } = await db.query("SELECT names, target FROM api.cancels WHERE user_id = $1", [userId]);
  return rows.map((row: unknown): CancelRecord => {
    const { names, target } = cancelRow.parse(row);
    if (names === "intent") {
      return { intent: decodeBase64url(target) ?? new Uint8Array() };
    }
    return names === "routine" ? { routine: target } : { task: target };
  });
}

// The chain every intent is verified against: a user with an account has one, which the core may still refuse as it is now.
export function chainOrRefusal(held: CoreResult<{ readonly chain: HeldChain }> | undefined): { readonly chain: HeldChain } | { readonly answer: Answer } {
  if (held === undefined) {
    return { answer: refusal("intent_refused", "chain_broken") };
  }
  return held.ok ? { chain: held.chain } : { answer: refusal("intent_refused", held.code) };
}

/** What refuses an intent before it is verified: the core's code for bytes that don't decode, and for a hands intent, which opens no data and has no read budget, so is never registered (rule 143), `wrong_audience`. */
function refusedAtDecode(decoded: ReturnType<Core["decodeIntent"]>): string | undefined {
  if (!decoded.ok) {
    return decoded.code;
  }
  return decoded.kind === "hands" ? "wrong_audience" : undefined;
}

/**
 * `post_intent` (rule 27): the intent decoded, a renewal's root looked up, the intent verified as a reader verifies one with the user's cancel
 * records, then kept. Registering again answers the same, with `used` as it stands.
 */
export function postIntent(pool: pg.Pool, core: Core, chains: ChainCache): RouteHandler {
  return async ({ user, body, now }) => {
    const { intent } = body as { readonly intent: Uint8Array };
    const decoded = core.decodeIntent(intent);
    const refused = refusedAtDecode(decoded);
    if (refused !== undefined || !decoded.ok) {
      return refusal("intent_refused", refused);
    }
    let parent: Registered | undefined;
    if (decoded.kind === "renewal") {
      parent = decoded.parent === null ? undefined : await registeredIntent(pool, user.id, decoded.parent);
      if (parent === undefined) {
        return refusal("unknown_intent");
      }
    }
    const cancelled = await cancelRecords(pool, user.id);
    const verified = await chains.with(pool, user.id, async (held): Promise<CoreResult<VerifiedIntent> | { readonly answer: Answer }> => {
      const chain = chainOrRefusal(held);
      return "answer" in chain ? chain : chain.chain.verifyIntent({ intent, now, parent: parent?.intent ?? null, cancelled });
    });
    if ("answer" in verified) {
      return verified.answer;
    }
    return verified.ok ? keep(pool, user.id, { intent, verified, parent, now }) : refusal("intent_refused", verified.code);
  };
}

/** Keeps a verified intent, once, with its root's read budget, and answers what it grants and what the root has used (rule 27). */
export async function keep(
  pool: Queryable,
  userId: string,
  given: { readonly intent: Uint8Array; readonly verified: VerifiedIntent; readonly parent: Registered | undefined; readonly now: number },
): Promise<Answer> {
  const { id, root, kind, nbf, exp } = given.verified;
  const scopes = given.verified.scopes.map(({ scope, epoch }) => ({ scope, epoch }));
  const reads = given.verified.reads ?? given.parent?.reads;
  if (reads === undefined) {
    throw new Error("the core verified an intent with no read budget that renews none");
  }
  await pool.query(
    "INSERT INTO api.intents (user_id, id, kind, root, intent, scopes, nbf, exp, reads, registered) " +
      "VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT (user_id, id) DO NOTHING",
    [userId, id, kind, root, given.intent, JSON.stringify(scopes), nbf, exp, reads, given.now],
  );
  const { rows } = await pool.query("SELECT used FROM api.intents WHERE user_id = $1 AND id = $2", [userId, root]);
  const used = z.strictObject({ used: z.int() }).parse(rows[0]).used;
  const answer = { id: encodeBase64url(id), kind, scopes, nbf, exp, reads, used };
  return ok(kind === "renewal" ? { ...answer, parent: encodeBase64url(root) } : answer);
}

/** What rules 26 and 83 check of a service request to a route that takes an intent. */
export interface IntentRequest {
  /** The route the request is for: one that only logs a release takes an intent that has ended since (`checkIntentNow`). */
  readonly route: string;
  /** `Sylo-Intent`'s 32 bytes, as rule 15 read them. */
  readonly intent: Uint8Array;
  readonly method: string;
  readonly target: string;
  readonly bodyDigest: Uint8Array;
  readonly headers: ReadonlyMap<string, readonly string[]>;
  readonly now: number;
}

function single(headers: ReadonlyMap<string, readonly string[]>, name: string): string | undefined {
  const values = headers.get(name);
  return values?.length === 1 ? values[0] : undefined;
}

/** The receipt a late entry is kept by (rule 68, step 1): only an entry admitted for an intent that has ended, and only a request that carried one. */
function lateReceipt(admitted: { readonly late: boolean }, receipt: { readonly receipt: Uint8Array } | null): { readonly late?: Uint8Array } {
  return admitted.late && receipt !== null ? { late: receipt.receipt } : {};
}

/**
 * Rule 26's steps 2 to 4 and rule 83, in their order: an intent registered for this user, verified again against the chain and the cancel
 * records as they are now (a renewal with its root), then the activation request against the intent, the request's digest and, under a
 * routine, task or renewal intent, the receipt it carries with the key-release Worker's key from the build.
 */
export async function checkIntent(
  deps: Pick<PipelineDeps, "pool" | "core" | "chains" | "config">,
  user: User,
  request: IntentRequest,
): Promise<{ readonly intent: GrantedIntent } | { readonly answer: Answer }> {
  const { pool, chains } = deps;
  const registered = await registeredIntent(pool, user.id, request.intent);
  if (registered === undefined) {
    return { answer: refusal("unknown_intent") };
  }
  // A renewal's root was registered before it (rule 27) and is kept at least as long.
  const parent = registered.kind === "renewal" ? ((await registeredIntent(pool, user.id, registered.root))?.intent ?? null) : null;
  const cancelled = await cancelRecords(pool, user.id);
  const digest = deps.core.requestDigest({ method: request.method, target: request.target, bodyDigest: request.bodyDigest });
  const header = (name: string): Uint8Array => decodeBase64url(single(request.headers, name) ?? "") ?? new Uint8Array();
  const sent = single(request.headers, activationHeaders.receipt) === undefined ? null : header(activationHeaders.receipt);
  // The Worker's key comes from the build's key set, never the request (rule 84): the generation the receipt's `by` names.
  const receipt = sent === null ? null : { receipt: sent, keyreleasePk: receiptKeyFor(deps.core, deps.config.keyreleaseKeySet, sent) };
  return chains.with(pool, user.id, async (held) => {
    const chain = chainOrRefusal(held);
    if ("answer" in chain) {
      return chain;
    }
    const verified = chain.chain.verifyIntent({ intent: registered.intent, now: request.now, parent, cancelled });
    // Rule 26, step 3: as the intent verifies now, except that an entry for a release the Worker made is taken under an intent cancelled or ended since.
    const admitted = checkIntentNow(verified, { route: request.route, kind: registered.kind });
    if (!admitted.ok) {
      return { answer: refusal("intent_refused", admitted.code) };
    }
    const { number, root, kind, reads } = registered;
    const scopes = verified.ok ? verified.scopes : registered.scopes;
    if (!checkActivationReceipt({ kind, receipt: receipt !== null }).ok) {
      return { answer: refusal("invalid_request") };
    }
    const activation = chain.chain.verifyActivationRequest({
      intent: registered.intent,
      activation: header(activationHeaders.activation),
      request: header(activationHeaders.activationRequest),
      digest,
      receipt,
    });
    if (!activation.ok) {
      return { answer: refusal("activation_refused", activation.code) };
    }
    const same = checkActivationRequest(
      { time: single(request.headers, serviceHeaders.time) ?? "", nonce: single(request.headers, serviceHeaders.nonce) ?? "" },
      activation,
    );
    if (!same.ok) {
      return { answer: refusal("activation_refused", "wrong_request") };
    }
    return {
      intent: { number, id: request.intent, root, kind, scopes, reads, activation: header(activationHeaders.activation), ...lateReceipt(admitted, receipt) },
    };
  });
}

/** How long an intent is kept past its `exp`: far longer than a request verified under it before then takes to charge its root's budget. */
export const INTENT_KEEP_MS = 24 * 3_600_000;

/**
 * Forgets the intents a day past their `exp` (rule 29 keeps them only until it), and answers how many went. No renewal ends after its root
 * (crypto objects rules 69 and 70), so a root goes with or after its renewals, never while one is live. Cancel records stay, for good.
 */
export function sweepIntents(db: Queryable, now: number): Promise<number> {
  return deleteInBatches(db, "DELETE FROM api.intents WHERE ctid IN (SELECT ctid FROM api.intents WHERE exp < $1 LIMIT $2)", now - INTENT_KEEP_MS);
}
