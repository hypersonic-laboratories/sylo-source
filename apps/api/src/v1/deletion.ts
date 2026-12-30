// Deleting an account (docs/specs/backend-api/v1.md, rules 117 to 126): a deletion asked for and cancelled with a presence key's request proof,
// each told to the person by email, read by every device of the account, and purged once its wait ends: the bucket's bytes, every row of the
// user's in one transaction, the person's confirmation by email, then the edge's wipe of their Durable Object and key-release object and, apart
// from it, the sweep of what the bucket still holds under their id. The account's id stays, so its genesis never starts it again. While it waits,
// the edition stops what the account pays for from renewing (rule 177).
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type pg from "pg";
import * as z from "zod";
import type { EmailMessage, EmailSender } from "../auth/email.ts";
import type { BlobStore } from "../blob-store.ts";
import type { EndCustomer, EndRenewal } from "../edition.ts";
import { ApiError, errFields } from "../errors.ts";
import type { Logger } from "../log.ts";
import { emailLanguage, storedLanguage } from "../mail/language.ts";
import { deletedEmail, deletionCancelledEmail, deletionRequestedEmail } from "../mail/templates.ts";
import { ok, refusal } from "./answers.ts";
import { deleteBoxesTo } from "./contact-boxes.ts";
import type { JoinerHandler, RouteHandler } from "./pipeline.ts";
import { asUser, Locks } from "./transaction.ts";

type Queryable = Pick<pg.Pool, "query">;

const deletionRow = z.strictObject({
  proof: z.instanceof(Uint8Array),
  device: z.instanceof(Uint8Array),
  requested: z.int(),
  due: z.int(),
  started: z.int().nullable(),
});
interface DeletionRow {
  readonly proof: Uint8Array;
  readonly device: Uint8Array;
  readonly requested: number;
  readonly due: number;
  readonly started: number | null;
}
const dueRow = z.strictObject({ user_id: z.string() });
const purgedRow = z.strictObject({ account: z.instanceof(Uint8Array).nullable(), email: z.string().nullable(), lang: z.string().nullable() });
const addressRow = z.strictObject({ email: z.string().nullable() });
const objectRow = z.strictObject({ object: z.string() });
const unwipedRow = z.strictObject({ account: z.instanceof(Uint8Array), user_id: z.string() });
const renewingRow = z.strictObject({ user_id: z.string(), requested: z.int(), renewal_tries: z.int() });

/** How many pending deletions one pass stops the renewal of, at most (rule 177). */
export const RENEWAL_ENDS_PER_PASS = 5;
const RENEWAL_FIRST_RETRY_MS = 60_000;
const RENEWAL_LAST_RETRY_MS = 3_600_000;

/** How long after its `tries`-th failure a renewal end is tried again: a minute, doubling with each failure, an hour at most. */
export function renewalRetryMs(tries: number): number {
  return Math.min(RENEWAL_FIRST_RETRY_MS * 2 ** Math.max(0, tries - 1), RENEWAL_LAST_RETRY_MS);
}

/** How the edge was asked to wipe a purged account's objects (rule 122): it did, or the status it answered, 0 for none. */
export type Wiped = { readonly ok: true } | { readonly ok: false; readonly status: number };
/** Asks the edge's `edge_purge` to wipe the person's Durable Object and key-release object, with a purge token naming the purged user. */
export type EdgeWipe = (purged: Purged) => Promise<Wiped>;

/** A purged account, and the user it was, whom the purge token names. */
export interface Purged {
  readonly user: string;
  readonly account: Uint8Array;
}

/** The rows of the user's that the purge deletes (rule 121, step 3), children before what they reference; `api.users` goes last. */
export const USER_TABLES = [
  "changes",
  "changesets",
  "records",
  "blob_rewraps",
  "blob_deletes",
  "blobs",
  "unlock_log",
  "deposits",
  "intents",
  "cancels",
  "scope_wraps",
  "talk_wraps",
  "retired_devices",
  "ark_wraps",
  "mail_outbox",
  "mail_keys",
  "pairings",
  "logins",
  "joins",
  "join_notices",
  "devices",
  "bundle_heads",
  "sessions",
  "feedback",
  "person_report_evidence",
  "person_report_chat_evidence",
  "person_report_entries",
  "person_reports",
  "blocks",
  "warnings",
  "restrictions",
  "terms",
  "ai_consent",
  "contact_cards",
  "contact_photos",
  "contacts",
  "contact_card_puts",
  "contact_photo_puts",
  "invites",
  "slack_link_states",
  "slack_links",
  "peer_cards",
  "peer_lines",
  "talk_cards",
  "billing_counts",
  "billing_codes",
  "billing_accounts",
  "apple_subscriptions",
  "apple_accounts",
  "deletions",
] as const;

async function deletionOf(db: Queryable, userId: string): Promise<DeletionRow | undefined> {
  const { rows } = await db.query("SELECT proof, device, requested, due, started FROM api.deletions WHERE user_id = $1", [userId]);
  return rows.length === 0 ? undefined : deletionRow.parse(rows[0]);
}

/** A deletion as `get_deletion` answers it (rule 120). */
function answerOf(row: DeletionRow) {
  const deletion = {
    requested: row.requested,
    due: row.due,
    device: encodeBase64url(row.device),
    proof: encodeBase64url(row.proof),
    started: row.started !== null,
  };
  return { deletion };
}

/** Where the person hears of their deletion (rule 126): the sender sign-in codes go through, none in a deployment without one, and the log. */
export interface DeletionNotices {
  readonly email: EmailSender | undefined;
  readonly log: Logger;
}

/** Which of rule 126's emails a `deletion.notice` line is about. */
type NoticeKind = "requested" | "cancelled" | "deleted";

type Words = Pick<EmailMessage, "subject" | "text" | "html" | "attachments">;

/** An email for the person once the transaction that decided it has committed: their address, read in it, and what the email says. */
interface Due {
  notice?: { readonly address: string | null; readonly words: Words };
}

/**
 * `post_deletion` (rule 118). The pipeline checked its proof with a presence key; a user with a deletion already gets it again, unchanged, so
 * a retry whose answer was lost keeps the first `due`, and sends no second notice.
 */
export function postDeletion(pool: pg.Pool, waitMs: number, notices: DeletionNotices): RouteHandler {
  const { log } = notices;
  return async (context) => {
    const due: Due = {};
    const answer = await asUser(pool, context.user.id, async (client) => {
      const held = await deletionOf(client, context.user.id);
      if (held !== undefined) {
        return ok(answerOf(held));
      }
      const { proof, proofBytes, now } = context;
      if (proof === undefined || proofBytes === undefined) {
        throw new Error("a deletion reached its handler without the proof the pipeline checked");
      }
      const row: DeletionRow = { proof: proofBytes, device: proof.device, requested: now, due: now + waitMs, started: null };
      await client.query("INSERT INTO api.deletions (user_id, proof, device, requested, due) VALUES ($1, $2, $3, $4, $5)", [
        context.user.id,
        row.proof,
        row.device,
        row.requested,
        row.due,
      ]);
      log.event("deletion.requested", { user: context.user.id, wait_ms: waitMs });
      due.notice = { address: await addressOf(client, context.user.id), words: deletionRequestedEmail(row.due, emailLanguage(context.acceptLanguage)) };
      return ok(answerOf(row));
    });
    tellCommitted(notices, context.user.id, "requested", answer.status, due);
    return answer;
  };
}

/**
 * `delete_deletion` (rule 119): a pending deletion goes, in the transaction holding the user's row, which the purge's first step takes too.
 * Only a cancel that removed one sends the notice: a retry with none left sends nothing.
 */
export function deleteDeletion(pool: pg.Pool, notices: DeletionNotices): RouteHandler {
  const { log } = notices;
  return async (context) => {
    const due: Due = {};
    const answer = await asUser(pool, context.user.id, async (client) => {
      const held = await deletionOf(client, context.user.id);
      if (held !== undefined && held.started !== null) {
        return refusal("deletion_started");
      }
      if (held !== undefined) {
        await client.query("DELETE FROM api.deletions WHERE user_id = $1", [context.user.id]);
        log.event("deletion.cancelled", { user: context.user.id });
        due.notice = { address: await addressOf(client, context.user.id), words: deletionCancelledEmail(emailLanguage(context.acceptLanguage)) };
      }
      return ok({});
    });
    tellCommitted(notices, context.user.id, "cancelled", answer.status, due);
    return answer;
  };
}

async function addressOf(client: pg.PoolClient, userId: string): Promise<string | null> {
  const { rows } = await client.query("SELECT email FROM api.users WHERE id = $1", [userId]);
  return rows.length === 0 ? null : addressRow.parse(rows[0]).email;
}

// A request answered 200 committed what it decided; a refusal rolled it back, and tells nobody.
function tellCommitted(notices: DeletionNotices, user: string, kind: NoticeKind, status: number, due: Due): void {
  if (status === 200 && due.notice !== undefined) {
    tell(notices, user, kind, due.notice.address, due.notice.words);
  }
}

/**
 * Sends one of rule 126's emails to the user's address, never awaited, so a send that fails, bounces or hangs neither stops nor slows what it
 * tells of, and is never tried again. Logged with the user, which email it was and how its send ended, never the address.
 */
function tell(notices: DeletionNotices, user: string, kind: NoticeKind, address: string | null, words: Words): void {
  const { email, log } = notices;
  if (address === null || email === undefined) {
    log.event("deletion.notice", { user, kind, outcome: address === null ? "no_address" : "off" });
    return;
  }
  email.send({ to: address, ...words }).then(
    (outcome) => log.event("deletion.notice", { user, kind, outcome }),
    () => log.event("deletion.notice", { user, kind, outcome: "unknown" }),
  );
}

/**
 * `get_deletion` (rule 120): the user's deletion while there is one, and `{}` without. A read that found none because the purge deleted the
 * user while it was answered is refused `unauthenticated`, as any of the purged user's requests are after: `{}` says the deletion was
 * cancelled, and a device that reads it forgets the account is going.
 */
export function getDeletion(pool: pg.Pool): RouteHandler {
  return async ({ user }) => {
    const held = await deletionOf(pool, user.id);
    if (held === undefined && (await pool.query("SELECT 1 FROM api.users WHERE id = $1", [user.id])).rows.length === 0) {
      return refusal("unauthenticated");
    }
    return ok(held === undefined ? {} : answerOf(held));
  };
}

/** Whether `account` is one the backend purged (rule 123). */
export async function wasDeleted(db: Queryable, account: Uint8Array): Promise<boolean> {
  const { rowCount } = await db.query("SELECT 1 FROM api.deleted_accounts WHERE account = $1", [account]);
  return rowCount === 1;
}

/**
 * `get_purged` (rule 123): whether the account is one the backend purged, and nothing else of it. It takes no credential, as the purge ends every
 * session of the account's; a device erases what it kept of the account on this record, and never on a session that ended (rule 124).
 */
export function getPurged(pool: pg.Pool): JoinerHandler {
  return async ({ params }) => {
    // The route's schema took it as an account's id: 32 bytes, base64url.
    const account = decodeBase64url(String(params.account)) ?? new Uint8Array();
    return ok({ purged: await wasDeleted(pool, account) });
  };
}

export interface PurgeDeps {
  readonly pool: pg.Pool;
  /** Where blobs' bytes live; none, and there are none to remove. */
  readonly blobs: BlobStore | undefined;
  /** How the edge is asked to wipe; none while the edge's origin is unset, and the wipes wait. */
  readonly wipe: EdgeWipe | undefined;
  /** The sender sign-in codes go through, which sends the person's confirmation (rule 126); none, and none is sent. */
  readonly email: EmailSender | undefined;
  readonly log: Logger;
  /** How the account's Stripe customer goes first (rule 121, step 2a): `closed` where the edition has none, and an account with a customer then waits. */
  readonly endCustomer: EndCustomer;
  /** How a pending deletion's renewal is stopped (rule 177): `closed` where the edition has none, and nothing is asked. */
  readonly endRenewal: EndRenewal;
}

/** What one pass of the purge did: users purged, accounts whose objects the edge wiped, wipes still waiting, and renewals stopped. */
export interface PurgePass {
  readonly purged: number;
  readonly wiped: number;
  readonly waiting: number;
  readonly renewalsEnded: number;
}

/**
 * One pass of rule 121, which the backend runs once a minute: each due deletion started, then purged, then every purged account's objects
 * wiped at the edge, then pending deletions' renewal stopped (rule 177), then the bucket swept, last as nothing waits on it. Each step is safe to
 * repeat, so a pass cut short, or two replicas' passes at once, leave nothing half done for long.
 */
export async function purgeDue(deps: PurgeDeps, now: number): Promise<PurgePass> {
  const { rows } = await deps.pool.query("SELECT user_id FROM api.deletions WHERE due <= $1 ORDER BY due", [now]);
  let purged = 0;
  for (const { user_id: userId } of rows.map((row: unknown) => dueRow.parse(row))) {
    try {
      purged += (await purgeUser(deps, userId, now)) ? 1 : 0;
    } catch (error) {
      // Started deletions are taken up again on the next pass, from the step they reached.
      deps.log.event("deletion.failed", { user: userId, ...errFields(error) });
    }
  }
  const wipes = await wipePurged(deps, now);
  const renewalsEnded = await endRenewals(deps, now);
  await sweepPurged(deps, now);
  return { purged, ...wipes, renewalsEnded };
}

/**
 * Rule 177's renewal stop for the pending deletions that still need it, the fewest failed tries first, up to `RENEWAL_ENDS_PER_PASS`. A failure
 * puts the deletion off by `renewalRetryMs` and ends the step for this pass: a provider that is down would fail the rest alike, each after its
 * timeout. A cancel or the purge's start ends the tries: the step reads only pending deletions, and the edition checks again before it calls out
 * (`gone`). Each write names the deletion by when it was asked for, so one cancelled and asked again during a try is never marked by that try.
 */
async function endRenewals(deps: PurgeDeps, now: number): Promise<number> {
  if (deps.endRenewal === "closed") {
    return 0;
  }
  const { rows } = await deps.pool.query(
    `SELECT user_id, requested, renewal_tries FROM api.deletions
     WHERE started IS NULL AND renewal_ended IS NULL AND (renewal_next IS NULL OR renewal_next <= $1)
     ORDER BY renewal_tries, requested LIMIT $2`,
    [now, RENEWAL_ENDS_PER_PASS],
  );
  let ended = 0;
  for (const { user_id: user, requested, renewal_tries: tries } of rows.map((row: unknown) => renewingRow.parse(row))) {
    let outcome: "ended" | "gone";
    try {
      outcome = await deps.endRenewal({ user, requested });
    } catch (error) {
      const failed = tries + 1;
      await deps.pool.query("UPDATE api.deletions SET renewal_tries = $3, renewal_next = $4 WHERE user_id = $1 AND requested = $2", [
        user,
        requested,
        failed,
        now + renewalRetryMs(failed),
      ]);
      deps.log.event("deletion.renewal_failed", { user, tries: failed, ...errFields(error) });
      break;
    }
    if (outcome === "gone") {
      continue;
    }
    const marked = await deps.pool.query("UPDATE api.deletions SET renewal_ended = $3 WHERE user_id = $1 AND requested = $2", [user, requested, now]);
    if (marked.rowCount === 1) {
      deps.log.event("deletion.renewal_ended", { user });
      ended += 1;
    }
  }
  return ended;
}

// Steps 1 to 3 for one user. False when a cancel came first, or another pass purged the user meanwhile.
async function purgeUser(deps: PurgeDeps, userId: string, now: number): Promise<boolean> {
  const started = await asUser(deps.pool, userId, async (client) => {
    const held = await deletionOf(client, userId);
    if (held === undefined || held.due > now) {
      return ok({ purge: false });
    }
    if (held.started === null) {
      await client.query("UPDATE api.deletions SET started = $2 WHERE user_id = $1", [userId, now]);
      deps.log.event("deletion.started", { user: userId });
    }
    return ok({ purge: true });
  });
  if (started.body.purge !== true) {
    return false;
  }
  const began = performance.now();
  const objects = await blobObjects(deps.pool, userId);
  await removeObjects(deps.blobs, objects);
  await endBilling(deps, userId);
  const removed = await deleteRows(deps.pool, userId, now);
  if (removed === undefined) {
    return false;
  }
  deps.log.event("deletion.purged", {
    user: userId,
    rows: removed.rows,
    objects: objects.length,
    ms: Math.round(performance.now() - began),
  });
  // Rule 126's confirmation, to the address step 3 read before deleting it: as step 3 runs once, it goes once at most, never again from a purge
  // that goes on after a crash.
  tell(deps, userId, "deleted", removed.email, deletedEmail(now, storedLanguage(removed.lang)));
  return true;
}

/**
 * Step 2a: the account's Stripe customer is deleted, which cancels its subscriptions at once, before step 3 removes the only row that names it. A
 * Stripe failure, or a customer the edition has no way to end, leaves the account for the next pass: the purge never forgets a customer that is
 * still being charged (the billing spec's N9).
 */
async function endBilling(deps: PurgeDeps, userId: string): Promise<void> {
  const { rows } = await deps.pool.query("SELECT customer_id FROM api.billing_accounts WHERE user_id = $1", [userId]);
  if (rows.length === 0) {
    return;
  }
  if (deps.endCustomer === "closed") {
    throw new ApiError("deletion.billing_off", "the account has a Stripe customer and this deployment has no Stripe key to delete it");
  }
  await deps.endCustomer(z.strictObject({ customer_id: z.string() }).parse(rows[0]).customer_id);
}

async function blobObjects(db: Queryable, userId: string): Promise<string[]> {
  const { rows } = await db.query("SELECT object FROM api.blobs WHERE user_id = $1 AND object IS NOT NULL ORDER BY object", [userId]);
  return rows.map((row: unknown) => objectRow.parse(row).object);
}

async function removeObjects(blobs: BlobStore | undefined, objects: readonly string[]): Promise<void> {
  for (const object of objects) {
    await blobs?.delete(object);
  }
}

/**
 * What step 3 reads first, holding nothing (from 1.76): the invites the user made or used, and the users whose accounts the user's contact rows
 * name either way. From step 1 on these can only shrink: a redemption or a look refuses an invite whose inviter or redeemer is being purged
 * (rule 188, step 7), and `post_invite` refuses the user (rule 186, step 2b), so no new invite or row names the user.
 */
async function purgeReach(db: Queryable, userId: string): Promise<{ readonly invites: Uint8Array[]; readonly users: string[] }> {
  const invites = await db.query(
    "SELECT id FROM api.invites WHERE user_id = $1 UNION SELECT i.id FROM api.invites i JOIN api.users u ON u.account = i.used_by WHERE u.id = $1",
    [userId],
  );
  const users = await db.query(
    "SELECT u.id FROM api.contacts c JOIN api.users u ON u.account = c.contact WHERE c.user_id = $1 " +
      "UNION SELECT c.user_id FROM api.contacts c JOIN api.users me ON me.account = c.contact WHERE me.id = $1",
    [userId],
  );
  return {
    invites: invites.rows.map((row: { id: Uint8Array }) => row.id),
    users: users.rows.map((row: { id: string }) => row.id),
  };
}

/**
 * Step 3: every row of the user's in one transaction, the account recorded as deleted (rule 123), and the user gone, with the address the
 * confirmation goes to. From 1.76 it takes its rows in rule 234's order: the invites `purgeReach` read, by id, then the user rows of the user and
 * of each account its contact rows name either way, by user id; and it deletes, beside the user's own rows, the invites the user used, the rows
 * naming the account, and the boxes written to it. The Unlock Log refuses every delete but this transaction's, which names its user for itself
 * alone. Undefined when the user is gone already.
 */
async function deleteRows(
  pool: pg.Pool,
  userId: string,
  now: number,
): Promise<{ readonly rows: number; readonly email: string | null; readonly lang: string | null } | undefined> {
  const reach = await purgeReach(pool, userId);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const locks = new Locks(client);
    await locks.invites(reach.invites);
    const held = await locks.users([userId, ...reach.users]);
    const locked = await client.query("SELECT account, email, lang FROM api.users WHERE id = $1", [userId]);
    if (!held.has(userId) || locked.rows.length === 0) {
      await client.query("ROLLBACK");
      return undefined;
    }
    const { account, email, lang } = purgedRow.parse(locked.rows[0]);
    await client.query("SELECT set_config('sylo.purging', $1, true)", [userId]);
    let rows = 0;
    for (const table of USER_TABLES) {
      rows += (await client.query(`DELETE FROM api.${table} WHERE user_id = $1`, [userId])).rowCount ?? 0;
    }
    rows += (await client.query("DELETE FROM api.nonces WHERE kind = 'proof' AND owner = $1", [userId])).rowCount ?? 0;
    // From 1.76 the rows naming the account and the boxes written to it, from 1.77 its photos too, and the invites it used (rules 188, 232, 233
    // and 235), in both directions.
    rows += await deleteBoxesTo(client, userId);
    if (account !== null) {
      rows += (await client.query("DELETE FROM api.contacts WHERE contact = $1", [account])).rowCount ?? 0;
      rows += (await client.query("DELETE FROM api.invites WHERE used_by = $1", [account])).rowCount ?? 0;
    }
    if (email !== null) {
      rows += (await client.query("DELETE FROM api.email_codes WHERE email = $1", [email])).rowCount ?? 0;
    }
    if (account !== null) {
      await client.query("INSERT INTO api.deleted_accounts (account, deleted, user_id) VALUES ($1, $2, $3) ON CONFLICT (account) DO NOTHING", [
        account,
        now,
        userId,
      ]);
    }
    await client.query("INSERT INTO api.purge_sweeps (user_id, purged) VALUES ($1, $2)", [userId, now]);
    rows += (await client.query("DELETE FROM api.users WHERE id = $1", [userId])).rowCount ?? 0;
    await client.query("COMMIT");
    return { rows, email, lang };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

// Step 4: each purged account whose objects the edge hasn't wiped yet. The purged user's id is kept only until then, for the purge token.
async function wipePurged(deps: PurgeDeps, now: number): Promise<{ readonly wiped: number; readonly waiting: number }> {
  const { rows } = await deps.pool.query("SELECT account, user_id FROM api.deleted_accounts WHERE wiped IS NULL ORDER BY deleted LIMIT 100");
  const unwiped = rows.map((row: unknown) => unwipedRow.parse(row));
  if (deps.wipe === undefined) {
    if (unwiped.length > 0) {
      deps.log.event("deletion.wipe_waiting", { accounts: unwiped.length, reason: "edge_unconfigured" });
    }
    return { wiped: 0, waiting: unwiped.length };
  }
  let wiped = 0;
  for (const { account, user_id: user } of unwiped) {
    wiped += (await wipeOne(deps, deps.wipe, { user, account: new Uint8Array(account) }, now)) ? 1 : 0;
  }
  return { wiped, waiting: unwiped.length - wiped };
}

// One account's wipe, recorded once the edge did it: the purged user's id goes with that.
async function wipeOne(deps: PurgeDeps, wipe: EdgeWipe, purged: Purged, now: number): Promise<boolean> {
  const answer = await wipe(purged);
  if (!answer.ok) {
    deps.log.event("deletion.wipe_failed", { user: purged.user, status: answer.status });
    return false;
  }
  await deps.pool.query("UPDATE api.deleted_accounts SET wiped = $2, user_id = NULL WHERE account = $1 AND wiped IS NULL", [purged.account, now]);
  deps.log.event("deletion.wiped", { user: purged.user });
  return true;
}

/**
 * Step 5: removes the objects under each purged user's prefix that no row named: an upload cut short before its row, or one that landed after step 2.
 * Each upload holds the user's row until it ends, so none is under way once step 3 has deleted it. A user's row in `api.purge_sweeps`, written by
 * step 3, goes once theirs are removed. The never tried go first, then the longest since their last try, and a failure ends the step for this pass,
 * as a bucket that is down would fail the rest alike, each after its timeout: so no user's failing sweep keeps another's from its turn.
 */
async function sweepPurged(deps: PurgeDeps, now: number): Promise<void> {
  const { blobs } = deps;
  if (blobs === undefined) {
    // No store, so nothing to remove (`PurgeDeps`), and no reason to keep a purged user's id.
    await deps.pool.query("DELETE FROM api.purge_sweeps");
    return;
  }
  const { rows } = await deps.pool.query("SELECT user_id FROM api.purge_sweeps ORDER BY tried NULLS FIRST, purged LIMIT 100");
  for (const { user_id: user } of rows.map((row: unknown) => dueRow.parse(row))) {
    try {
      const left = await blobs.namesOf(user);
      await removeObjects(blobs, left);
      await deps.pool.query("DELETE FROM api.purge_sweeps WHERE user_id = $1", [user]);
      if (left.length > 0) {
        deps.log.event("deletion.swept", { user, objects: left.length });
      }
    } catch (error) {
      await deps.pool.query("UPDATE api.purge_sweeps SET tried = $2 WHERE user_id = $1", [user, now]);
      deps.log.event("deletion.sweep_failed", { user, ...errFields(error) });
      return;
    }
  }
}
