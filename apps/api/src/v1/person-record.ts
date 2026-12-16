// The person record (docs/specs/backend-api/v1.md, rules 203 to 207 and 209; docs/specs/people/v1.md, rules 32 to 38): an account's line and
// its newest peer card, each checked by the crypto core against the stored chain before it is stored, and served, with no bundle head, to an
// account related to it. The backend holds no key: a card and a line statement are public objects, and no contact relies on these checks
// (crypto objects rules 347 and 358). Every key rule here is the same in lab and in the default mode: lab lifts nothing of it. On
// `production`, in this version, an account is related to itself alone.
import { cardReplacements, INVITE_LIMITS, MAX_BLOCKS, PERSON_LIMITS } from "@sylo/protocol/api/routes";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type pg from "pg";
import * as z from "zod";
import { type Deployment, isLenient, type TestPair } from "../config.ts";
import type { Core } from "../core.ts";
import { deleteInBatches } from "../db/sweep.ts";
import { type Answer, ok, refusal } from "./answers.ts";
import type { ChainCache, StoredChain } from "./chains.ts";
import { wasDeleted } from "./deletion.ts";
import { rotatedOf, writableOf } from "./epochs.ts";
import type { ReviewHandler, RouteHandler } from "./pipeline.ts";
import { standingOf } from "./standing.ts";
import { asUser, withChain } from "./transaction.ts";

type Queryable = Pick<pg.Pool, "query">;

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const MINUTE_MS = 60_000;
/** The scope whose epochs a card is for (crypto objects rule 344). */
const PEERS = "peers";
/**
 * The most bytes an account's line holds at the backend (rule 209): a statement that would take the stored line past it is refused
 * `line_full`, so the whole line always fits one call of the core, which checks it whole (crypto objects rule 358). An account at the cap
 * starts its line over.
 */
export const LINE_MAX_BYTES = 1_048_576;
/** The backend's own detail for a line at its cap: no code of the crypto objects spec, whose `too_large` says another thing of a line. */
export const LINE_FULL = "line_full";

const statementRow = z.strictObject({ n: z.int(), id: z.instanceof(Uint8Array), statement: z.instanceof(Uint8Array) });
const cardRow = z.strictObject({ seq: z.int(), epoch: z.int(), card: z.instanceof(Uint8Array), stored: z.int() });
const historyRow = z.strictObject({
  seq: z.int(),
  epoch: z.int(),
  card: z.instanceof(Uint8Array),
  identity: z.instanceof(Uint8Array),
  rotations: z.int(),
  stored: z.int(),
  replaced: z.int().nullable(),
  by: z.enum(cardReplacements).nullable(),
});

function dayStart(now: number): number {
  return now - (now % DAY_MS);
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return Buffer.from(a).equals(Buffer.from(b));
}

/** The account a path names, as the route's schema checked it: b64u of 32 bytes. */
function accountOf(text: string | number | undefined): Uint8Array {
  const account = typeof text === "string" ? decodeBase64url(text) : undefined;
  if (account?.length !== 32) {
    throw new Error("an account id the route's schema took is not 32 bytes");
  }
  return account;
}

/** A statement of an account's line as stored: its number, its id and its bytes. */
export interface StoredStatement {
  readonly n: number;
  readonly id: Uint8Array;
  readonly statement: Uint8Array;
}

/** The account's line now, whole and in order: empty for an account with none. */
export async function heldLine(db: Queryable, userId: string): Promise<StoredStatement[]> {
  const { rows } = await db.query("SELECT n, id, statement FROM api.peer_lines WHERE user_id = $1 AND replaced IS NULL ORDER BY n", [userId]);
  return rows.map((row: unknown) => {
    const { n, id, statement } = statementRow.parse(row);
    return { n, id: new Uint8Array(id), statement: new Uint8Array(statement) };
  });
}

function lineBytes(line: readonly StoredStatement[]): number {
  return line.reduce((sum, each) => sum + each.statement.length, 0);
}

/** A statement the core took, with what the backend stores of it. */
interface Taken {
  readonly statement: Uint8Array;
  readonly n: number;
  readonly id: Uint8Array;
}

// A statement stored after the line's tip, in the account's line now. The partial unique index refuses a second statement at one number.
async function appendStatement(client: Queryable, userId: string, taken: Taken, now: number): Promise<void> {
  await client.query(
    "INSERT INTO api.peer_lines (user_id, gen, n, id, statement, stored) " +
      "SELECT $1::text, coalesce(max(gen), 0), $2::bigint, $3::bytea, $4::bytea, $5::bigint FROM api.peer_lines WHERE user_id = $1 AND replaced IS NULL",
    [userId, taken.n, taken.id, taken.statement, now],
  );
}

// A first statement stored as a new line (rule 209): the line held, if any, is kept as replaced, and the newest card with it, so a card is
// published again after it.
async function beginLine(client: Queryable, userId: string, taken: Taken, now: number): Promise<void> {
  await client.query("UPDATE api.peer_lines SET replaced = $2 WHERE user_id = $1 AND replaced IS NULL", [userId, now]);
  await client.query("UPDATE api.peer_cards SET replaced = $2, by = 'line' WHERE user_id = $1 AND replaced IS NULL", [userId, now]);
  await client.query(
    "INSERT INTO api.peer_lines (user_id, gen, n, id, statement, stored) " +
      "SELECT $1::text, coalesce(max(gen) + 1, 0), 0, $2::bytea, $3::bytea, $4::bigint FROM api.peer_lines WHERE user_id = $1",
    [userId, taken.id, taken.statement, now],
  );
}

/** A head as rule 22 reads it for the line: whose, its place in the chain, the `line` it came with, and the backend's clock. */
export interface HeadSent {
  readonly userId: string;
  readonly seq: number;
  readonly statement: Uint8Array | null;
  readonly now: number;
}

/**
 * Rule 22's check of the `line` a head came with, after the chain took the head and before the head is stored: the statement to store with
 * the head, null for a head that needs none, or the refusal. The head moves the line when the chain's line state names it as the head that
 * last did: it changes the trusted set or rotates. Such a head on an account that has a line, with no statement, is `line_missing`. A
 * statement with a head that moves nothing is `invalid_request`. A first statement never comes with a head (rule 209): `line_mismatch`,
 * whether or not a line is held, so no head begins a line or starts one over. Any other is checked against the chain and the line held, with
 * the backend's clock. The line is read whole only for a statement the core is about to check: a head that needs none costs no read of it,
 * and one that came without the statement it needs costs one row.
 */
export async function checkHeadLine(client: Queryable, core: Core, chain: StoredChain, head: HeadSent): Promise<{ readonly taken: Taken | null } | Answer> {
  const { userId, statement, now } = head;
  const moves = chain.lineState().seq === head.seq;
  if (statement === null) {
    return moves && (await hasLine(client, userId)) ? refusal("bundle_refused", "line_missing") : { taken: null };
  }
  if (!moves) {
    return refusal("invalid_request");
  }
  const decoded = core.decodeLineStatement(statement);
  if (!decoded.ok) {
    return refusal("bundle_refused", decoded.code);
  }
  if (decoded.n === 0) {
    return refusal("bundle_refused", "line_mismatch");
  }
  const held = await heldLine(client, userId);
  if (lineBytes(held) + statement.length > LINE_MAX_BYTES) {
    return refusal("bundle_refused", LINE_FULL);
  }
  const verified = chain.verifyOwnLine({ held: held.map((each) => each.statement), statements: [statement], now });
  if (!verified.ok) {
    return refusal("bundle_refused", verified.code);
  }
  if (verified.replaced || verified.n === 0) {
    throw new Error("the core took a statement that isn't a first one as a line started over");
  }
  return { taken: { statement, n: verified.n, id: verified.line } };
}

// Whether the account has a line now: its statement 0, one row.
async function hasLine(db: Queryable, userId: string): Promise<boolean> {
  const { rows } = await db.query("SELECT 1 FROM api.peer_lines WHERE user_id = $1 AND replaced IS NULL AND n = 0", [userId]);
  return rows.length > 0;
}

/** Stores the statement a head came with, in the head's transaction (rule 22): both stored, or neither. */
export function storeHeadLine(client: Queryable, userId: string, taken: Taken, now: number): Promise<void> {
  return appendStatement(client, userId, taken, now);
}

/** Rule 206: a rotation head, first stored, marks the account's newest card replaced by `rotation`, in the head's transaction. */
export async function markRotated(client: Queryable, userId: string, now: number): Promise<void> {
  await client.query("UPDATE api.peer_cards SET replaced = $2, by = 'rotation' WHERE user_id = $1 AND replaced IS NULL", [userId, now]);
}

const keyRow = z.strictObject({ spk: z.instanceof(Uint8Array).nullable(), card: z.instanceof(Uint8Array).nullable() });

/** A stored card's peer signing key read from its bytes, for a card stored before 1.74; one that doesn't decode stands for a key of its own. */
export function cardKey(core: Pick<Core, "peerCardKey">, card: Uint8Array): Uint8Array {
  const read = core.peerCardKey(card);
  return read.ok ? read.spk : card;
}

/**
 * The peer signing keys, in hex, of the cards of `epoch` the history of `userId` holds at `now` (rule 205: the newest, and those replaced less
 * than 90 days before, whether or not the sweep has deleted the rest): what rule 203's step 7 counts.
 */
async function epochKeys(db: Queryable, core: Pick<Core, "peerCardKey">, userId: string, epoch: number, now: number): Promise<Set<string>> {
  const { rows } = await db.query(
    "SELECT DISTINCT spk, CASE WHEN spk IS NULL THEN card END AS card FROM api.peer_cards " +
      "WHERE user_id = $1 AND epoch = $2 AND (replaced IS NULL OR replaced > $3)",
    [userId, epoch, now - PERSON_LIMITS.keptMs],
  );
  const keys = new Set<string>();
  for (const { spk, card } of rows.map((each: unknown) => keyRow.parse(each))) {
    keys.add(Buffer.from(spk ?? cardKey(core, card ?? new Uint8Array())).toString("hex"));
  }
  return keys;
}

/** What became of a card (rule 203): stored, or held already for its epoch, with when; or the refusal, `card_refused` with its detail. */
export type CardOutcome =
  | { readonly ok: true; readonly epoch: number; readonly at: number }
  | { readonly ok: false; readonly code: "rate_limited" }
  | { readonly ok: false; readonly code: "card_refused"; readonly detail: string };

const refusedCard = (detail: string): CardOutcome => ({ ok: false, code: "card_refused", detail });

/**
 * Rule 203's steps 1 to 7 and the store, in the transaction holding the account's row, against the chain as stored: `put_card`'s, and a
 * head's `card` (rule 22), which is checked after the head is stored and against the chain with it.
 */
export async function takeCard(
  client: Queryable,
  chain: StoredChain,
  core: Pick<Core, "peerCardKey">,
  card: { readonly userId: string; readonly bytes: Uint8Array; readonly now: number },
): Promise<CardOutcome> {
  const { userId, bytes, now } = card;
  const state = chain.lineState();
  // Step 1 counts the cards stored under the identity the chain has now: a rotation starts the day's count again, so whoever held the
  // replaced root key can't have used up what the person needs to publish the new identity's card.
  const today = await client.query("SELECT count(*)::int AS n FROM api.peer_cards WHERE user_id = $1 AND stored >= $2 AND rotations = $3", [
    userId,
    dayStart(now),
    state.rotations,
  ]);
  if (Number(today.rows[0]?.n ?? 0) >= PERSON_LIMITS.cardsPerDay) {
    return { ok: false, code: "rate_limited" };
  }
  if (!(await hasLine(client, userId))) {
    return refusedCard("no_line");
  }
  const verified = chain.verifyOwnCard(bytes);
  if (!verified.ok) {
    return refusedCard(verified.code);
  }
  const [writable] = writableOf(chain.epochs(), PEERS, now, rotatedOf(chain));
  if (writable === undefined || writable.epoch !== verified.epoch) {
    return refusedCard("not_writable");
  }
  const held = await client.query("SELECT seq, epoch, card, stored FROM api.peer_cards WHERE user_id = $1 AND replaced IS NULL", [userId]);
  const newest = held.rows.length === 0 ? undefined : cardRow.parse(held.rows[0]);
  if (newest !== undefined && newest.epoch === verified.epoch) {
    return { ok: true, epoch: newest.epoch, at: newest.stored };
  }
  if (newest !== undefined && newest.epoch > verified.epoch) {
    return refusedCard("stale_card");
  }
  // Step 7: a card verify_own_card took decodes, so its key is there to read.
  const key = core.peerCardKey(bytes);
  if (!key.ok) {
    throw new Error("a card the chain verified doesn't decode");
  }
  const keys = await epochKeys(client, core, userId, verified.epoch, now);
  if (keys.size >= PERSON_LIMITS.keysPerEpoch && !keys.has(Buffer.from(key.spk).toString("hex"))) {
    return refusedCard("too_many_keys");
  }
  await client.query("UPDATE api.peer_cards SET replaced = $2, by = 'card' WHERE user_id = $1 AND replaced IS NULL", [userId, now]);
  await client.query("INSERT INTO api.peer_cards (user_id, epoch, card, identity, rotations, stored, spk) VALUES ($1, $2, $3, $4, $5, $6, $7)", [
    userId,
    verified.epoch,
    bytes,
    state.identity,
    state.rotations,
    now,
    key.spk,
  ]);
  return { ok: true, epoch: verified.epoch, at: now };
}

export interface RecordDeps {
  readonly pool: pg.Pool;
  readonly core: Core;
  readonly chains: ChainCache;
  /** The `put_line` requests an account makes in an hour (rule 209): the spec's 60 unless a test gives fewer. */
  readonly lineAttemptsPerHour?: number;
}

/** `put_card` (rule 203): the account's peer card, checked against its stored chain while the account's row is held. */
export function putCard(deps: RecordDeps): RouteHandler {
  return ({ user, body, now }) => {
    const { card } = z.strictObject({ card: z.instanceof(Uint8Array) }).parse(body);
    return asUser(deps.pool, user.id, async (client) => {
      const outcome = await withChain(deps.chains, client, user.id, (chain) => takeCard(client, chain, deps.core, { userId: user.id, bytes: card, now }));
      if (outcome.ok) {
        return ok({ epoch: outcome.epoch, at: outcome.at });
      }
      return outcome.code === "rate_limited" ? refusal("rate_limited") : refusal("card_refused", outcome.detail);
    });
  };
}

/**
 * `put_line` (rule 209): one first statement, which begins the account's line or starts it over. Its checks, in order: the requests the
 * proving device made this hour, every one counted, in this process's memory, so a refused statement never costs a check of the whole line
 * more than 60 times an hour from one device, and one device can't use up another's; the first statements the account stored this UTC day;
 * a statement that isn't a first one, `line_mismatch` as soon as it is decoded, before the line or the chain is read, since every later
 * statement comes with the head it states (rule 22); the line's own statement 0 sent again, which is answered with the line's tip and
 * changes nothing; then the core's check against the chain and the line held, with the backend's clock, so one signed more than two
 * minutes ahead is `not_yet_valid` and an older one put back is `stale_line`.
 */
export function putLine(deps: RecordDeps): RouteHandler {
  const attempts = new HourCounts();
  const limit = deps.lineAttemptsPerHour ?? PERSON_LIMITS.lineAttemptsPerHour;
  return ({ user, body, proof, now }) => {
    const { statement } = z.strictObject({ statement: z.instanceof(Uint8Array) }).parse(body);
    if (proof === undefined) {
      throw new Error("an app write reached its route with no verified request proof");
    }
    // By the device whose key proved the request (rule 86), within the account: a device the person no longer holds spends its own count.
    const device = `${user.id}:${encodeBase64url(proof.device)}`;
    if (attempts.add(device, now) > limit) {
      return Promise.resolve(limited(attempts.retryAfter(device, now, limit)));
    }
    return asUser(deps.pool, user.id, async (client) => {
      const today = await client.query("SELECT count(*)::int AS n FROM api.peer_lines WHERE user_id = $1 AND n = 0 AND stored >= $2", [user.id, dayStart(now)]);
      if (Number(today.rows[0]?.n ?? 0) >= PERSON_LIMITS.firstStatementsPerDay) {
        return refusal("rate_limited");
      }
      const decoded = deps.core.decodeLineStatement(statement);
      if (!decoded.ok) {
        return refusal("line_refused", decoded.code);
      }
      if (decoded.n !== 0) {
        return refusal("line_refused", "line_mismatch");
      }
      const held = await heldLine(client, user.id);
      return retried(held, statement) ?? takeFirst(deps, client, { userId: user.id, held, statement, now });
    });
  };
}

// A refusal for an hour's limit counted in memory, with the whole seconds until a request would be within it, as the other limits
// counted in memory answer (rules 127 and 155).
function limited(wait: number): Answer {
  return { ...refusal("rate_limited"), headers: { "retry-after": String(wait) } };
}

// Rule 209's step 2: the line's own statement 0, byte for byte, is answered with the line's tip as it stands.
function retried(held: readonly StoredStatement[], statement: Uint8Array): Answer | undefined {
  const [first] = held;
  const tip = held.at(-1);
  return first !== undefined && tip !== undefined && sameBytes(first.statement, statement) ? ok({ n: tip.n, line: encodeBase64url(tip.id) }) : undefined;
}

// Rule 209's step 3 and the store: a first statement the core takes against the chain and the line held begins the account's line.
async function takeFirst(
  deps: RecordDeps,
  client: pg.PoolClient,
  sent: { readonly userId: string; readonly held: readonly StoredStatement[]; readonly statement: Uint8Array; readonly now: number },
): Promise<Answer> {
  const { userId, held, statement, now } = sent;
  const verified = await withChain(deps.chains, client, userId, (chain) =>
    chain.verifyOwnLine({ held: held.map((each) => each.statement), statements: [statement], now }),
  );
  if (!verified.ok) {
    return refusal("line_refused", verified.code);
  }
  if (verified.n !== 0 || verified.replaced !== held.length > 0) {
    throw new Error("the core took a first statement as another, or didn't say whether it replaced the line held");
  }
  await beginLine(client, userId, { statement, n: 0, id: verified.line }, now);
  return ok({ n: 0, line: encodeBase64url(verified.line) });
}

/**
 * Counts by key over a sliding hour, in minutes, in this process's memory alone: `get_person`'s limit (rule 204, step 1) and `put_line`'s
 * (rule 209). Every request is counted, a refused one too. A count made at a minute leaves the hour 60 minutes after that minute began.
 */
export class HourCounts {
  readonly #counts = new Map<string, { minute: number; n: number }[]>();
  readonly #pruneAbove: number;
  #pruned = 0;

  /** Past `pruneAbove` keys, the keys whose counts have all left the hour are dropped, at most once a minute. */
  constructor(pruneAbove = 10_000) {
    this.#pruneAbove = pruneAbove;
  }

  /** How many keys are held, counted or not yet pruned. */
  get size(): number {
    return this.#counts.size;
  }

  /** Counts one for a key, and answers its total over the last hour, this one included. */
  add(key: string, now: number): number {
    const minute = Math.floor(now / MINUTE_MS);
    // No upper bound: were the clock to step back, a count of a later minute still counts, as the prune keeps it.
    const kept = (this.#counts.get(key) ?? []).filter((each) => each.minute > minute - HOUR_MS / MINUTE_MS);
    const last = kept.at(-1);
    if (last !== undefined && last.minute === minute) {
      last.n += 1;
    } else {
      kept.push({ minute, n: 1 });
    }
    this.#counts.set(key, kept);
    this.#prune(minute);
    return kept.reduce((sum, each) => sum + each.n, 0);
  }

  /**
   * Whole seconds until one more count of a key stays within `limit`: what `Retry-After` says. The refused requests were counted too, so
   * that is when the newest counts that reach the limit, counted from the newest, have left the hour.
   */
  retryAfter(key: string, now: number, limit: number): number {
    const kept = [...(this.#counts.get(key) ?? [])].sort((a, b) => b.minute - a.minute);
    let held = 0;
    for (const each of kept) {
      held += each.n;
      if (held >= limit) {
        return Math.max(1, Math.ceil(((each.minute + HOUR_MS / MINUTE_MS) * MINUTE_MS - now) / 1000));
      }
    }
    return 1;
  }

  #prune(minute: number): void {
    if (this.#counts.size <= this.#pruneAbove || minute === this.#pruned) {
      return;
    }
    this.#pruned = minute;
    for (const [key, counts] of this.#counts) {
      if (counts.every((each) => each.minute <= minute - HOUR_MS / MINUTE_MS)) {
        this.#counts.delete(key);
      }
    }
  }
}

export interface PersonDeps {
  readonly pool: pg.Pool;
  readonly deployment: Deployment;
  readonly testPairs: readonly TestPair[];
  /** The `get_person` requests an account makes in an hour: the spec's 600 unless a test gives fewer. */
  readonly readsPerHour?: number;
}

/** The accounts the deployment's test pairs pair with `account` (rule 207), in increasing order of their bytes. */
export function testPeersOf(pairs: readonly TestPair[], account: Uint8Array): Uint8Array[] {
  const peers = pairs.flatMap(([a, b]) => {
    if (sameBytes(a, account)) {
      return [b];
    }
    return sameBytes(b, account) ? [a] : [];
  });
  return peers.sort((a, b) => Buffer.compare(a, b));
}

// Whether a kept invite one of the two accounts made was used by the other (rules 188 and 204), either way round. An invite is kept 90 days
// from when it was made (rule 186): one past that relates nobody, whether or not the hourly sweep has deleted it yet.
async function invited(db: Queryable, pair: { readonly asking: Uint8Array; readonly account: Uint8Array }, now: number): Promise<boolean> {
  const { rows } = await db.query(
    "SELECT 1 FROM api.invites i JOIN api.users u ON u.id = i.user_id " +
      "WHERE i.made > $3 AND ((u.account = $1 AND i.used_by = $2) OR (u.account = $2 AND i.used_by = $1)) LIMIT 1",
    [pair.asking, pair.account, now - INVITE_LIMITS.keptMs],
  );
  return rows.length > 0;
}

/** Runs `read` in one read-only snapshot of the database: what it reads is as of one moment, whatever is stored meanwhile. */
async function inSnapshot<T>(pool: pg.Pool, read: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY");
    const result = await read(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * `get_person` (rule 204): the line and newest card of `account`, and no bundle head, for an account related to it: the account itself, or,
 * on a backend that isn't `production`, the other account of a used invite that is kept or of a test pair. Every case of step 2 costs the
 * same reads and answers the same. A block between the two and a restriction of either are never read. Who holds the account, whether it
 * was deleted, its line and its card are read in one snapshot: a line started over or a rotation stored meanwhile shows whole or not at
 * all, and an account purged meanwhile is either still served whole or `person_gone`, never a record with no one behind it.
 */
export function getPerson(deps: PersonDeps): RouteHandler {
  const reads = new HourCounts();
  const limit = deps.readsPerHour ?? PERSON_LIMITS.readsPerHour;
  return ({ user, params, now }) => {
    const asking = user.account;
    if (asking === null) {
      throw new Error("a request that needs the user's account came with none");
    }
    const account = accountOf(params.account);
    const key = encodeBase64url(asking);
    if (reads.add(key, now) > limit) {
      return Promise.resolve(limited(reads.retryAfter(key, now, limit)));
    }
    const paired = testPeersOf(deps.testPairs, asking).some((peer) => sameBytes(peer, account));
    const from = typeof params.n === "number" ? params.n : 1;
    return inSnapshot(deps.pool, async (client) => {
      const byInvite = await invited(client, { asking, account }, now);
      const held = await client.query("SELECT id FROM api.users WHERE account = $1", [account]);
      const deleted = await wasDeleted(client, account);
      const related = sameBytes(asking, account) || (isLenient(deps.deployment) && (byInvite || paired));
      if (!related || (held.rows.length === 0 && !deleted)) {
        return refusal("person_unknown");
      }
      if (deleted) {
        return refusal("person_gone");
      }
      const { id: userId } = z.strictObject({ id: z.string() }).parse(held.rows[0]);
      return ok({ account: encodeBase64url(account), ...(await recordOf(client, userId, from)) });
    });
  };
}

// The account's record from statement `from` on (rule 204), read in the caller's snapshot. From 0 the line begins with statement 0, which
// is then `first` too; from any other number statement 0 is read beside the page.
async function recordOf(client: Queryable, userId: string, from: number): Promise<Record<string, unknown>> {
  const after = await client.query("SELECT n, id, statement FROM api.peer_lines WHERE user_id = $1 AND replaced IS NULL AND n >= $2 ORDER BY n LIMIT $3", [
    userId,
    from,
    PERSON_LIMITS.page + 1,
  ]);
  const statements = after.rows.map((row: unknown) => encodeBase64url(statementRow.parse(row).statement));
  const first = from === 0 ? statements[0] : await firstOf(client, userId);
  const card = await client.query("SELECT seq, epoch, card, stored FROM api.peer_cards WHERE user_id = $1 AND replaced IS NULL", [userId]);
  const newest = card.rows.length === 0 ? undefined : cardRow.parse(card.rows[0]);
  const line =
    first === undefined ? {} : { first, line: statements.slice(0, PERSON_LIMITS.page), ...(statements.length > PERSON_LIMITS.page ? { more: true } : {}) };
  return { ...line, ...(newest === undefined ? {} : { card: encodeBase64url(newest.card), at: newest.stored }) };
}

// The line's statement 0 in b64u, or undefined for an account with no line.
async function firstOf(client: Queryable, userId: string): Promise<string | undefined> {
  const { rows } = await client.query("SELECT n, id, statement FROM api.peer_lines WHERE user_id = $1 AND replaced IS NULL AND n = 0", [userId]);
  return rows.length === 0 ? undefined : encodeBase64url(statementRow.parse(rows[0]).statement);
}

/**
 * `get_people_self` (rule 207): for the account a service request names alone, what that person's Sylo needs to run the route: its blocks,
 * whether it is restricted, whether its terms record is at or above the multiplayer terms version, its own newest card and its test pairs.
 * It names no other account, and answers no reason and no warning.
 */
export function getPeopleSelf(deps: PersonDeps & { readonly required: string | undefined }): RouteHandler {
  return async ({ user, now }) => {
    if (user.account === null) {
      throw new Error("a request that needs the user's account came with none");
    }
    const blocked = await deps.pool.query("SELECT blocked FROM api.blocks WHERE user_id = $1 ORDER BY blocked LIMIT $2", [user.id, MAX_BLOCKS]);
    const standing = await standingOf(deps.pool, user.id, now);
    const card = await deps.pool.query("SELECT seq, epoch, card, stored FROM api.peer_cards WHERE user_id = $1 AND replaced IS NULL", [user.id]);
    const newest = card.rows.length === 0 ? undefined : cardRow.parse(card.rows[0]);
    const peers = testPeersOf(deps.testPairs, user.account);
    return ok({
      blocks: blocked.rows.map((row: unknown) => encodeBase64url(z.strictObject({ blocked: z.instanceof(Uint8Array) }).parse(row).blocked)),
      restricted: standing.restriction !== undefined,
      terms_ok: deps.required !== undefined && standing.terms !== undefined && standing.terms.version >= deps.required,
      ...(newest === undefined ? {} : { card: encodeBase64url(newest.card) }),
      ...(peers.length === 0 ? {} : { test_peers: peers.map((peer) => encodeBase64url(peer)) }),
    });
  };
}

/**
 * `list_cards` (rule 205): an account's card history for the review page, highest epoch first and, within an epoch, the card stored last
 * first, at most `limit` of them. A line started over has its epoch's card published again, so an epoch may hold several cards, and the
 * history is paged by the pair of a card's epoch and the number the backend gave it. `before` alone asks for the cards below that epoch.
 * `before` with `seq` asks for the cards of that epoch stored before the card `seq` numbers, then those below it. When more follow, the
 * answer carries `next`, the last card's epoch, and, when the next card is of that same epoch, `seq`, the last card's number: sent back as
 * `before` and `seq`, they go on from exactly there, so no card is missed and none is answered twice. A `seq` with no `before` is
 * `invalid_request`. An account the backend doesn't hold answers none.
 */
export function listCards(pool: pg.Pool): ReviewHandler {
  return async ({ params }) => {
    const account = accountOf(params.account);
    const limit = typeof params.limit === "number" ? params.limit : 100;
    const before = typeof params.before === "number" ? params.before : null;
    const under = typeof params.seq === "number" ? params.seq : null;
    if (under !== null && before === null) {
      return refusal("invalid_request");
    }
    const { rows } = await pool.query(
      "SELECT c.seq, c.epoch, c.card, c.identity, c.rotations, c.stored, c.replaced, c.by FROM api.peer_cards c JOIN api.users u ON u.id = c.user_id " +
        "WHERE u.account = $1 AND ($2::bigint IS NULL OR (c.epoch, c.seq) < ($2::bigint, coalesce($3::bigint, 0))) " +
        "ORDER BY c.epoch DESC, c.seq DESC LIMIT $4",
      [account, before, under, limit + 1],
    );
    const found = rows.map((row: unknown) => historyRow.parse(row));
    const page = found.slice(0, limit);
    const cards = page.map((card) => ({
      card: encodeBase64url(card.card),
      identity: encodeBase64url(card.identity),
      rotations: card.rotations,
      stored: card.stored,
      ...(card.replaced === null || card.by === null ? {} : { replaced: card.replaced, by: card.by }),
    }));
    const last = page.at(-1);
    const beyond = found[limit];
    if (last === undefined || beyond === undefined) {
      return ok({ cards });
    }
    return ok({ cards, next: last.epoch, ...(beyond.epoch === last.epoch ? { seq: last.seq } : {}) });
  };
}

/**
 * Deletes the replaced cards and the replaced lines kept 90 days from when they were replaced (rules 205 and 209), and answers how many
 * rows went. A card or a line that nothing replaced is kept while the account is.
 */
export async function sweepPersonRecords(db: Queryable, now: number): Promise<number> {
  const cutoff = now - PERSON_LIMITS.keptMs;
  const [cards, lines] = await Promise.all([
    deleteInBatches(
      db,
      "DELETE FROM api.peer_cards WHERE ctid IN (SELECT ctid FROM api.peer_cards WHERE replaced IS NOT NULL AND replaced <= $1 LIMIT $2)",
      cutoff,
    ),
    deleteInBatches(
      db,
      "DELETE FROM api.peer_lines WHERE ctid IN (SELECT ctid FROM api.peer_lines WHERE replaced IS NOT NULL AND replaced <= $1 LIMIT $2)",
      cutoff,
    ),
  ]);
  return cards + lines;
}
