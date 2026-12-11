// Invites at the backend (docs/specs/backend-api/v1.md, rules 186 to 188; docs/specs/people/v1.md, rules 16 to 20): the record of an invite a
// person's device made, its limits, its cancellation and its one redemption. The backend keeps an invite's id, inviter, kind and lookup, the hash
// of its lookup key, and never its secret, its lookup key or its MAC key, so it can neither open the link nor make the join proof a redeemer
// gives the inviter. A redemption sends the lookup key, which the backend hashes and compares and then keeps nowhere. Every reason an invite
// doesn't open for a redeemer (no such invite, a wrong lookup key, its time, a cancel, another's use, its inviter's standing or deletion, a
// block either way) is one refusal, `invite_invalid`, reached after every one of those checks ran, so its answer says nothing of which. The same
// in lab and in the default mode, the limits included (the people spec, rule 20): an invite reaches another person.
import { timingSafeEqual } from "node:crypto";
import { INVITE_LIMITS, type postInviteBodySchema, type postRedemptionBodySchema } from "@sylo/protocol/api/routes";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type pg from "pg";
import * as z from "zod";
import type { Core } from "../core.ts";
import { deleteInBatches } from "../db/sweep.ts";
import { type Answer, ok, refusal } from "./answers.ts";
import { blockedEitherWay } from "./blocks.ts";
import { wasDeleted } from "./deletion.ts";
import type { RouteHandler } from "./pipeline.ts";
import { standingOf, standingRefusal } from "./standing.ts";
import { asUser } from "./transaction.ts";

type Queryable = Pick<pg.Pool, "query">;
type InviteBody = z.output<typeof postInviteBodySchema>;
type RedemptionBody = z.output<typeof postRedemptionBodySchema>;

const DAY_MS = 86_400_000;
/** No account: what the checks of a redemption whose invite isn't found run against, so they run all the same (rule 188). */
const NO_ACCOUNT = new Uint8Array(32);

const inviteRow = z.strictObject({
  id: z.instanceof(Uint8Array),
  user_id: z.string(),
  kind: z.string(),
  lookup: z.instanceof(Uint8Array),
  made: z.int(),
  expires: z.int(),
  used_by: z.instanceof(Uint8Array).nullable(),
  used: z.int().nullable(),
  cancelled: z.int().nullable(),
});
type InviteRow = z.infer<typeof inviteRow>;

const COLUMNS = "id, user_id, kind, lookup, made, expires, used_by, used, cancelled";
const HELD_COLUMNS = "i.id, i.user_id, i.kind, i.lookup, i.made, i.expires, i.used_by, i.used, i.cancelled";
/** An invite held for its redemption, with its inviter's account id, which every inviter has (an invite needs it, rule 186). */
const heldRow = inviteRow.extend({ inviter: z.instanceof(Uint8Array) });

/** What the invite routes need beyond the pool: the core, which hashes a lookup key, and the multiplayer terms version the deployment names. */
export interface InviteDeps {
  readonly pool: pg.Pool;
  readonly core: Pick<Core, "inviteLookup">;
  readonly required: string | undefined;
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
function made(row: InviteRow) {
  return { id: encodeBase64url(row.id), kind: row.kind, made: row.made, expires: row.expires };
}

/** The UTC day `now` falls in, from its first millisecond. */
function dayStart(now: number): number {
  return now - (now % DAY_MS);
}

/**
 * Rule 186's limits, past its steps 1 to 3: 20 open invites (`too_many_invites`), then 5 made since the account began while it is less than a day
 * old, or 30 made this UTC day after (`rate_limited`). Counted in the transaction holding the user's row, so invites made at once can't both pass.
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
  return Number(today.rows[0]?.n ?? 0) >= (firstDay ? INVITE_LIMITS.firstDay : INVITE_LIMITS.perDay) ? refusal("rate_limited") : undefined;
}

/**
 * Rule 186's step 3: an invite with the id is kept. This user's same invite (its kind and lookup) is answered as stored, so a retry is safe; any
 * other is `invite_taken`. One past its 90 days is kept no more, so its id is free, whether or not the sweep reached it.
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
 * `post_invite` (rule 186): after rule 10, a restricted user, then terms below the multiplayer version (or none, or a deployment naming none),
 * then an id already kept (answered as stored when it is this user's same invite, else `invite_taken`), then the limits. It stores the invite,
 * which runs out 7 days after it was made.
 */
export function postInvite(deps: InviteDeps): RouteHandler {
  return ({ user, body, now }) =>
    asUser(deps.pool, user.id, async (client) => {
      const refused = standingRefusal(await standingOf(client, user.id, now), deps.required);
      if (refused !== undefined) {
        return refusal(refused);
      }
      const invite = body as InviteBody;
      const kept = await keptAnswer(client, invite, user.id, now);
      if (kept !== undefined) {
        return kept;
      }
      const limited = await limitRefusal(client, user.id, now);
      if (limited !== undefined) {
        return limited;
      }
      // Another user's invite of the same id, stored meanwhile, takes it: their transaction holds their row, not this one's.
      const stored = await client.query(
        `INSERT INTO api.invites (id, user_id, kind, lookup, made, expires) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (id) DO NOTHING RETURNING ${COLUMNS}`,
        [invite.id, user.id, invite.kind, invite.lookup, now, now + INVITE_LIMITS.lifeMs],
      );
      return stored.rows.length === 0 ? refusal("invite_taken") : ok(made(inviteRow.parse(stored.rows[0])));
    });
}

/**
 * `delete_invite` (rule 187): cancels the user's own kept invite that is neither used nor cancelled, and answers `{}` whatever the id, another
 * user's included, so it says nothing of an id that isn't theirs. Never refused for standing or terms: it only takes something back.
 */
export function deleteInvite(pool: pg.Pool): RouteHandler {
  return ({ user, params, now }) =>
    asUser(pool, user.id, async (client) => {
      await client.query("UPDATE api.invites SET cancelled = $3 WHERE id = $1 AND user_id = $2 AND used IS NULL AND cancelled IS NULL AND made > $4", [
        idOf(params.invite),
        user.id,
        now,
        keptAt(now),
      ]);
      return ok({});
    });
}

/**
 * `list_invites` (rule 187): the user's own kept invites, newest first by `made` and then by id, at most `limit` after the invite `after`, and
 * `next` while more follow. An `after` that isn't one of the user's kept invites starts nowhere: the answer holds none.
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
      };
    });
    const last = invites.at(-1);
    return ok(rows.length > limit && last !== undefined ? { invites, next: last.id } : { invites });
  };
}

/** What rule 188's step 6 asks of an invite's inviter: whether it is restricted or below the terms, or was deleted. */
async function inviterRefused(client: Queryable, inviter: { readonly id: string; readonly account: Uint8Array }, deps: InviteDeps, now: number) {
  // One after another: the queries share one client in one transaction.
  const standing = await standingOf(client, inviter.id, now);
  const deleted = await wasDeleted(client, inviter.account);
  return standingRefusal(standing, deps.required) !== undefined || deleted;
}

type HeldInvite = z.infer<typeof heldRow>;

/**
 * The kept invite with the id whose lookup is the one sent, held for the redemption (rule 188, step 3), or undefined: no invite, or a lookup key
 * that isn't its, which are one and the same to the redeemer.
 */
async function heldInvite(client: Queryable, id: Uint8Array, lookup: Uint8Array, now: number): Promise<HeldInvite | undefined> {
  const { rows } = await client.query(
    `SELECT ${HELD_COLUMNS}, u.account AS inviter FROM api.invites i JOIN api.users u ON u.id = i.user_id WHERE i.id = $1 AND i.made > $2 FOR UPDATE OF i`,
    [id, keptAt(now)],
  );
  const held = rows.length === 0 ? undefined : heldRow.parse(rows[0]);
  return held !== undefined && sameBytes(held.lookup, lookup) ? held : undefined;
}

/** What a redemption answers (rule 188): the invite's id and kind, its inviter, and when it was used. */
function redeemed(invite: HeldInvite, used: number): Answer {
  return ok({ id: encodeBase64url(invite.id), kind: invite.kind, inviter: encodeBase64url(invite.inviter), used });
}

/**
 * Rule 188's steps 3 to 6 once their checks ran: the answer, or the invite to record as used. `refused` is step 6's checks of the inviter and of a
 * block, which ran whatever else holds.
 */
function redemptionOf(
  invite: HeldInvite | undefined,
  user: { readonly id: string; readonly account: Uint8Array },
  now: number,
  refused: boolean,
): { readonly answer: Answer; readonly invite?: undefined } | { readonly answer?: undefined; readonly invite: HeldInvite } {
  if (invite === undefined) {
    return { answer: refusal("invite_invalid") };
  }
  if (invite.user_id === user.id) {
    return { answer: refusal("own_account") };
  }
  if (invite.used !== null && invite.used_by !== null && sameBytes(invite.used_by, user.account)) {
    return { answer: redeemed(invite, invite.used) };
  }
  const closed = now > invite.expires || invite.cancelled !== null || invite.used !== null;
  return closed || refused ? { answer: refusal("invite_invalid") } : { invite };
}

/**
 * `post_redemption` (rule 188): after rule 10, in the transaction holding the user's row and the invite's: a restricted user, then terms below
 * the multiplayer version; then no kept invite with the id or a lookup key whose hash isn't its lookup (`invite_invalid`); the user's own invite
 * (`own_account`); one this user redeemed, answered again as it was; then its time, a cancel, another's use, its inviter's standing or deletion,
 * or a block either way (`invite_invalid`). Step 6's checks run whichever of these holds, against no account when no invite matched, so every
 * `invite_invalid` costs the same reads. It records the redemption, sends the inviter nothing, and keeps no lookup key.
 */
export function postRedemption(deps: InviteDeps): RouteHandler {
  return ({ user, params, body, now }) =>
    asUser(deps.pool, user.id, async (client) => {
      const refused = standingRefusal(await standingOf(client, user.id, now), deps.required);
      if (refused !== undefined) {
        return refusal(refused);
      }
      const account = accountOf(user.account);
      const matched = await heldInvite(client, idOf(params.invite), deps.core.inviteLookup((body as RedemptionBody).lookup_key), now);
      const inviter = { id: matched?.user_id ?? "", account: matched?.inviter ?? NO_ACCOUNT };
      // Step 6's checks, run before any answer of steps 3 to 6 whichever holds, and one after another on the transaction's one client.
      const inviterOut = await inviterRefused(client, inviter, deps, now);
      const blocked = await blockedEitherWay(client, { id: user.id, account }, inviter.account);
      const outcome = redemptionOf(matched, { id: user.id, account }, now, inviterOut || blocked);
      if (outcome.answer !== undefined) {
        return outcome.answer;
      }
      await client.query("UPDATE api.invites SET used_by = $2, used = $3 WHERE id = $1", [outcome.invite.id, account, now]);
      return redeemed(outcome.invite, now);
    });
}

/** Deletes the invites kept 90 days from when they were made (the people spec, rule 16), and answers how many went. */
export function sweepInvites(db: Queryable, now: number): Promise<number> {
  return deleteInBatches(db, "DELETE FROM api.invites WHERE ctid IN (SELECT ctid FROM api.invites WHERE made <= $1 LIMIT $2)", keptAt(now));
}
