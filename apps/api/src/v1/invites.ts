// Invites at the backend (docs/specs/backend-api/v1.md, rules 186 to 188 and, from 1.76, 229 to 231 and 234; docs/specs/people/v1.md, rules
// 16 to 20 and 50 to 52): the record of an invite a person's device made, its limits, its cancellation, a look before joining, its one
// redemption, and the inviter's "Not them". The backend keeps an invite's id, inviter, kind and lookup, the hash of its lookup key, and from
// 1.76 the box of the inviter's invite card, and once redeemed the join proof and the redeemer's first id; never its secret, its lookup key or
// its MAC key, so it can neither open the link nor make or check the join proof. A redemption sends the lookup key, which the backend hashes
// and compares and then keeps nowhere; it makes a contact row for each side and stores the redeemer's card to the inviter (rules 232 and 233).
// Every reason an invite doesn't open for a redeemer or a look (no such invite, a wrong lookup key, its time, a cancel, another's use, an
// undo, its inviter's standing, deletion or 5000 rows, a block either way, either account's purge having started) is one refusal,
// `invite_invalid`, reached after every one of those checks ran, so its answer says nothing of which. The same in lab and in the default mode,
// the limits included (the people spec, rule 20): an invite reaches another person.
import { timingSafeEqual } from "node:crypto";
import {
  CONTACT_LIMITS,
  INVITE_LIMITS,
  type postInviteBodySchema,
  type postInvitePeekBodySchema,
  type postRedemptionBodySchema,
} from "@sylo/protocol/api/routes";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type pg from "pg";
import * as z from "zod";
import { sessionById } from "../auth/sessions.ts";
import type { Core } from "../core.ts";
import { deleteInBatches } from "../db/sweep.ts";
import { type Answer, ok, refusal } from "./answers.ts";
import { blockedEitherWay } from "./blocks.ts";
import { newestHead } from "./chain.ts";
import { deleteBoxesBetween } from "./contact-boxes.ts";
import { wasDeleted } from "./deletion.ts";
import { HourCounts, hasLine, limited, personRecordOf } from "./person-record.ts";
import type { RouteHandler } from "./pipeline.ts";
import { standingOf, standingRefusal } from "./standing.ts";
import { inLockOrder, inSnapshot, Locks, userIdOf } from "./transaction.ts";

type Queryable = Pick<pg.Pool, "query">;
type InviteBody = z.output<typeof postInviteBodySchema>;
type RedemptionBody = z.output<typeof postRedemptionBodySchema>;
type PeekBody = z.output<typeof postInvitePeekBodySchema>;

const DAY_MS = 86_400_000;
/** No account: what the checks of a redemption whose invite isn't found run against, so they run all the same (rule 188). */
const NO_ACCOUNT = new Uint8Array(32);

const bytesOrNull = z.instanceof(Uint8Array).nullable();
const inviteRow = z.strictObject({
  id: z.instanceof(Uint8Array),
  user_id: z.string(),
  kind: z.string(),
  lookup: z.instanceof(Uint8Array),
  made: z.int(),
  expires: z.int(),
  used_by: bytesOrNull,
  used: z.int().nullable(),
  cancelled: z.int().nullable(),
  card: bytesOrNull,
  join_proof: bytesOrNull,
  first_id: bytesOrNull,
  undone: z.int().nullable(),
});
type InviteRow = z.infer<typeof inviteRow>;

const COLUMNS = "id, user_id, kind, lookup, made, expires, used_by, used, cancelled, card, join_proof, first_id, undone";
const HELD_COLUMNS = COLUMNS.split(", ")
  .map((column) => `i.${column}`)
  .join(", ");
/** An invite as a redemption or a look reads it, with its inviter's account id, which every inviter has (an invite needs it, rule 186). */
const heldRow = inviteRow.extend({ inviter: z.instanceof(Uint8Array) });
type HeldInvite = z.infer<typeof heldRow>;

/** What the invite routes need beyond the pool: the core, which hashes a lookup key, and the multiplayer terms version the deployment names. */
export interface InviteDeps {
  readonly pool: pg.Pool;
  readonly core: Pick<Core, "inviteLookup" | "decodeBundleHead">;
  readonly required: string | undefined;
  /** The looks a user makes in an hour (rule 229): the spec's 60 unless a test gives fewer. */
  readonly looksPerHour?: number;
}

/** The invite id a path or query names, as the route's schema checked it: b64u of 16 bytes. */
function idOf(text: string | number | undefined): Uint8Array {
  const id = typeof text === "string" ? decodeBase64url(text) : undefined;
  if (id?.length !== 16) {
    throw new Error("an invite id the route's schema took is not 16 bytes");
  }
  return id;
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

/** The account the user acts with: every invite route needs it (rule 10, step 10), so the pipeline passed none without. */
function accountOf(account: Uint8Array | null): Uint8Array {
  if (account === null) {
    throw new Error("an invite route ran for a user with no account");
  }
  return account;
}

/** Whether an invite is kept (the people spec, rule 16): 90 days from `made`, whether or not the hourly sweep has deleted it yet. */
function keptAt(now: number): number {
  return now - INVITE_LIMITS.keptMs;
}

/** An invite as `post_invite` answers it (rule 186). */
function made(row: Pick<InviteRow, "id" | "kind" | "made" | "expires">) {
  return { id: encodeBase64url(row.id), kind: row.kind, made: row.made, expires: row.expires };
}

/** The UTC day `now` falls in, from its first millisecond. */
function dayStart(now: number): number {
  return now - (now % DAY_MS);
}

/** Whether the deletion of any of these users has started (rule 121, step 1). */
async function deletionStarted(db: Queryable, userIds: readonly string[]): Promise<boolean> {
  const { rows } = await db.query("SELECT 1 FROM api.deletions WHERE user_id = ANY($1::text[]) AND started IS NOT NULL", [userIds]);
  return rows.length > 0;
}

/** How many contact rows the user holds (rule 232), counted while its row is held where the count gates a write. */
async function rowCount(db: Queryable, userId: string): Promise<number> {
  const { rows } = await db.query("SELECT count(*)::int AS n FROM api.contacts WHERE user_id = $1", [userId]);
  return Number(rows[0]?.n ?? 0);
}

/**
 * Rule 186's limits, past its steps 1 to 3: 20 open invites (`too_many_invites`), then 5 made since the account began while it is less than a day
 * old, or 30 made this UTC day after (`rate_limited`), then from 1.76 5000 contact rows (`too_many_contacts`). Counted in the transaction holding
 * the user's row, so invites made at once can't both pass.
 */
async function limitRefusal(client: Queryable, userId: string, now: number): Promise<Answer | undefined> {
  const { rows } = await client.query(
    "SELECT (SELECT count(*)::int FROM api.invites WHERE user_id = $1 AND used IS NULL AND cancelled IS NULL AND expires >= $2) AS open, " +
      "(SELECT stored FROM api.bundle_heads WHERE user_id = $1 AND seq = 0) AS began",
    [userId, now],
  );
  const counts = z.strictObject({ open: z.int(), began: z.int() }).parse(rows[0]);
  if (counts.open >= INVITE_LIMITS.open) {
    return refusal("too_many_invites");
  }
  const firstDay = now - counts.began < INVITE_LIMITS.firstDayMs;
  const since = firstDay ? counts.began : dayStart(now);
  const today = await client.query("SELECT count(*)::int AS n FROM api.invites WHERE user_id = $1 AND made >= $2", [userId, since]);
  if (Number(today.rows[0]?.n ?? 0) >= (firstDay ? INVITE_LIMITS.firstDay : INVITE_LIMITS.perDay)) {
    return refusal("rate_limited");
  }
  return (await rowCount(client, userId)) >= CONTACT_LIMITS.rows ? refusal("too_many_contacts") : undefined;
}

/**
 * Rule 186's step 3: an invite with the id is kept. This user's same invite (its kind and lookup) is answered as stored, so a retry is safe and
 * changes nothing, its card included; any other is `invite_taken`. One past its 90 days is kept no more, so its id is free, whether or not the
 * sweep reached it.
 */
async function keptAnswer(client: Queryable, invite: InviteBody, userId: string, now: number): Promise<Answer | undefined> {
  await client.query("DELETE FROM api.invites WHERE id = $1 AND made <= $2", [invite.id, keptAt(now)]);
  const held = await client.query(`SELECT ${COLUMNS} FROM api.invites WHERE id = $1`, [invite.id]);
  if (held.rows.length === 0) {
    return undefined;
  }
  const row = inviteRow.parse(held.rows[0]);
  const same = row.user_id === userId && row.kind === invite.kind && sameBytes(row.lookup, invite.lookup);
  return same ? ok(made(row)) : refusal("invite_taken");
}

/**
 * The user's own refusals that come before anything of an invite (rules 186 and 188, steps 1 to 2a): restricted, then terms below the
 * multiplayer version (or none, or a deployment naming none), then, where `line` asks it, no line. A look (rule 229) asks no line.
 */
async function ownRefusal(client: Queryable, userId: string, deps: InviteDeps, now: number, line: boolean): Promise<Answer | undefined> {
  const refused = standingRefusal(await standingOf(client, userId, now), deps.required);
  if (refused !== undefined) {
    return refusal(refused);
  }
  return line && !(await hasLine(client, userId)) ? refusal("line_required") : undefined;
}

/**
 * From change `lockout-ends-invites` (rule 186), read holding the user's row: the request's session ended, or the device whose proof it
 * carries is no longer listed by the newest stored head, while it waited for that row. A rotation removed that device and ended the account's
 * unused invites (rule 198), so nothing it proves makes another after. The device counts, not the session: a session that never registered a
 * device survives a rotation, and the proof's device need not be the session's. The chain is read inside the user's row, the allowed order.
 */
async function endedRefusal(
  client: Queryable,
  deps: InviteDeps,
  asked: {
    readonly userId: string;
    readonly session: { readonly id: Uint8Array } | undefined;
    readonly proof: { readonly device: Uint8Array } | undefined;
    readonly now: number;
  },
): Promise<Answer | undefined> {
  const { userId, session, proof, now } = asked;
  if (session !== undefined && (await sessionById(client, session.id, userId, now)) === undefined) {
    return refusal("unauthenticated");
  }
  return proof !== undefined && !(await listedNow(client, deps.core, userId, proof.device)) ? refusal("unauthenticated") : undefined;
}

/** Whether the user's newest stored head lists `device`. */
async function listedNow(client: Queryable, core: Pick<Core, "decodeBundleHead">, userId: string, device: Uint8Array): Promise<boolean> {
  const newest = await newestHead(client, userId);
  const decoded = newest === undefined ? undefined : core.decodeBundleHead(newest.head);
  return decoded?.ok === true && decoded.devices.some((listed) => sameBytes(listed, device));
}

/** Rule 186's step 2b, read holding the user's row, which the purge's step 1 takes to mark the deletion started: no invite is made after it. */
async function startedRefusal(client: Queryable, userId: string): Promise<Answer | undefined> {
  return (await deletionStarted(client, [userId])) ? refusal("deletion_started") : undefined;
}

/**
 * `post_invite` (rule 186): after rule 10, in the transaction holding the invite row with the id, if any, and then the user's row (rule 234),
 * from change `lockout-ends-invites` a session that ended, or a proving device no longer listed, meanwhile (`unauthenticated`), then a
 * restricted user, then terms below the multiplayer version (or none, or a deployment naming none), then from 1.76 no line (`line_required`)
 * and a purge that has started (`deletion_started`), then an id already kept (answered as stored when it is this user's same invite, else `invite_taken`), then the limits. It stores the invite
 * with its card's box, which the backend never opens, and which runs out 7 days after it was made.
 */
export function postInvite(deps: InviteDeps): RouteHandler {
  return ({ user, body, now, session, proof }) =>
    inLockOrder(deps.pool, async (client, locks) => {
      const invite = body as InviteBody;
      // Rule 234's order: the invite row with the id, if one is kept (step 3 may delete one past its 90 days), then the user's row.
      await locks.invites([invite.id]);
      if (!(await locks.users([user.id])).has(user.id)) {
        return refusal("unauthenticated");
      }
      const own =
        (await endedRefusal(client, deps, { userId: user.id, session, proof, now })) ??
        (await ownRefusal(client, user.id, deps, now, true)) ??
        (await startedRefusal(client, user.id));
      if (own !== undefined) {
        return own;
      }
      // Step 3's kept invite, answered as stored or `invite_taken`, then the limits.
      const answered = (await keptAnswer(client, invite, user.id, now)) ?? (await limitRefusal(client, user.id, now));
      if (answered !== undefined) {
        return answered;
      }
      // Another user's invite of the same id, stored meanwhile, takes it: their transaction holds their row, not this one's.
      const stored = await client.query(
        `INSERT INTO api.invites (id, user_id, kind, lookup, made, expires, card) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (id) DO NOTHING RETURNING ${COLUMNS}`,
        [invite.id, user.id, invite.kind, invite.lookup, now, now + INVITE_LIMITS.lifeMs, invite.card],
      );
      return stored.rows.length === 0 ? refusal("invite_taken") : ok(made(inviteRow.parse(stored.rows[0])));
    });
}

/**
 * `delete_invite` (rule 187): cancels the user's own kept invite that is neither used nor cancelled, and answers `{}` whatever the id, another
 * user's included, so it says nothing of an id that isn't theirs. Never refused for standing or terms: it only takes something back. It holds
 * the invite's row before the user's, in rule 234's order, so it never waits in a circle with a redemption of the same invite.
 */
export function deleteInvite(pool: pg.Pool): RouteHandler {
  return ({ user, params, now }) =>
    inLockOrder(pool, async (client, locks) => {
      const id = idOf(params.invite);
      await locks.invites([id]);
      if (!(await locks.users([user.id])).has(user.id)) {
        return refusal("unauthenticated");
      }
      await client.query("UPDATE api.invites SET cancelled = $3 WHERE id = $1 AND user_id = $2 AND used IS NULL AND cancelled IS NULL AND made > $4", [
        id,
        user.id,
        now,
        keptAt(now),
      ]);
      return ok({});
    });
}

/**
 * `list_invites` (rule 187): the user's own kept invites, newest first by `made` and then by id, at most `limit` after the invite `after`, and
 * `next` while more follow. An `after` that isn't one of the user's kept invites starts nowhere: the answer holds none. From 1.76 a used invite
 * carries the join proof and the redeemer's first id its redemption carried, and `undone` once the inviter answered "Not them". Its card never.
 */
export function listInvites(pool: pg.Pool): RouteHandler {
  return async ({ user, params, now }) => {
    const limit = typeof params.limit === "number" ? params.limit : 100;
    const after = params.after === undefined ? null : idOf(params.after);
    const { rows } = await pool.query(
      `SELECT ${COLUMNS} FROM api.invites i WHERE user_id = $1 AND made > $2 AND ($3::bytea IS NULL OR (made, id) < ` +
        "(SELECT a.made, a.id FROM api.invites a WHERE a.id = $3 AND a.user_id = $1 AND a.made > $2)) ORDER BY made DESC, id DESC LIMIT $4",
      [user.id, keptAt(now), after, limit + 1],
    );
    const invites = rows.slice(0, limit).map((raw: unknown) => {
      const row = inviteRow.parse(raw);
      return {
        ...made(row),
        ...(row.cancelled === null ? {} : { cancelled: row.cancelled }),
        ...(row.used === null || row.used_by === null ? {} : { used: row.used, used_by: encodeBase64url(row.used_by) }),
        ...(row.join_proof === null || row.first_id === null ? {} : { proof: encodeBase64url(row.join_proof), first: encodeBase64url(row.first_id) }),
        ...(row.undone === null ? {} : { undone: row.undone }),
      };
    });
    const last = invites.at(-1);
    return ok(rows.length > limit && last !== undefined ? { invites, next: last.id } : { invites });
  };
}

/**
 * The kept invite with the id whose lookup is the one sent (rule 188, step 3), or undefined: no invite, or a lookup key that isn't its, which
 * are one and the same to the redeemer. A redemption calls it with the invite's row held already; a look in its snapshot.
 */
async function matchedInvite(client: Queryable, id: Uint8Array, lookup: Uint8Array, now: number): Promise<HeldInvite | undefined> {
  const { rows } = await client.query(
    `SELECT ${HELD_COLUMNS}, u.account AS inviter FROM api.invites i JOIN api.users u ON u.id = i.user_id WHERE i.id = $1 AND i.made > $2`,
    [id, keptAt(now)],
  );
  const held = rows.length === 0 ? undefined : heldRow.parse(rows[0]);
  return held !== undefined && sameBytes(held.lookup, lookup) ? held : undefined;
}

/** What steps 6 and 7 of rule 188 read, every one of them whichever holds, against no account where no invite matched. */
interface LinkReads {
  /** The user's rows, and whether one names the inviter (step 6). */
  readonly mine: number;
  readonly mineNamesInviter: boolean;
  /** Step 7 beyond the invite's own state: the inviter's standing or deletion, a block either way, the inviter's 5000 rows, a purge begun. */
  readonly refused: boolean;
}

/**
 * Rule 188's steps 6 and 7, read whichever of them, or of steps 3 to 5, holds, and one after another on the transaction's one client: so every
 * `invite_invalid` costs the same reads, a redemption's and a look's alike (rule 229).
 */
async function linkReads(
  client: Queryable,
  deps: InviteDeps,
  user: { readonly id: string; readonly account: Uint8Array },
  matched: HeldInvite | undefined,
  now: number,
): Promise<LinkReads> {
  const inviter = { id: matched?.user_id ?? "", account: matched?.inviter ?? NO_ACCOUNT };
  const standing = await standingOf(client, inviter.id, now);
  const deleted = await wasDeleted(client, inviter.account);
  const blocked = await blockedEitherWay(client, user, inviter.account);
  const { rows } = await client.query(
    "SELECT (SELECT count(*)::int FROM api.contacts WHERE user_id = $1) AS mine, " +
      "EXISTS (SELECT 1 FROM api.contacts WHERE user_id = $1 AND contact = $2) AS mine_names, " +
      "(SELECT count(*)::int FROM api.contacts WHERE user_id = $3) AS theirs, " +
      "EXISTS (SELECT 1 FROM api.contacts WHERE user_id = $3 AND contact = $4) AS theirs_names",
    [user.id, inviter.account, inviter.id, user.account],
  );
  const counts = z.strictObject({ mine: z.int(), mine_names: z.boolean(), theirs: z.int(), theirs_names: z.boolean() }).parse(rows[0]);
  const purging = await deletionStarted(client, [user.id, inviter.id]);
  const full = counts.theirs >= CONTACT_LIMITS.rows && !counts.theirs_names;
  return {
    mine: counts.mine,
    mineNamesInviter: counts.mine_names,
    refused: standingRefusal(standing, deps.required) !== undefined || deleted || blocked || full || purging,
  };
}

/** Whether this user used the invite, it isn't undone, and `used` is no more than 30 days ago (rule 188, step 5; rule 229). */
function usedByMe(invite: HeldInvite, account: Uint8Array, now: number): invite is HeldInvite & { readonly used: number } {
  return (
    invite.used !== null &&
    invite.used_by !== null &&
    sameBytes(invite.used_by, account) &&
    invite.undone === null &&
    now - invite.used <= CONTACT_LIMITS.undoMs
  );
}

type Decided = { readonly answer: Answer; readonly invite?: undefined } | { readonly answer?: undefined; readonly invite: HeldInvite };

/**
 * Rule 188's steps 3 to 7 once their reads ran: a refusal, `retry` for step 5's invite this user used, or the invite to go on with. A retry
 * past 30 days from `used`, or of an undone invite, goes on to step 7, where it is used, and so `invite_invalid`.
 */
function decide(
  invite: HeldInvite | undefined,
  user: { readonly id: string; readonly account: Uint8Array },
  reads: LinkReads,
  now: number,
  retry: (invite: HeldInvite & { readonly used: number }) => Answer,
): Decided {
  if (invite === undefined) {
    return { answer: refusal("invite_invalid") };
  }
  if (invite.user_id === user.id) {
    return { answer: refusal("own_account") };
  }
  // Step 5: an invite this user used is answered again only while it isn't undone and within 30 days of `used`; past that, or undone, it
  // goes on to step 7, past step 6, where it is used, and so `invite_invalid` whatever the user's rows hold.
  if (invite.used_by !== null && sameBytes(invite.used_by, user.account)) {
    return { answer: usedByMe(invite, user.account, now) ? retry(invite) : refusal("invite_invalid") };
  }
  if (reads.mine >= CONTACT_LIMITS.rows && !reads.mineNamesInviter) {
    return { answer: refusal("too_many_contacts") };
  }
  const closed = now > invite.expires || invite.cancelled !== null || invite.used !== null || invite.undone !== null;
  return closed || reads.refused ? { answer: refusal("invite_invalid") } : { invite };
}

/** What a redemption answers (rule 188): the invite's id and kind, its inviter, and when it was used. */
function redeemed(invite: HeldInvite, used: number): Answer {
  return ok({ id: encodeBase64url(invite.id), kind: invite.kind, inviter: encodeBase64url(invite.inviter), used });
}

/**
 * Stores what a redemption makes (rule 188, from 1.76), in its transaction, which holds the invite's row and both accounts' rows: the
 * redemption with its join proof and first id; the boxes of any earlier link between the two deleted, both ways; the redeemer's card to the
 * inviter at `rev` 1, under the inviter's own counter (rule 233); and a contact row for each side where it isn't held, `made` at `used`.
 */
async function link(
  client: Queryable,
  invite: HeldInvite,
  redeemer: { readonly id: string; readonly account: Uint8Array },
  sent: RedemptionBody,
  now: number,
): Promise<void> {
  await client.query("UPDATE api.invites SET used_by = $2, used = $3, join_proof = $4, first_id = $5 WHERE id = $1", [
    invite.id,
    redeemer.account,
    now,
    sent.proof,
    sent.first,
  ]);
  await deleteBoxesBetween(client, redeemer.id, invite.user_id);
  await client.query(
    "WITH seq AS (UPDATE api.users SET contact_seq = contact_seq + 1 WHERE id = $2 RETURNING contact_seq) " +
      "INSERT INTO api.contact_cards (user_id, reader, rev, card, stored, seq) SELECT $1::text, $2::text, 1, $3::bytea, $4::bigint, contact_seq FROM seq",
    [redeemer.id, invite.user_id, sent.card, now],
  );
  await client.query("INSERT INTO api.contacts (user_id, contact, made) VALUES ($1, $2, $5), ($3, $4, $5) ON CONFLICT (user_id, contact) DO NOTHING", [
    redeemer.id,
    invite.inviter,
    invite.user_id,
    redeemer.account,
    now,
  ]);
}

/**
 * `post_redemption` (rule 188): after rule 10, holding the invite's row and then both accounts' rows (rule 234): a restricted user, then terms
 * below the multiplayer version, then from 1.76 no line (`line_required`), before anything of the invite counts; then no kept invite with the
 * id or a lookup key whose hash isn't its lookup (`invite_invalid`); the user's own invite (`own_account`); one this user redeemed, not undone,
 * within 30 days of `used`, answered again as it was; 5000 rows of the user's (`too_many_contacts`); then step 7 (`invite_invalid`). Steps 6
 * and 7's reads run whichever of these holds, against no account when no invite matched, so every `invite_invalid` costs the same reads. It
 * records the redemption, links the two (`link`), sends the inviter nothing, and keeps no lookup key.
 */
export function postRedemption(deps: InviteDeps): RouteHandler {
  return ({ user, params, body, now }) =>
    inLockOrder(deps.pool, async (client, locks) => {
      const account = accountOf(user.account);
      const sent = body as RedemptionBody;
      const id = idOf(params.invite);
      await locks.invites([id]);
      // Steps 1 to 2a, the user's own state, before the invite is read: so they say nothing of it, and every later refusal makes them too.
      const own = await ownRefusal(client, user.id, deps, now, true);
      if (own !== undefined) {
        return own;
      }
      const matched = await matchedInvite(client, id, deps.core.inviteLookup(sent.lookup_key), now);
      if (!(await locks.users([user.id, matched?.user_id])).has(user.id)) {
        return refusal("unauthenticated");
      }
      const me = { id: user.id, account };
      const reads = await linkReads(client, deps, me, matched, now);
      const outcome = decide(matched, me, reads, now, (invite) => redeemed(invite, invite.used));
      if (outcome.answer !== undefined) {
        return outcome.answer;
      }
      await link(client, outcome.invite, me, sent, now);
      return redeemed(outcome.invite, now);
    });
}

/**
 * `post_invite_peek` (rule 229): a look before joining, which changes nothing, holds no row and takes no proof. After rule 10: the user's 60
 * looks of the hour (`rate_limited`, every look counted, a refused one too, in this process's memory); then rule 188's steps 1 to 7 but 2a,
 * with the same reads, as of one moment. It answers the invite, its card's box, `used` when this user used it, and the inviter's person record
 * as `get_person` would with `n`. An invite made before 1.76 holds no card, and opens for no look: `invite_invalid`, as any other.
 */
export function postInvitePeek(deps: InviteDeps): RouteHandler {
  const looks = new HourCounts();
  const limit = deps.looksPerHour ?? CONTACT_LIMITS.looksPerHour;
  return ({ user, params, body, now }) => {
    const account = accountOf(user.account);
    if (looks.add(user.id, now) > limit) {
      return Promise.resolve(limited(looks.retryAfter(user.id, now, limit)));
    }
    const sent = body as PeekBody;
    const from = sent.n ?? 1;
    return inSnapshot(deps.pool, async (client) => {
      const own = await ownRefusal(client, user.id, deps, now, false);
      if (own !== undefined) {
        return own;
      }
      const matched = await matchedInvite(client, idOf(params.invite), deps.core.inviteLookup(sent.lookup_key), now);
      const me = { id: user.id, account };
      const reads = await linkReads(client, deps, me, matched, now);
      let used: number | undefined;
      const outcome = decide(matched, me, reads, now, (invite) => {
        used = invite.used;
        return ok({});
      });
      if (outcome.answer !== undefined && outcome.answer.status !== 200) {
        return outcome.answer;
      }
      const shown = outcome.invite ?? matched;
      if (shown === undefined || shown.card === null) {
        return refusal("invite_invalid");
      }
      return ok({
        id: encodeBase64url(shown.id),
        kind: shown.kind,
        inviter: encodeBase64url(shown.inviter),
        expires: shown.expires,
        card: encodeBase64url(shown.card),
        ...(used === undefined ? {} : { used }),
        person: await personRecordOf(client, shown.user_id, from),
      });
    });
  };
}

/**
 * `post_invite_undo` (rule 230), "Not them": holding the invite's row and both accounts' rows (rule 234). A kept invite of the user's that is
 * undone already is answered as it was, however late; one that isn't the user's or isn't used, or is past `used` plus 30 days, is
 * `invite_invalid`. Otherwise it records `undone` and deletes the rows (user, redeemer) and (redeemer, user), whichever invite made them, and
 * the boxes between the two both ways: the one route by which one account deletes a row another owns. Never refused for standing or terms.
 */
export function postInviteUndo(pool: pg.Pool): RouteHandler {
  return ({ user, params, now }) =>
    inLockOrder(pool, async (client, locks) => {
      const account = accountOf(user.account);
      const id = idOf(params.invite);
      await locks.invites([id]);
      const { rows } = await client.query(`SELECT ${COLUMNS} FROM api.invites WHERE id = $1 AND made > $2 AND user_id = $3`, [id, keptAt(now), user.id]);
      const mine = rows.length === 0 ? undefined : inviteRow.parse(rows[0]);
      const redeemerId = mine === undefined || mine.used_by === null ? undefined : await userIdOf(client, mine.used_by);
      if (!(await locks.users([user.id, redeemerId])).has(user.id)) {
        return refusal("unauthenticated");
      }
      const decided = undoOf(mine, now);
      if (decided.answer !== undefined) {
        return decided.answer;
      }
      await client.query("UPDATE api.invites SET undone = $2 WHERE id = $1", [decided.invite.id, now]);
      await unlinkBoth(client, { id: user.id, account }, { id: redeemerId, account: decided.redeemer });
      return ok({ id: encodeBase64url(decided.invite.id), undone: now });
    });
}

/**
 * Rule 230's checks of the user's kept invite with the id, or none: one undone already is answered as it was, however late; none, one not
 * used, or one past `used` plus 30 days is `invite_invalid`; otherwise the undo goes on with the invite and its redeemer.
 */
function undoOf(
  mine: InviteRow | undefined,
  now: number,
): { readonly answer: Answer; readonly invite?: undefined } | { readonly answer?: undefined; readonly invite: InviteRow; readonly redeemer: Uint8Array } {
  if (mine !== undefined && mine.undone !== null) {
    return { answer: ok({ id: encodeBase64url(mine.id), undone: mine.undone }) };
  }
  const used = mine?.used ?? null;
  if (mine === undefined || used === null || mine.used_by === null || now > used + CONTACT_LIMITS.undoMs) {
    return { answer: refusal("invite_invalid") };
  }
  return { invite: mine, redeemer: mine.used_by };
}

/** "Not them" (rule 230): the rows (inviter, redeemer) and (redeemer, inviter), whichever invite made them, and the boxes between the two. */
async function unlinkBoth(
  client: Queryable,
  inviter: { readonly id: string; readonly account: Uint8Array },
  redeemer: { readonly id: string | undefined; readonly account: Uint8Array },
): Promise<void> {
  await client.query("DELETE FROM api.contacts WHERE (user_id = $1 AND contact = $2) OR (user_id = $3 AND contact = $4)", [
    inviter.id,
    redeemer.account,
    redeemer.id ?? null,
    inviter.account,
  ]);
  if (redeemer.id !== undefined) {
    await deleteBoxesBetween(client, inviter.id, redeemer.id);
  }
}

const redemptionRow = z.strictObject({ id: z.instanceof(Uint8Array), inviter: z.instanceof(Uint8Array), used: z.int(), undone: z.int().nullable() });

/**
 * `list_redemptions` (rule 231): the kept invites the user used, newest first by `used` and then by id, at most `limit` after the invite `after`,
 * and `next` while more follow; each its id, inviter, `used` and, once undone, `undone`, and nothing else of the invite. An `after` that isn't
 * one of these starts nowhere.
 */
export function listRedemptions(pool: pg.Pool): RouteHandler {
  return async ({ user, params, now }) => {
    const account = accountOf(user.account);
    const limit = typeof params.limit === "number" ? params.limit : 100;
    const after = params.after === undefined ? null : idOf(params.after);
    const { rows } = await pool.query(
      "SELECT i.id, u.account AS inviter, i.used, i.undone FROM api.invites i JOIN api.users u ON u.id = i.user_id " +
        "WHERE i.used_by = $1 AND i.made > $2 AND ($3::bytea IS NULL OR (i.used, i.id) < " +
        "(SELECT a.used, a.id FROM api.invites a WHERE a.id = $3 AND a.used_by = $1 AND a.made > $2)) ORDER BY i.used DESC, i.id DESC LIMIT $4",
      [account, keptAt(now), after, limit + 1],
    );
    const redemptions = rows.slice(0, limit).map((raw: unknown) => {
      const row = redemptionRow.parse(raw);
      return {
        id: encodeBase64url(row.id),
        inviter: encodeBase64url(row.inviter),
        used: row.used,
        ...(row.undone === null ? {} : { undone: row.undone }),
      };
    });
    const last = redemptions.at(-1);
    return ok(rows.length > limit && last !== undefined ? { redemptions, next: last.id } : { redemptions });
  };
}

/**
 * The user's kept invites a rotation ends (rule 198, from change `lockout-ends-invites`): neither used nor cancelled, whatever their
 * `expires`, so a clock that differs at the 7-day edge leaves none behind. By id.
 */
async function unusedInviteIds(db: Queryable, userId: string, now: number): Promise<Uint8Array[]> {
  const { rows } = await db.query("SELECT id FROM api.invites WHERE user_id = $1 AND used IS NULL AND cancelled IS NULL AND made > $2 ORDER BY id", [
    userId,
    keptAt(now),
  ]);
  return rows.map((row: { id: Uint8Array }) => new Uint8Array(row.id));
}

const hexOf = (id: Uint8Array): string => Buffer.from(id).toString("hex");

/**
 * From change `lockout-ends-invites` (rule 198): the rows of the user's unused invites (`unusedInviteIds`), held before the user's row in rule
 * 234's order, by a head that carries `!rotate`, which may end them. Answers the ids it holds. Read before they are held, so an invite stored
 * after the read and before the user's row is held is not among them: `unusedInvitesHeld` tells, once the user's row is held and no other
 * can be stored.
 */
export async function holdUnusedInvites(client: pg.PoolClient, userId: string, now: number): Promise<ReadonlySet<string>> {
  const ids = await unusedInviteIds(client, userId, now);
  await new Locks(client).invites(ids);
  return new Set(ids.map(hexOf));
}

/**
 * Whether every unused invite of the user is one `holdUnusedInvites` holds, read once the user's row is held: `post_invite` stores one only
 * while it holds that row, so none can be added after. When one isn't held, it can't be taken now out of rule 234's order: the head's
 * transaction starts again, and holds it with the rest before the user's row.
 */
export async function unusedInvitesHeld(db: Queryable, userId: string, now: number, held: ReadonlySet<string>): Promise<boolean> {
  return (await unusedInviteIds(db, userId, now)).every((id) => held.has(hexOf(id)));
}

/**
 * From change `lockout-ends-invites` (rule 198): a rotation head ends every kept invite of its account that is neither used nor cancelled,
 * one past `expires` too, in the transaction that stores it, as `delete_invite` cancels one (rule 187), so a look and a redemption refuse
 * each as any cancelled invite, with the same reads. The transaction holds each of their rows already (`holdUnusedInvites`), so this waits on
 * none. `cancelled` is no earlier than `made`: an invite stored by a request that began after this one holds a later `made`. A used invite
 * is left as it is, and nothing undoes a cancel.
 */
export async function endUnusedInvites(db: Queryable, userId: string, now: number): Promise<number> {
  const ended = await db.query(
    "UPDATE api.invites SET cancelled = GREATEST($2::bigint, made) WHERE user_id = $1 AND used IS NULL AND cancelled IS NULL AND made > $3",
    [userId, now, keptAt(now)],
  );
  return ended.rowCount ?? 0;
}

/** Deletes the invites kept 90 days from when they were made (the people spec, rule 16), and answers how many went. */
export function sweepInvites(db: Queryable, now: number): Promise<number> {
  return deleteInBatches(db, "DELETE FROM api.invites WHERE ctid IN (SELECT ctid FROM api.invites WHERE made <= $1 LIMIT $2)", keptAt(now));
}
