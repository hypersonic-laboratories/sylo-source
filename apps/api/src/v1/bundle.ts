// The user's key bundle (docs/specs/backend-api/v1.md, rules 20 to 23): storing each new head once the Rust core has checked that the chain
// with it is one `verify_bundle` accepts, and serving the chain. The stored chain is the backend's own record; it takes no pin from anyone, and
// pins every chain it checks to its own: the user's account once there is one.
import { createHash } from "node:crypto";
import { sameValue } from "@sylo/protocol/api/rules";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type pg from "pg";
import * as z from "zod";
import { capWebSessions } from "../auth/sessions.ts";
import type { ChainTrust, Core, CoreResult, DecodedHead, HeadKind } from "../core.ts";
import { queueNotice } from "../mail/outbox.ts";
import { type Answer, ok, refusal } from "./answers.ts";
import { recoveryContext } from "./ark-wraps.ts";
import { headAt, newestHead } from "./chain.ts";
import type { ChainCache, ChainCounts, StoredChain } from "./chains.ts";
import { wasDeleted } from "./deletion.ts";
import { removeDevices } from "./devices.ts";
import { endUnusedInvites, holdUnusedInvites, unusedInvitesHeld } from "./invites.ts";
import { type CardOutcome, checkHeadLine, markRotated, storeHeadLine, takeCard } from "./person-record.ts";
import type { RouteHandler } from "./pipeline.ts";
import { pruneWraps } from "./scope-wraps.ts";
import { pruneTalkWraps } from "./talk-wraps.ts";

/** A page of heads stops before its heads would pass this many bytes, but holds at least one (rule 23). */
export const BUNDLE_PAGE_BYTES = 4_194_304;
/** The most heads a user's chain holds here: years of device and epoch changes. Past it, `quota_exceeded`. */
export const MAX_HEADS = 1_000;
/** The most bytes a user's stored heads hold together, so opening a chain again reads a bounded amount. Past it, `quota_exceeded`. */
export const MAX_CHAIN_BYTES = 16_777_216;
/**
 * How far past the backend's own clock a posted head's web `until` may lie (rule 22; crypto objects rule 251): 30 days, the longest an entry lasts
 * after its head, and a day for the clock of the full device that signed it. Past it no verifier takes the entry's keys until its clock catches up,
 * which would leave a dormant entry in the chain holding one of the four places.
 */
export const WEB_UNTIL_MAX = 2_592_000_000 + 86_400_000;
const UNIQUE_VIOLATION = "23505";
/** The unique index on users' account ids (0002_identity.sql), which only a second user's genesis of one account can break. */
const ACCOUNT_INDEX = "users_account_key";

const sizeRow = z.strictObject({ seq: z.int(), size: z.int() });
const headRow = z.strictObject({ head: z.instanceof(Uint8Array) });

/** `get_bundle` (rule 23): the stored heads from `from` on, in `seq` order, and `next` exactly when a later head exists. */
export function getBundle(pool: pg.Pool): RouteHandler {
  return async ({ user, params }) => {
    const from = typeof params.from === "number" ? params.from : 0;
    const limit = typeof params.limit === "number" ? params.limit : 100;
    // Sizes first, so a page of 2 MiB heads is chosen without reading heads it leaves out; stored heads never change.
    const { rows } = await pool.query("SELECT seq, octet_length(head) AS size FROM api.bundle_heads WHERE user_id = $1 AND seq >= $2 ORDER BY seq LIMIT $3", [
      user.id,
      from,
      limit + 1,
    ]);
    const candidates = rows.map((row: unknown) => sizeRow.parse(row));
    let total = 0;
    const page: number[] = [];
    for (const { seq, size } of candidates.slice(0, limit)) {
      if (page.length > 0 && total + size > BUNDLE_PAGE_BYTES) {
        break;
      }
      total += size;
      page.push(seq);
    }
    const heads =
      page.length === 0
        ? []
        : (
            await pool.query("SELECT head FROM api.bundle_heads WHERE user_id = $1 AND seq >= $2 AND seq <= $3 ORDER BY seq", [user.id, page[0], page.at(-1)])
          ).rows.map((row: unknown) => encodeBase64url(headRow.parse(row).head));
    const last = page.at(-1);
    return ok(last !== undefined && candidates.length > page.length ? { heads, next: last + 1 } : { heads });
  };
}

/** How long the chain is held for heads that carry an authority, and how lately the plain heads that beat one were stored (rule 199). */
export const HOLD_MS = 300_000;
/** What the reserved space leaves a plain head (rule 200): the last 40 heads, MiB, 16 known keys and 16 scopes, and the 16th device, are kept. */
export const PLAIN_MAX_HEADS = 960;
export const PLAIN_MAX_CHAIN_BYTES = 15_728_640;
export const PLAIN_MAX_KEYS = 240;
export const PLAIN_MAX_SCOPES = 240;
export const DEVICE_PLACES = 16;

/** What `storeHead` answers when its transaction must start again: an unused invite it must end isn't held in rule 234's order. */
const AGAIN = "again";
/** How many times a head's transaction starts again for an invite stored meanwhile before the request fails, and the device posts it again. */
const MOST_TRIES = 8;

/**
 * `post_bundle_head` (rule 22). The user's row is locked for the whole check, so two devices posting at once are taken one after the other: the
 * second finds the first's head and gets `head_conflict`, or its own head again if it sent the same one. A refusal changes nothing but the
 * hold it may start (rule 199), which is kept with the chain.
 */
export function postBundleHead(pool: pg.Pool, core: Core, chains: ChainCache): RouteHandler {
  const holds = new HoldChecks();
  return async ({ user, identity, body, now, session }) => {
    const sent = sentWith(body);
    const decoded = core.decodeBundleHead(sent.head);
    if (!decoded.ok) {
      return refusal("bundle_refused", decoded.code);
    }
    const posted: Posted = { userId: user.id, decoded, ...sent, signedIn: identity, now, session: session?.id ?? null, registered: registrationOf(session) };
    for (let tries = 1; ; tries += 1) {
      const answer = await storeOnce(pool, { core, chains, holds }, posted);
      if (answer !== AGAIN) {
        return answer;
      }
      // An invite was stored between the hold of the unused invites and the user's row (`holdUnusedInvites`): nothing was done, so the
      // transaction starts again and holds it with the rest. Each time costs an invite of the user's, of which a UTC day makes 30.
      if (tries >= MOST_TRIES) {
        throw new Error("a head with !rotate found an unused invite it didn't hold, try after try");
      }
    }
  };
}

/** One transaction of `post_bundle_head`: the answer, or `AGAIN` when it rolled back to start again. */
async function storeOnce(pool: pg.Pool, checkers: Checkers, posted: Posted): Promise<Answer | typeof AGAIN> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const stored = await storeHead(client, checkers, posted);
    if (stored === AGAIN) {
      await client.query("ROLLBACK");
      return AGAIN;
    }
    await client.query(stored.answer.status === 200 || stored.keep ? "COMMIT" : "ROLLBACK");
    return stored.answer;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    // Rule 22's last step: the account id is another user's. The unique index decides it, so two users posting one genesis at once can't both win.
    if (error instanceof Error && Reflect.get(error, "code") === UNIQUE_VIOLATION && Reflect.get(error, "constraint") === ACCOUNT_INDEX) {
      return refusal("account_taken");
    }
    throw error;
  } finally {
    client.release();
  }
}

// What a request's body carries (rule 22), as the route's schema decoded it: the head, and null for each optional member it left out.
function sentWith(body: unknown): Pick<Posted, "head" | "wrap" | "line" | "card"> {
  const { head, wrap, line, card } = body as {
    readonly head: Uint8Array;
    readonly wrap?: Uint8Array;
    readonly line?: Uint8Array;
    readonly card?: Uint8Array;
  };
  return { head, wrap: wrap ?? null, line: line ?? null, card: card ?? null };
}

// The device a session's registration is of (rule 24). A companion session or a web device's comes with none a rotation could keep (rule 197).
function registrationOf(
  session: { readonly device: Uint8Array | null; readonly grant: Uint8Array | null; readonly web: boolean } | undefined,
): Uint8Array | null {
  return session === undefined || session.grant !== null || session.web ? null : session.device;
}

/** A head as it was posted: whose, its bytes and what the core decoded of it, the wrap sent with it, and the session that posted it. */
interface Posted {
  readonly userId: string;
  readonly head: Uint8Array;
  readonly decoded: DecodedHead;
  /** The `wrap` the request carries (rule 196), or null. */
  readonly wrap: Uint8Array | null;
  /** The `line` the request carries (rules 22 and 209): the line statement that states the head, or null. */
  readonly line: Uint8Array | null;
  /** The `card` the request carries (rule 22): a peer card to store after the head, or null. */
  readonly card: Uint8Array | null;
  /** The identity the posting session signed in with, which a genesis must name. */
  readonly signedIn: Uint8Array | null;
  readonly now: number;
  /** The posting session's id, or null for a request that came with none. */
  readonly session: Uint8Array | null;
  /** The device the posting session's registration is of (rule 24), or null when it came with none. */
  readonly registered: Uint8Array | null;
}

/** A refusal that still commits what it wrote: the hold a `head_conflict` started (rule 199). */
interface Kept {
  readonly answer: Answer;
  readonly keep: boolean;
}

function sameBytes(a: Uint8Array | null, b: Uint8Array | null): boolean {
  return a !== null && b !== null && Buffer.from(a).equals(b);
}

interface Checkers {
  readonly core: Core;
  readonly chains: ChainCache;
  readonly holds: HoldChecks;
}

/** How long a session whose losing head didn't verify waits before another of its heads is verified for the hold (rule 199). */
export const HOLD_RECHECK_MS = 30_000;
/** How many users' and sessions' last checks are remembered; the oldest go first. */
const HOLD_CHECKS_KEPT = 10_000;

/**
 * What bounds the cost of rule 199's check, which verifies a whole chain for one refused head: the last losing head of each user that
 * verified, which starts the hold again with no second check, and when each session last sent one that didn't, which waits before its
 * next is checked. By session, never by user: whoever holds the old root key has a session of the account too, and must not be able to
 * use up the person's checks. In this process's memory alone; a restart or another replica only checks once more.
 */
class HoldChecks {
  readonly #verified = new Map<string, string>();
  readonly #failed = new Map<string, number>();

  /** Whether `head` is the user's last losing head that verified with an authority. */
  verified(userId: string, head: Uint8Array): boolean {
    return this.#verified.get(userId) === digestOf(head);
  }

  /** Whether the session may have a head verified now: not within the wait of its last one that failed. */
  mayCheck(session: string, now: number): boolean {
    const failed = this.#failed.get(session);
    return failed === undefined || now - failed >= HOLD_RECHECK_MS || now < failed;
  }

  passed(userId: string, head: Uint8Array): void {
    keep(this.#verified, userId, digestOf(head));
  }

  failed(session: string, now: number): void {
    keep(this.#failed, session, now);
  }
}

function keep<T>(kept: Map<string, T>, key: string, value: T): void {
  kept.delete(key);
  kept.set(key, value);
  for (const oldest of kept.keys()) {
    if (kept.size <= HOLD_CHECKS_KEPT) {
      break;
    }
    kept.delete(oldest);
  }
}

// A head's bytes as a key for this process's own memory: a plain SHA-256, no part of the protocol.
function digestOf(head: Uint8Array): string {
  return createHash("sha256").update(head).digest("base64url");
}

const userRow = z.strictObject({ account: z.instanceof(Uint8Array).nullable(), chain_held: z.int().nullable() });
const oldestRow = z.strictObject({ oldest: z.int().nullable() });
const wrapIdRow = z.strictObject({ id: z.instanceof(Uint8Array) });

async function storeHead(client: pg.PoolClient, checkers: Checkers, posted: Posted): Promise<Kept | typeof AGAIN> {
  const { userId, head, decoded, now } = posted;
  const { seq } = decoded;
  // From change `lockout-ends-invites` (rule 198): a rotation head ends the account's unused invites, so a head that carries `!rotate` holds
  // their rows first, in rule 234's order (invite rows, then the user's), and never waits on an invite row while it holds the user's.
  const invites = decoded.rotation ? await holdUnusedInvites(client, userId, now) : undefined;
  const locked = await client.query("SELECT account, chain_held FROM api.users WHERE id = $1 FOR UPDATE", [userId]);
  if (invites !== undefined && !(await unusedInvitesHeld(client, userId, now, invites))) {
    return AGAIN;
  }
  const { account, chain_held: heldUntil } = userRow.parse(locked.rows[0]);
  const stored = await headAt(client, userId, seq);
  if (stored !== undefined && Buffer.from(stored.head).equals(head)) {
    // Step 2: the head is held, and nothing of it changes. Its statement was stored with it, or it needed none, so a `line` sent again is
    // not read. A `card` is checked as `put_card` checks it, which changes nothing for a card already held, so the answer still carries it.
    const carded = posted.card === null ? {} : await cardWith(client, checkers, posted);
    return { answer: ok({ seq, id: encodeBase64url(stored.id), ...carded }), keep: false };
  }
  const newest = await newestHead(client, userId);
  if (newest !== undefined && seq <= newest.seq) {
    return { answer: refusal("head_conflict"), keep: await startHold(client, checkers, posted) };
  }
  if (seq !== (newest === undefined ? 0 : newest.seq + 1)) {
    return { answer: refusal("bundle_refused", "chain_broken"), keep: false };
  }
  // Rule 22's step 5, first: a web entry that no verifier would take yet. The chain is left as it was.
  if (decoded.web.some((entry) => entry.until > now + WEB_UNTIL_MAX)) {
    return { answer: refusal("bundle_refused", "wrong_until"), keep: false };
  }
  const answer = await (seq === 0 ? storeGenesis(client, checkers, posted, account) : storeNext(client, checkers, posted, heldUntil));
  return { answer, keep: false };
}

/** What the answer says of a card that came with a head (rule 22): `stored`, or the code that refused it. The head is never refused for it. */
function cardAnswer(outcome: CardOutcome): { readonly card: string } {
  if (outcome.ok) {
    return { card: "stored" };
  }
  return { card: outcome.code === "rate_limited" ? outcome.code : outcome.detail };
}

// A head's `card`, checked against the chain as stored, as `put_card` checks it (rule 203), for a head that was held already.
async function cardWith(client: pg.PoolClient, checkers: Checkers, posted: Posted): Promise<{ readonly card: string }> {
  const { userId, card, now } = posted;
  if (card === null) {
    throw new Error("a head's card checked where none came");
  }
  return checkers.chains.with(client, userId, async (held) => {
    if (held === undefined) {
      throw new Error("a user with a stored head has no chain");
    }
    // A stored chain this verifier refuses takes no card, and the head held is still answered: the card's code is the chain's.
    return held.ok ? cardAnswer(await takeCard(client, held.chain, checkers.core, { userId, bytes: card, now })) : { card: held.code };
  });
}

/**
 * Rule 199: whether this head, just refused `head_conflict`, lost only to plain heads stored in the last 5 minutes, and carries an authority
 * that verifies on the stored chain up to its `prev`. If so the chain is held for 5 minutes from now. The cheap checks come first, so a
 * replayed or forged head costs no chain: only a head that names the head just before the plain ones is verified.
 */
async function startHold(client: pg.PoolClient, checkers: Checkers, posted: Posted): Promise<boolean> {
  const { userId, decoded, now } = posted;
  // A head with no statement carries no authority: nothing is read for it.
  if (decoded.prev === null || decoded.seq < 1 || !decoded.signers) {
    return false;
  }
  const before = await headAt(client, userId, decoded.seq - 1);
  if (before === undefined || !sameBytes(before.id, decoded.prev)) {
    return false;
  }
  const after = await client.query("SELECT min(stored) AS oldest FROM api.bundle_heads WHERE user_id = $1 AND seq >= $2", [userId, decoded.seq]);
  const { oldest } = oldestRow.parse(after.rows[0]);
  if (oldest === null || oldest < now - HOLD_MS) {
    return false;
  }
  const trust = await checkers.chains.with(client, userId, async (held) => (held?.ok === true ? held.chain.trust() : undefined));
  if (trust === undefined || !trust.trusted || !trust.kinds.slice(decoded.seq).every((kind) => kind === "plain")) {
    return false;
  }
  // The costly part, bounded (`HoldChecks`): the same head again starts the hold again unchecked, and a session whose last head failed waits.
  const { holds } = checkers;
  const session = posted.session === null ? `user:${userId}` : encodeBase64url(posted.session);
  if (!holds.verified(userId, posted.head)) {
    if (!holds.mayCheck(session, now)) {
      return false;
    }
    if (!(await carriesAuthority(client, checkers.core, posted))) {
      holds.failed(session, now);
      return false;
    }
    holds.passed(userId, posted.head);
  }
  await client.query("UPDATE api.users SET chain_held = $2 WHERE id = $1", [userId, now + HOLD_MS]);
  return true;
}

// Rule 199's second and third conditions: the stored chain up to the head's `prev`, followed by the head, verifies, and the head is one
// that carries an authority. The chain is opened apart from the one the cache holds, and dropped.
async function carriesAuthority(client: pg.PoolClient, core: Core, posted: Posted): Promise<boolean> {
  const { rows } = await client.query("SELECT head FROM api.bundle_heads WHERE user_id = $1 AND seq < $2 ORDER BY seq", [posted.userId, posted.decoded.seq]);
  const prefix = rows.map((row: unknown) => new Uint8Array(headRow.parse(row).head));
  const opened = await core.openChain(prefix, null);
  if (!opened.ok) {
    return false;
  }
  try {
    return opened.chain.extend(posted.head).ok && opened.chain.trust().kinds.at(-1) !== "plain";
  } finally {
    opened.chain.drop();
  }
}

/** What rule 196 reads of the chain a head is posted onto: the wrap the newest stored head names, and whether a recovery key is committed. */
interface WrapState {
  readonly account: Uint8Array;
  /** The `wrap` of the newest stored head; null where it names none, and for a genesis, which has no head before it. */
  readonly before: Uint8Array | null;
  readonly committed: boolean;
}

function namesAnother(decoded: DecodedHead, before: Uint8Array | null): boolean {
  return decoded.wrap === null ? before !== null : !sameBytes(decoded.wrap, before);
}

/**
 * Rule 196's checks, in its order: the wrap a request carries, to store with the head, or null for a request that rightly carries none; or
 * the refusal.
 */
function checkWrap(core: Core, posted: Posted, state: WrapState): { readonly wrap: TakenWrap | null } | Answer {
  const { decoded, wrap } = posted;
  const another = namesAnother(decoded, state.before);
  // The strict half binds the first head that carries `recovery` and every head after it.
  const first = decoded.recovery && !state.committed;
  const strict = decoded.recovery || state.committed;
  if (wrap === null) {
    return decoded.wrap !== null && ((strict && another) || first) ? refusal("wrap_mismatch") : { wrap: null };
  }
  if (decoded.wrap === null || !(another || first)) {
    return refusal("wrap_mismatch");
  }
  const taken = readWrap(core, wrap, state.account);
  if ("status" in taken) {
    return taken;
  }
  return sameBytes(taken.id, decoded.wrap) ? { wrap: taken } : refusal("wrap_mismatch");
}

/** A wrap a request carried, which passed rule 96's own checks: its bytes and its id. */
interface TakenWrap {
  readonly bytes: Uint8Array;
  readonly id: Uint8Array;
}

// Rule 96's steps 1 to 3 for a wrap sent with a head: an envelope, with this account's recovery context, authenticated.
function readWrap(core: Core, wrap: Uint8Array, account: Uint8Array): TakenWrap | Answer {
  const envelope = core.decodeEnvelope(wrap, wrap.length);
  if (!envelope.ok) {
    return refusal("invalid_envelope", envelope.code);
  }
  if (!sameValue(envelope.header.ctx, recoveryContext(account))) {
    return refusal("wrong_context");
  }
  if (envelope.header.auth !== true) {
    return refusal("not_authenticated");
  }
  if (envelope.id === null) {
    throw new Error("the core decoded a whole envelope without its id");
  }
  return { bytes: wrap, id: envelope.id };
}

/**
 * What a stored head does to the stored wrap (rule 196), in the transaction that stores it and after the head: the wrap sent with it takes
 * the place of the one held; on a chain that commits a recovery key a head that stops naming a wrap deletes it; and a rotation head deletes
 * any wrap it doesn't name, which holds the root key it replaced.
 */
async function settleWrap(
  client: pg.PoolClient,
  posted: Posted,
  taken: TakenWrap | null,
  facts: { readonly strict: boolean; readonly before: Uint8Array | null; readonly rotation: boolean },
): Promise<void> {
  const { userId, decoded, now } = posted;
  if (taken !== null) {
    const before = await client.query("SELECT 1 FROM api.ark_wraps WHERE user_id = $1", [userId]);
    const stored = await client.query(
      "INSERT INTO api.ark_wraps (user_id, wrap, id, at) VALUES ($1, $2, $3, $4) " +
        "ON CONFLICT (user_id) DO UPDATE SET wrap = EXCLUDED.wrap, id = EXCLUDED.id, at = EXCLUDED.at WHERE api.ark_wraps.id <> EXCLUDED.id RETURNING id",
      [userId, taken.bytes, taken.id, now],
    );
    // Rule 212: a wrap in place of another is told by email once the head commits. Not a rotation's, whose wrap holds the new root key and is
    // no sign of new words; not the first, nor the same one again.
    if (!facts.rotation && before.rows.length > 0 && stored.rows.length > 0) {
      await queueNotice(client, userId, { kind: "recovery" }, now);
    }
    return;
  }
  if (facts.strict && decoded.wrap === null && facts.before !== null) {
    await client.query("DELETE FROM api.ark_wraps WHERE user_id = $1", [userId]);
    return;
  }
  if (facts.rotation) {
    const { rows } = await client.query("SELECT id FROM api.ark_wraps WHERE user_id = $1", [userId]);
    const held = rows.length === 0 ? null : wrapIdRow.parse(rows[0]).id;
    if (held !== null && !sameBytes(held, decoded.wrap)) {
      await client.query("DELETE FROM api.ark_wraps WHERE user_id = $1", [userId]);
    }
  }
}

// A genesis for a user with no head. Its account is unset but for a record that lost its heads: then the genesis must be that account's.
async function storeGenesis(client: pg.PoolClient, checkers: Checkers, posted: Posted, account: Uint8Array | null): Promise<Answer> {
  const { userId, head, decoded, now } = posted;
  const verified = await checkers.core.verifyBundle([head], account === null ? null : { account: new Uint8Array(account) });
  if (!verified.ok) {
    return refusal("bundle_refused", verified.code);
  }
  // Rule 22 from 1.54: a genesis changes no trusted set and rotates nothing, and its account has no line, so a `line` with it is refused.
  if (posted.line !== null) {
    return refusal("invalid_request");
  }
  // Rule 196 for a genesis: one that names a wrap names another than the head before, having none, and one that carries `recovery` is the
  // first head that does.
  const wrapped = checkWrap(checkers.core, posted, { account: verified.account, before: null, committed: false });
  if ("status" in wrapped) {
    return wrapped;
  }
  // Sign-in guards the first genesis (rule 22): the device that signed in said which identity it would start the account with, and a
  // session token taken from the person can't start it under any other.
  if (!sameBytes(decoded.identity, posted.signedIn)) {
    return refusal("bundle_refused", "key_mismatch");
  }
  // A purged account never starts again, whoever signs in to post its genesis (rule 123). It has no user, so `account_taken` can't apply too.
  if (await wasDeleted(client, verified.account)) {
    return refusal("account_deleted");
  }
  const set = await client.query("UPDATE api.users SET account = $2 WHERE id = $1 AND account IS NULL", [userId, verified.account]);
  if (set.rowCount !== 1) {
    throw new Error("a user with no head already has an account");
  }
  await client.query("INSERT INTO api.bundle_heads (user_id, seq, id, head, stored) VALUES ($1, 0, $2, $3, $4)", [userId, verified.head, head, now]);
  await settleWrap(client, posted, wrapped.wrap, { strict: decoded.recovery, before: null, rotation: false });
  // Rule 211: the account has started, and the person is welcomed once, when this commits.
  await queueNotice(client, userId, { kind: "welcome" }, now);
  // A card with a genesis is refused as `put_card` refuses it there (rule 203, step 2): the account it starts has no line yet.
  return ok({ seq: 0, id: encodeBase64url(verified.head), ...(posted.card === null ? {} : { card: "no_line" }) });
}

// What a stored head does to the devices (rules 140, 148, 149 and 244), in the transaction that stores it: the wraps of a web entry it drops, its
// talk wraps too, and those of an epoch it drops, go with it; a device it no longer lists is removed; and the sessions of each web entry it lists end with the entry's `until`.
async function settleDevices(
  client: pg.PoolClient,
  userId: string,
  heads: { readonly before: CoreResult<DecodedHead> | undefined; readonly now: DecodedHead; readonly at: number },
): Promise<void> {
  const { before, now: listedNow, at } = heads;
  await pruneWraps(client, userId, listedNow);
  await pruneTalkWraps(client, userId, listedNow);
  if (before?.ok === true) {
    const kept = new Set(listedNow.devices.map((device) => encodeBase64url(device)));
    await removeDevices(
      client,
      userId,
      before.devices.filter((device) => !kept.has(encodeBase64url(device))),
      at,
    );
  }
  await capWebSessions(client, userId, listedNow.web);
}

/**
 * Rule 197, when a rotation head is first stored: the registration the posting session came with moves to the id of the one device the head
 * keeps, with its platform, core version and push token, and the posting session alone moves with it, so the rotating device stays signed
 * in. Every other session bound to that device's earlier id stays on it, and ends when rule 198 removes that id: whoever swapped keys into
 * the person's entry and registered under it is signed out, not carried over. A session with no registration, or one of a device the head
 * before didn't list as a full device, moves nothing.
 */
async function moveRegistration(client: pg.PoolClient, posted: Posted, before: DecodedHead | undefined): Promise<void> {
  const { userId, decoded, registered, session } = posted;
  const [kept] = decoded.devices;
  if (registered === null || session === null || kept === undefined || before === undefined) {
    return;
  }
  const full = before.devices.some((device) => sameBytes(device, registered)) && !before.web.some((entry) => sameBytes(entry.id, registered));
  if (!full) {
    return;
  }
  await client.query("UPDATE api.devices SET device = $3 WHERE user_id = $1 AND device = $2", [userId, registered, kept]);
  await client.query("UPDATE api.sessions SET device = $3 WHERE user_id = $1 AND id = $2 AND device = $4", [userId, session, kept, registered]);
}

// Rule 200's reserved space, for a plain head on a chain whose trusted set is not empty: the last of each cap is kept for a head that carries
// an authority. `before` is how many devices the head before lists.
function pastReserve(counts: ChainCounts, devices: { readonly now: number; readonly before: number }): boolean {
  return (
    counts.heads > PLAIN_MAX_HEADS ||
    counts.bytes > PLAIN_MAX_CHAIN_BYTES ||
    counts.keys > PLAIN_MAX_KEYS ||
    counts.scopes > PLAIN_MAX_SCOPES ||
    (devices.now >= DEVICE_PLACES && devices.before < devices.now)
  );
}

/** What rule 22's later steps read of a head the chain took: what it is, the chain's trust before it, and the head before as decoded. */
interface Taken {
  readonly kind: HeadKind;
  /** The trusted set as the head before leaves it: a plain head changes neither whether it is empty nor whether a key is committed. */
  readonly trust: ChainTrust;
  readonly before: DecodedHead | undefined;
  readonly heldUntil: number | null;
  /** What the chain's caps count with this head (rules 79 and 200). */
  readonly counts: ChainCounts;
}

// Rule 22's steps between the chain's check and the store, in the order version 1.52 gives them: a wrap named without committing
// `recovery` (rule 200), the hold (rule 199), the wrap (rule 196), the caps (rules 79 and 200). The wrap to store, or the refusal.
function checkTaken(core: Core, account: Uint8Array, posted: Posted, taken: Taken): { readonly wrap: TakenWrap | null } | Answer {
  const { decoded, now } = posted;
  const { kind, trust, heldUntil } = taken;
  const wrapBefore = taken.before?.wrap ?? null;
  // Rule 200, which binds the backend as it takes a head: with a trusted signer and no committed key, another `wrap` comes only with `recovery`.
  if (trust.trusted && !trust.committed && !decoded.recovery && namesAnother(decoded, wrapBefore)) {
    return refusal("bundle_refused", "statement_missing");
  }
  if (kind === "plain" && heldUntil !== null && heldUntil > now) {
    return { ...refusal("chain_held"), headers: { "retry-after": String(Math.ceil((heldUntil - now) / 1000)) } };
  }
  const wrapped = checkWrap(core, posted, { account, before: wrapBefore, committed: trust.committed });
  if ("status" in wrapped) {
    return wrapped;
  }
  // Counted from the newest rotation head, so a rotation head, which starts the count, is never past a cap.
  const { counts } = taken;
  const devices = { now: decoded.devices.length, before: taken.before?.devices.length ?? 0 };
  const past = counts.heads > MAX_HEADS || counts.bytes > MAX_CHAIN_BYTES || (kind === "plain" && trust.trusted && pastReserve(counts, devices));
  return kind !== "rotation" && past ? refusal("quota_exceeded") : wrapped;
}

// A head's checks around the chain's own (rule 22 from version 1.52): the wrap to store with it and what it is, or the refusal. A head that
// carries no statement is a plain head if the chain takes it at all, so `checkTaken`'s steps come first for it, on what the caps would
// count: a refusal then leaves the held chain as it was, and costs no second opening of it. Any other head is taken by the chain first,
// since only that shows whether it carries an authority.
function checkNext(
  core: Core,
  chain: StoredChain,
  posted: Posted,
  facts: Pick<Taken, "before" | "heldUntil">,
): { readonly wrap: TakenWrap | null; readonly kind: HeadKind; readonly id: Uint8Array; readonly trust: ChainTrust } | Answer {
  const { head, decoded } = posted;
  const trust = chain.trust();
  if (!decoded.signers) {
    const early = checkTaken(core, chain.account, posted, { ...facts, kind: "plain", trust, counts: chain.countsWith(head) });
    if ("status" in early) {
      return early;
    }
    // Rule 22: a head with no device change either moves no trusted set and rotates nothing, so a `line` with it is refused here, before the
    // chain takes the head, and the held chain stays as the database has it. Whether a device change moves the set only the chain shows
    // (`checkHeadLine`): a head refused there leaves the held chain one ahead, which its next use opens again (the cache's `with`).
    if (posted.line !== null && !decoded.change) {
      return refusal("invalid_request");
    }
  }
  const verified = chain.extend(head);
  if (!verified.ok) {
    return refusal("bundle_refused", verified.code);
  }
  if (verified.seq !== decoded.seq) {
    throw new Error("the core extended a chain to another seq than the head it was given");
  }
  const kind = chain.trust().kinds.at(-1) ?? "plain";
  const checked = checkTaken(core, chain.account, posted, { ...facts, kind, trust, counts: chain.counts() });
  return "status" in checked ? checked : { ...checked, kind, id: verified.head, trust };
}

// The next head, checked alone against the chain the core holds (rule 21 allows it), which reads no stored head it already has, in rule 22's
// order from version 1.52 (`checkNext`). A device the newest head listed and this one doesn't is removed with it (rule 140), and a home head
// deletes the account's deposits with it (rule 163).
async function storeNext(client: pg.PoolClient, checkers: Checkers, posted: Posted, heldUntil: number | null): Promise<Answer> {
  const { userId, head, decoded, now } = posted;
  const { seq } = decoded;
  const newest = await newestHead(client, userId);
  const listedBefore = newest === undefined ? undefined : checkers.core.decodeBundleHead(newest.head);
  const before = listedBefore?.ok === true ? listedBefore : undefined;
  return checkers.chains.with(client, userId, async (held) => {
    if (held === undefined) {
      throw new Error("a user with a newest head has no chain");
    }
    if (!held.ok) {
      return refusal("bundle_refused", held.code);
    }
    const checked = checkNext(checkers.core, held.chain, posted, { before, heldUntil });
    if ("status" in checked) {
      return checked;
    }
    const { kind, trust } = checked;
    const verified = { head: checked.id };
    // Rule 22 from 1.54, after the chain's check and before the store: the head that moves the line comes with its statement, or neither is stored.
    const lined = await checkHeadLine(client, checkers.core, held.chain, { userId, seq, statement: posted.line, now });
    if ("status" in lined) {
      return lined;
    }
    await client.query("INSERT INTO api.bundle_heads (user_id, seq, id, head, stored) VALUES ($1, $2, $3, $4, $5)", [userId, seq, verified.head, head, now]);
    if (lined.taken !== null) {
      await storeHeadLine(client, userId, lined.taken, now);
    }
    const strict = trust.committed || decoded.recovery;
    await settleWrap(client, posted, checked.wrap, { strict, before: before?.wrap ?? null, rotation: kind === "rotation" });
    await settleStored(client, posted, { home: held.chain.home() !== null, rotation: kind === "rotation", before });
    await settleDevices(client, userId, { before: listedBefore, now: decoded, at: now });
    // The card last (rule 22): checked against the chain with this head, after a rotation marked the card before it, and never the head's refusal.
    const carded = posted.card === null ? {} : cardAnswer(await takeCard(client, held.chain, checkers.core, { userId, bytes: posted.card, now }));
    return ok({ seq, id: encodeBase64url(verified.head), ...carded });
  });
}

// What a stored head does beside its devices and its wrap, in the transaction that stores it: a home head takes every deposit with it, and a
// rotation head is timed, keeps the posting session's registration and ends the account's unused invites (rules 163, 197, 198 and 201).
async function settleStored(
  client: pg.PoolClient,
  posted: Posted,
  stored: { readonly home: boolean; readonly rotation: boolean; readonly before: DecodedHead | undefined },
): Promise<void> {
  const { userId, now } = posted;
  // A home's routines are released on its computer, never from a deposit (rule 163).
  if (stored.home) {
    await client.query("DELETE FROM api.deposits WHERE user_id = $1", [userId]);
  }
  if (stored.rotation) {
    // Rule 201 counts its 2 minutes from this store, by the backend's own clock.
    await client.query("UPDATE api.users SET chain_rotated = $2 WHERE id = $1", [userId, now]);
    await moveRegistration(client, posted, stored.before);
    // Rules 206 and 236: from this store on no card of the replaced identity is served, nor its talk card.
    await markRotated(client, userId, now);
    // From change `lockout-ends-invites` (rule 198): every invite neither used nor cancelled ends, since every device of the account could
    // read its secret, the removed ones too. `storeHead` holds their rows already, as only a head that carries `!rotate` can be a rotation head.
    if (!posted.decoded.rotation) {
      throw new Error("a head the chain took as a rotation head carries no !rotate");
    }
    await endUnusedInvites(client, userId, now);
  }
}
