// Pairings (docs/specs/backend-api/v1.md, rules 127 to 139): the backend relays a pairing between a joiner (a new device or a browser) and an
// approver (one of the person's full devices), opening none of it, then gives the joiner its session. Every request is decided by the spec's
// `pairing_step` (@sylo/protocol/api/pairing) over the pairing as stored, under the pairing's row lock, so one responder answers and one poll
// claims. Logs name a pairing by its kind and state alone (rule 142).
import { createHash, createHmac, randomInt } from "node:crypto";
import {
  type HeldPairing,
  type Match,
  PAIRING_APPROVAL_MS,
  PAIRING_CLAIM_MS,
  PAIRING_ID_KEEP_MS,
  type PairingRoute,
  type PairingStep,
  type PairingStepResult,
  pairingStep,
} from "@sylo/protocol/api/pairing";
import type { PlaceToken } from "@sylo/protocol/api/routes";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { LOOKUP_LENGTH, PAIRING_ALPHABET } from "@sylo/protocol/pairing-code";
import type pg from "pg";
import * as z from "zod";
import { createSession, liveSession, revokeSessionsOf, type Session, toHour, unlistedAtPairing } from "../auth/sessions.ts";
import { type SessionTokens, tokenSubject } from "../auth/tokens.ts";
import type { User } from "../auth/users.ts";
import type { Core, CoreResult, KeyCaller, VerifiedIntent, VerifiedPlace, VerifiedProof } from "../core.ts";
import { deleteInBatches } from "../db/sweep.ts";
import type { PairingGate } from "../edition.ts";
import type { NotifyKind } from "../push/notifications.ts";
import { type Answer, ok, refusal } from "./answers.ts";
import { newestHead } from "./chain.ts";
import type { ChainCache } from "./chains.ts";
import { recordJoin, webEntries } from "./devices.ts";
import { cancelRecords, chainOrRefusal, keep } from "./intents.ts";
import type { JoinerHandler, RouteContext, RouteHandler } from "./pipeline.ts";
import { type Notifier, notifyDevices } from "./push.ts";
import { asUser } from "./transaction.ts";
import { newestDecodedHead, webEntryOf } from "./web-device.ts";

type Queryable = Pick<pg.Pool, "query">;

export interface PairingDeps {
  readonly pool: pg.Pool;
  readonly core: Core;
  readonly chains: ChainCache;
  readonly tokens: SessionTokens;
  readonly counts: PairingGate;
  /** Sends the `login` and `device` notices (rule 139). */
  readonly notifier: Notifier;
  /** The backend's service keys with the caller each belongs to: a place token verifies only under an edge's (rule 141). */
  readonly keys: ReadonlyMap<string, { readonly pk: Uint8Array; readonly caller: KeyCaller }>;
  /** A standalone server's list of who may sign in, as the renewal reads it (`listedAddresses`); undefined where the deployment has none (rule 228). */
  readonly allowed?: readonly string[] | undefined;
}

const pairingRow = z.strictObject({
  id: z.instanceof(Uint8Array),
  kind: z.enum(["device", "browser"]),
  initiator: z.enum(["joiner", "approver"]),
  exp: z.int(),
  made: z.int(),
  state: z.enum(["open", "answered", "offered", "approved", "claimed", "declined"]),
  initiator_share: z.instanceof(Uint8Array).nullable(),
  responder_share: z.instanceof(Uint8Array).nullable(),
  offer: z.instanceof(Uint8Array).nullable(),
  country: z.string().nullable(),
  region: z.string().nullable(),
  city: z.string().nullable(),
  transfer: z.instanceof(Uint8Array).nullable(),
  ticket_hash: z.instanceof(Uint8Array).nullable(),
  user_id: z.string().nullable(),
  account: z.instanceof(Uint8Array).nullable(),
  answer_digest: z.instanceof(Uint8Array).nullable(),
  offer_digest: z.instanceof(Uint8Array).nullable(),
  approval_digest: z.instanceof(Uint8Array).nullable(),
  approved: z.int().nullable(),
  joined: z.instanceof(Uint8Array).nullable(),
  grant_id: z.instanceof(Uint8Array).nullable(),
  grant_exp: z.int().nullable(),
  head_id: z.instanceof(Uint8Array).nullable(),
  session_id: z.instanceof(Uint8Array).nullable(),
  web: z.boolean(),
});
type PairingRow = z.infer<typeof pairingRow>;

const COLUMNS =
  "p.id, p.kind, p.initiator, p.exp, p.made, p.state, p.initiator_share, p.responder_share, p.offer, p.country, p.region, p.city, p.transfer, " +
  "p.ticket_hash, p.user_id, u.account, p.answer_digest, p.offer_digest, p.approval_digest, p.approved, p.joined, p.grant_id, p.grant_exp, p.head_id, p.session_id, p.web";
const FROM = "FROM api.pairings p LEFT JOIN api.users u ON u.id = p.user_id";

/** Every pairing's lookup is chosen under this one lock, so two pairings made at once never take one lookup (rule 128). */
const LOOKUP_LOCK = 7_405_197;
/** How many lookups are drawn before giving up: with codes working a minute, nearly every one of the 923521 is free. */
const LOOKUP_TRIES = 32;
/** A joiner asks as it shows its code, which is after its pairing is made: this much before the pairing still counts, for the two clocks of one request. */
const JOIN_ASK_SLACK_MS = 10_000;
/** A web device's session ends this long after its approval, at the latest (rule 148). */
const WEB_SESSION_MS = 30 * 24 * 3_600_000;
/** What a pairing's session secret is derived from the ticket with (rule 133): only the joiner holds the ticket, and the backend its hash. */
const SESSION_LABEL = "sylo-pairing-session/1";
const endedRow = z.strictObject({ ended: z.int().nullable() });
const loginKindRow = z.strictObject({ kind: z.string() });

function sha256(data: Uint8Array): Uint8Array {
  return new Uint8Array(createHash("sha256").update(data).digest());
}

function equal(a: Uint8Array | null, b: Uint8Array): boolean {
  return a !== null && Buffer.from(a).equals(b);
}

function matchUser(row: PairingRow, user: string | undefined): Match {
  if (row.user_id === null) {
    return "none";
  }
  return row.user_id === user ? "same" : "other";
}

function matchTicket(row: PairingRow, ticket: Uint8Array | undefined): Match {
  if (row.ticket_hash === null) {
    return "none";
  }
  return ticket !== undefined && equal(row.ticket_hash, sha256(ticket)) ? "same" : "other";
}

/** Who asks: an app's user, or a joiner by its ticket; what `pairing_step` matches against the pairing's own. */
interface Asker {
  readonly user?: string;
  readonly ticket?: Uint8Array;
}

/** `pairing_step` over the pairing as stored, with the asker matched against it. */
function decide(row: PairingRow | undefined, asker: Asker, step: Omit<PairingStep, "pairing">): PairingStepResult {
  const held: HeldPairing | null =
    row === undefined
      ? null
      : {
          kind: row.kind,
          initiator: row.initiator,
          state: row.state,
          exp: row.exp,
          made: row.made,
          approved: row.approved,
          user: matchUser(row, asker.user),
          ticket: matchTicket(row, asker.ticket),
        };
  return pairingStep({ ...step, pairing: held });
}

/** The answer of a step that does nothing more: its refusal, or `{}` for one answered again as the first time. Undefined when it goes on. */
function settled(step: PairingStepResult, row: PairingRow | undefined): Answer | undefined {
  if (!step.ok) {
    return logged(refusal(step.code), row?.kind, row?.state);
  }
  return step.answered || row === undefined ? logged(ok({}), row?.kind, row?.state) : undefined;
}

async function pairingById(db: Queryable, id: Uint8Array, lock: boolean): Promise<PairingRow | undefined> {
  const { rows } = await db.query(`SELECT ${COLUMNS} ${FROM} WHERE p.id = $1${lock ? " FOR UPDATE OF p" : ""}`, [id]);
  return rows.length === 0 ? undefined : pairingRow.parse(rows[0]);
}

/** A pairing's answer, with the kind and state its log line holds and nothing else of it (rule 142). */
function logged(answer: Answer, kind: string | undefined, state: string | undefined): Answer {
  return kind === undefined || state === undefined ? answer : { ...answer, log: { kind, state } };
}

/** Runs `run` in one transaction, committing what it answered 200 and rolling back a refusal. */
async function transaction(pool: pg.Pool, run: (client: pg.PoolClient) => Promise<Answer>): Promise<Answer> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const answer = await run(client);
    await client.query(answer.status === 200 ? "COMMIT" : "ROLLBACK");
    return answer;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

function pairingId(params: RouteContext["params"]): Uint8Array {
  return Buffer.from(String(params.pairing), "base64url");
}

const TAKEN: HeldPairing = { kind: "device", initiator: "joiner", state: "open", exp: 0, made: 0, approved: null, user: "none", ticket: "none" };

interface MadePairing {
  readonly id: Uint8Array;
  readonly kind: "device" | "browser";
  readonly exp: number;
  readonly share: Uint8Array;
  readonly ticket?: Uint8Array;
}

interface Maker {
  readonly caller: "app" | "joiner";
  readonly now: number;
  readonly user?: string | undefined;
  readonly device?: Uint8Array | undefined;
}

/**
 * Rule 129: a pairing id no pairing took, an `exp` 30 to 90 seconds ahead, then a lookup no pairing whose code works holds, drawn at random
 * under one lock. An app's pairing is bound to its user and the device whose proof came with it; a joiner's keeps its ticket's hash.
 */
async function makePairing(client: pg.PoolClient, made: MadePairing, maker: Maker): Promise<Answer> {
  const { now } = maker;
  await client.query("SELECT pg_advisory_xact_lock($1)", [LOOKUP_LOCK]);
  const taken = (await client.query("SELECT 1 FROM api.pairing_ids WHERE id = $1", [made.id])).rowCount === 1;
  const step = pairingStep({ route: "post_pairing", caller: maker.caller, pairing: taken ? TAKEN : null, now, exp: made.exp, share: true, same: false });
  if (!step.ok) {
    return refusal(step.code);
  }
  const lookup = await freeLookup(client, now);
  await client.query("INSERT INTO api.pairing_ids (id, taken) VALUES ($1, $2)", [made.id, now]);
  await client.query(
    "INSERT INTO api.pairings (id, kind, initiator, lookup, exp, made, state, initiator_share, ticket_hash, user_id, device) " +
      "VALUES ($1, $2, $3, $4, $5, $6, 'open', $7, $8, $9, $10)",
    [
      made.id,
      made.kind,
      maker.caller === "app" ? "approver" : "joiner",
      lookup,
      made.exp,
      now,
      made.share,
      made.ticket === undefined ? null : sha256(made.ticket),
      maker.user ?? null,
      maker.device ?? null,
    ],
  );
  return logged(ok({ id: encodeBase64url(made.id), lookup, exp: made.exp }), made.kind, "open");
}

// A lookup no pairing whose code still works holds: any pairing whose exp hasn't passed keeps its lookup, whatever its state.
async function freeLookup(client: pg.PoolClient, now: number): Promise<string> {
  for (let tries = 0; tries < LOOKUP_TRIES; tries++) {
    const lookup = Array.from({ length: LOOKUP_LENGTH }, () => PAIRING_ALPHABET.charAt(randomInt(PAIRING_ALPHABET.length))).join("");
    const used = await client.query("SELECT 1 FROM api.pairings WHERE lookup = $1 AND exp >= $2 LIMIT 1", [lookup, now]);
    if (used.rowCount === 0) {
      return lookup;
    }
  }
  throw new Error("no free pairing lookup");
}

/** `post_pairing` from an approver's app (rule 129), with its request proof. */
export function postPairing(deps: PairingDeps): RouteHandler {
  return ({ user, body, proof, now }) =>
    asUser(deps.pool, user.id, (client) => makePairing(client, body as MadePairing, { caller: "app", now, user: user.id, device: proof?.device }));
}

/** `post_pairing` from a joiner (rules 127 and 129), with its ticket. */
export function postPairingJoiner(deps: PairingDeps): JoinerHandler {
  return ({ body, now }) => transaction(deps.pool, (client) => makePairing(client, body as MadePairing, { caller: "joiner", now }));
}

/** Rule 130: the pairing a lookup names, if its code works and the caller is on the other side. Finding changes nothing. */
async function findPairing(deps: PairingDeps, caller: "app" | "joiner", lookup: string, now: number, missed: () => void): Promise<Answer> {
  const { rows } = await deps.pool.query(`SELECT ${COLUMNS} ${FROM} WHERE p.lookup = $1 ORDER BY p.made DESC LIMIT 1`, [lookup]);
  const row = rows.length === 0 ? undefined : pairingRow.parse(rows[0]);
  const step = decide(row, {}, { route: "find_pairing", caller, now, share: false, same: false });
  if (!step.ok) {
    if (step.code === "pairing_not_found") {
      missed();
    }
    return logged(refusal(step.code), row?.kind, row?.state);
  }
  if (row === undefined || row.initiator_share === null) {
    throw new Error("an open pairing without its initiator's share");
  }
  const answer = { id: encodeBase64url(row.id), kind: row.kind, initiator: row.initiator, exp: row.exp, share: encodeBase64url(row.initiator_share) };
  return logged(ok(answer), row.kind, row.state);
}

function rateLimited(wait: number): Answer {
  return { ...refusal("rate_limited"), headers: { "retry-after": String(wait) } };
}

/** `find_pairing` from an app (rule 130): refused once the user's lookups found nothing 10 times in a minute. */
export function findPairingApp(deps: PairingDeps): RouteHandler {
  return async ({ user, params, now }) => {
    const wait = deps.counts.appLookup(user.id, now);
    if (wait !== undefined) {
      return rateLimited(wait);
    }
    return findPairing(deps, "app", String(params.lookup), now, () => deps.counts.appMissed(user.id, now));
  };
}

/** `find_pairing` from a joiner (rule 130): a lookup that finds nothing counts 5 toward its source's limit. */
export function findPairingJoiner(deps: PairingDeps): JoinerHandler {
  return ({ params, source, now }) => findPairing(deps, "joiner", String(params.lookup), now, () => deps.counts.joinerMissed(source, now));
}

/** `post_answer` (rule 131): the approver's share on a joiner's pairing, binding the pairing to its user and device. */
export function postAnswer(deps: PairingDeps): RouteHandler {
  return ({ user, params, body, proof, digest, now }) =>
    asUser(deps.pool, user.id, async (client) => {
      const row = await pairingById(client, pairingId(params), true);
      const step = decide(row, { user: user.id }, { route: "post_answer", caller: "app", now, share: true, same: equal(row?.answer_digest ?? null, digest) });
      const done = settled(step, row);
      if (done !== undefined || row === undefined || !step.ok) {
        return done ?? refusal("pairing_not_found");
      }
      const { share } = body as { readonly share: Uint8Array };
      await client.query("UPDATE api.pairings SET state = 'answered', responder_share = $2, user_id = $3, device = $4, answer_digest = $5 WHERE id = $1", [
        row.id,
        share,
        user.id,
        proof?.device ?? null,
        digest,
      ]);
      return logged(ok({}), row.kind, step.state);
    });
}

interface Offer {
  readonly ticket: Uint8Array;
  readonly offer: Uint8Array;
  readonly place: PlaceToken;
  readonly share?: Uint8Array;
}

/**
 * `post_offer` (rule 132): the joiner's offer and the place its token says, after the approver's answer on the joiner's pairing, or with the
 * joiner's share as the responder to an approver's. The place token is checked last (step 4), through the core.
 */
export function postOffer(deps: PairingDeps): JoinerHandler {
  return ({ params, body, digest, now }) =>
    transaction(deps.pool, async (client) => {
      const sent = body as Offer;
      const row = await pairingById(client, pairingId(params), true);
      const same = equal(row?.offer_digest ?? null, digest);
      const step = decide(row, { ticket: sent.ticket }, { route: "post_offer", caller: "joiner", now, share: sent.share !== undefined, same });
      const done = settled(step, row);
      if (done !== undefined || row === undefined || !step.ok) {
        return done ?? refusal("pairing_not_found");
      }
      const place = deps.core.verifyPlace({ keys: deps.keys, now, place: sent.place });
      if (!place.ok) {
        return logged(refusal("place_refused"), row.kind, row.state);
      }
      await storeOffer(client, row, { sent, place, digest });
      return logged(ok({}), row.kind, step.state);
    });
}

// The offer and its place, and for a joiner answering an approver's pairing, its share and its ticket's hash (rule 132).
async function storeOffer(
  client: pg.PoolClient,
  row: PairingRow,
  offer: { readonly sent: Offer; readonly place: VerifiedPlace; readonly digest: Uint8Array },
): Promise<void> {
  const { sent, place, digest } = offer;
  await client.query(
    "UPDATE api.pairings SET state = 'offered', offer = $2, country = $3, region = $4, city = $5, offer_digest = $6, " +
      "responder_share = CASE WHEN $7 THEN $8 ELSE responder_share END, ticket_hash = CASE WHEN $7 THEN $9 ELSE ticket_hash END WHERE id = $1",
    [row.id, sent.offer, place.country, place.region, place.city, digest, row.initiator === "approver", sent.share ?? null, sha256(sent.ticket)],
  );
}

/**
 * `poll_pairing` (rule 133): the pairing's state for its joiner, the approver's share once it answered the joiner's pairing, and once approved
 * the transfer and the session. The first poll that finds it approved makes the session and claims it; a later one answers the same again.
 */
export function pollPairing(deps: PairingDeps): JoinerHandler {
  return async ({ params, body, now }) => {
    const id = pairingId(params);
    const { ticket } = body as { readonly ticket: Uint8Array };
    for (let attempt = 1; ; attempt += 1) {
      const before = await pairingById(deps.pool, id, false);
      const answer = await transaction(deps.pool, async (client) => {
        const row = await lockedForPoll(client, id, before?.user_id ?? null);
        if (row === MOVED) {
          return MOVED_ANSWER;
        }
        const step = decide(row, { ticket }, { route: "poll_pairing", caller: "joiner", now, share: false, same: false });
        if (!step.ok || row === undefined) {
          return logged(refusal(step.ok ? "pairing_not_found" : step.code), row?.kind, row?.state);
        }
        return logged(ok(await polled(client, deps, row, { step, ticket, now })), row.kind, step.state);
      });
      // A pairing bound to a user between the read and the lock: the transaction held only the pairing and has rolled back, and the poll
      // starts again with that user's row first. A pairing is bound once (an answer sets its user and nothing moves it after), so the
      // second try finds the user it locks; the limit only stops a loop the code can't reach.
      if (answer !== MOVED_ANSWER) {
        return answer;
      }
      if (attempt >= POLL_ATTEMPTS) {
        throw new Error("a pairing's user changed under every poll");
      }
    }
  };
}

/** How many times a poll starts again when the pairing was bound to a user between its read and its lock. */
const POLL_ATTEMPTS = 3;
/** What `lockedForPoll` gives for a pairing now bound to a user other than the one locked. */
const MOVED: unique symbol = Symbol("moved");
/** The answer a moved poll rolls back with; never sent, since the poll starts again. */
const MOVED_ANSWER: Answer = refusal("pairing_not_found");

/**
 * The pairing a poll reads, under its row lock. The user's row is taken first, as every app route and the purge (rule 121) take it before the
 * pairing's, so a claim, an approval and a purge never wait on each other. No user's row is ever taken after the pairing's: a pairing bound
 * to a user between the read and the lock (by an answer) gives `MOVED`, and the poll rolls back and starts again with that user first. (Taking
 * it after, as this did, could wait in a circle with a purge holding that user and deleting the pairing.)
 */
async function lockedForPoll(client: pg.PoolClient, id: Uint8Array, user: string | null): Promise<PairingRow | undefined | typeof MOVED> {
  if (user !== null) {
    await client.query("SELECT 1 FROM api.users WHERE id = $1 FOR UPDATE", [user]);
  }
  const row = await pairingById(client, id, true);
  return row?.user_id != null && row.user_id !== user ? MOVED : row;
}

// A poll's answer: the state, the approver's share on a joiner's pairing, and once claimed the transfer and the session.
async function polled(
  client: pg.PoolClient,
  deps: PairingDeps,
  row: PairingRow,
  poll: { readonly step: PairingStepResult & { readonly ok: true }; readonly ticket: Uint8Array; readonly now: number },
): Promise<Readonly<Record<string, unknown>>> {
  const { step } = poll;
  const share = row.initiator === "joiner" && row.responder_share !== null ? { share: encodeBase64url(row.responder_share) } : {};
  if (step.state !== "claimed") {
    return { state: step.state, ...share };
  }
  const session = await claimedSession(client, deps, row, { ticket: poll.ticket, now: poll.now, first: !step.answered });
  const transfer = row.transfer === null ? {} : { transfer: encodeBase64url(row.transfer) };
  return { state: step.state, ...share, ...transfer, ...session };
}

// The session a claim gives, as the sign-in's answer: made by the first claim, answered again by later polls, its secret derived from the
// joiner's ticket so the backend keeps only its hash, as for every session.
async function claimedSession(
  client: pg.PoolClient,
  deps: PairingDeps,
  row: PairingRow,
  claim: { readonly ticket: Uint8Array; readonly now: number; readonly first: boolean },
): Promise<{ readonly session?: Readonly<Record<string, unknown>> }> {
  const { now } = claim;
  const secret = new Uint8Array(createHmac("sha256", claim.ticket).update(SESSION_LABEL).update(row.id).digest());
  if (row.user_id === null) {
    throw new Error("an approved pairing bound to no user");
  }
  let session: Session | undefined;
  if (claim.first) {
    const user = { id: row.user_id, account: row.account };
    const web = row.kind === "device" ? await webTerms(client, deps, row, user.id) : {};
    // A web device's entry that has already lapsed gives a session that would have ended (rule 148), and a person taken off a standalone server's
    // list gets none, as their renewal gets none (rule 228): the pairing is claimed, with none.
    if ((web.ends !== undefined && web.ends <= now) || (await unlistedAtPairing(client, { user: user.id }, now, deps.allowed))) {
      await client.query("UPDATE api.pairings SET state = 'claimed' WHERE id = $1", [row.id]);
      return {};
    }
    session = await claimSession(client, row, user, { secret, now, web });
    await client.query("UPDATE api.pairings SET state = 'claimed', session_id = $2 WHERE id = $1", [row.id, session.id]);
  } else if (row.session_id !== null && !(await unlistedAtPairing(client, { user: row.user_id, session: row.session_id }, now, deps.allowed))) {
    session = await liveSession(client, row.session_id, now);
  }
  if (session === undefined) {
    return {};
  }
  const issued = deps.tokens.issue(tokenSubject(session), now);
  return {
    session: { session: encodeBase64url(secret), backendToken: issued.backend, edgeToken: issued.edge, expires: issued.expires, user: session.user.id },
  };
}

// Rule 148 for a device pairing's session: a web device's when the approval said so, or when the newest head already lists the device as a web entry
// (an approval that left `web` out). It ends 30 days after the approval and no later than the entry's `until`, if a stored head lists the entry.
async function webTerms(client: pg.PoolClient, deps: PairingDeps, row: PairingRow, userId: string): Promise<{ readonly web?: true; readonly ends?: number }> {
  const entry = row.joined === null ? undefined : webEntryOf(await newestDecodedHead(client, deps.core, userId), row.joined);
  if (!row.web && entry === undefined) {
    return {};
  }
  return { web: true, ends: Math.min((row.approved ?? 0) + WEB_SESSION_MS, entry?.until ?? Number.MAX_SAFE_INTEGER) };
}

// Rule 133's session: a device's as a sign-in gives, tied to the device the approval named; a browser's a companion session bound to its grant
// (rule 134), its login's first use, and ended at once if a cancel already ended the login.
async function claimSession(
  client: pg.PoolClient,
  row: PairingRow,
  user: User,
  made: { readonly secret: Uint8Array; readonly now: number; readonly web: { readonly web?: true; readonly ends?: number } },
): Promise<Session> {
  const { secret, now } = made;
  if (row.kind === "device") {
    return (await createSession(client, { user, method: "pairing", identity: null, device: row.joined, secret, ...made.web }, now)).session;
  }
  if (row.grant_id === null || row.grant_exp === null) {
    throw new Error("an approved browser's pairing without its grant");
  }
  // A hands login (the extension's) keeps its session to its grant's end however long it sits unused; a web login's keeps the sign-in's limits (rule 143).
  const login = await client.query("SELECT kind FROM api.logins WHERE user_id = $1 AND grant_id = $2", [user.id, row.grant_id]);
  const untilEnd = login.rows.some((each: unknown) => loginKindRow.parse(each).kind === "hands");
  const { session } = await createSession(
    client,
    { user, method: "pairing", identity: null, grant: { id: row.grant_id, exp: row.grant_exp, ...(untilEnd ? { untilEnd } : {}) }, secret },
    now,
  );
  const { rows } = await client.query("UPDATE api.logins SET seen = $3 WHERE user_id = $1 AND grant_id = $2 RETURNING ended", [
    user.id,
    row.grant_id,
    toHour(now),
  ]);
  if (rows.some((ended: unknown) => endedRow.parse(ended).ended !== null)) {
    await revokeSessionsOf(client, user.id, { grant: row.grant_id }, now);
  }
  return session;
}

/** `get_pairing` (rule 137): the user's pairing, with the joiner's share when an approver made it, its offer and its place. */
export function getPairing(deps: PairingDeps): RouteHandler {
  return async ({ user, params, now }) => {
    const row = await pairingById(deps.pool, pairingId(params), false);
    const step = decide(row, { user: user.id }, { route: "get_pairing", caller: "app", now, share: false, same: false });
    if (!step.ok || row === undefined) {
      return logged(refusal(step.ok ? "pairing_not_found" : step.code), row?.kind, row?.state);
    }
    return logged(ok(pairingAnswer(row)), row.kind, row.state);
  };
}

function pairingAnswer(row: PairingRow): Readonly<Record<string, unknown>> {
  const share = row.initiator === "approver" && row.responder_share !== null ? { share: encodeBase64url(row.responder_share) } : {};
  const offer = row.offer === null ? {} : { offer: encodeBase64url(row.offer) };
  const where = { ...(row.region === null ? {} : { region: row.region }), ...(row.city === null ? {} : { city: row.city }) };
  const place = row.country === null ? {} : { place: { country: row.country, ...where } };
  return { id: encodeBase64url(row.id), kind: row.kind, initiator: row.initiator, exp: row.exp, state: row.state, ...share, ...offer, ...place };
}

interface Approval {
  readonly transfer: Uint8Array;
  readonly device?: Uint8Array;
  readonly grant?: Uint8Array;
  readonly head?: Uint8Array;
  readonly web?: true;
}

/**
 * `post_approval` (rule 136): the transfer, and for a device its id, recorded for its registration to come, or for a browser its grant,
 * checked as a web or hands intent, a web intent registered as `post_intent` registers one, its deposit held unless the Sylo lives at home, and its login made. Then the notice to
 * every listed device (rule 139), once the approval has committed.
 */
export function postApproval(deps: PairingDeps): RouteHandler {
  return async (context) => {
    // A person taken off a standalone server's list adds no device: refused as a request of an ended session is (rule 18), that session ended as
    // a renewal ends it (rule 228). Outside the approval's transaction, whose refusal rolls back, so the session stays ended.
    if (await unlistedAtPairing(deps.pool, { user: context.user.id, session: context.session?.id }, context.now, deps.allowed)) {
      return refusal("unauthenticated");
    }
    let notice: NotifyKind | undefined;
    const answer = await asUser(deps.pool, context.user.id, async (client) => {
      const approved = await approve(client, deps, context);
      notice = approved.notice;
      return approved.answer;
    });
    if (notice !== undefined && answer.status === 200) {
      await notifyDevices(deps.notifier, context.user.id, notice).catch(() => undefined);
    }
    return answer;
  };
}

/** The roles of a presence key (crypto objects rule 32): what a request proof that adds a device is signed with. */
const ROLES_WITH_PRESENCE: ReadonlySet<string> = new Set(["biometric", "passcode"]);

// Which of a device's id and a grant an approval carries: its body has one or both (the request's own checks refused neither).
function approvalMember(sent: Approval): "device" | "grant" | "both" {
  if (sent.device === undefined) {
    return "grant";
  }
  return sent.grant === undefined ? "device" : "both";
}

/**
 * How far a device-change statement's `at` may be from the backend's time: twice the request proof's window (rule 15, step 4), because the
 * statement is signed at the fingerprint, before the request, by a phone whose clock may be a little off.
 */
const STATEMENT_SKEW_MS = 120_000;

/**
 * Whose request proof may approve (rules 136 and 148), once the pairing's row is held and before the checks of rule 136's numbered steps. A web entry's keys never do, whichever role signed the
 * proof and whatever the body: connecting a browser or adding a device is a full device's to do. It is read from the newest head the backend
 * holds, and a head that no longer decodes throws. Adding a device takes a presence key's proof (rule 136), or any key of the device when the
 * body carries the head that adds it, co-signed by a presence key of that same device (`unfitHead`); a browser's or a Chrome's grant takes any
 * key of the device, the background key included: the person scanned or tapped to connect it, and the grant is a web or hands intent (crypto
 * objects rule 32). `retried` is a body the pairing already took: the web-entry and role checks run as always, but its head is not checked
 * again (the joiner may have stored it by now), and it is answered again as the first time.
 *
 * Answers a refusal; the id of the head that passed, for the approval to record; or nothing.
 */
async function unfitProof(
  client: pg.PoolClient,
  deps: PairingDeps,
  approval: {
    readonly user: string;
    readonly proof: VerifiedProof | undefined;
    readonly body: Approval;
    readonly now: number;
    readonly retried: boolean;
  },
): Promise<Answer | { readonly headId: Uint8Array } | undefined> {
  const { user, proof, body, now, retried } = approval;
  const { device, head } = body;
  if (proof === undefined) {
    return undefined;
  }
  const mismatch = webHeadRefusal(deps, body);
  if (mismatch !== undefined) {
    return mismatch;
  }
  if ((await webEntries(client, deps.core, user)).has(encodeBase64url(proof.device))) {
    return refusal("proof_refused", "wrong_device");
  }
  if (device === undefined || ROLES_WITH_PRESENCE.has(proof.role)) {
    return undefined;
  }
  if (head === undefined) {
    return refusal("proof_refused", "wrong_key_role");
  }
  return retried ? undefined : unfitHead(client, deps, { user, signer: proof.device, device, head, now });
}

/**
 * Rule 136's check of the head an approval carries when its request proof is not a presence key's. The core is authoritative: the head is
 * checked as the chain's next (crypto objects rule 65, which also checks the statement it carries, rule 115), and then it has to be the head
 * that adds `device` and nothing else, with a statement signed by a presence key of the device whose proof came with the request, made just
 * now. All refuse `proof_refused`: the core's code as `detail` for a head the chain doesn't take (`chain_broken` for one that is not the next
 * after the newest), `change_mismatch` for a head that does not add exactly `device`, `wrong_key_role` for one with no statement,
 * `wrong_device` for one another device's key signed, `stale_statement` for one whose statement is not within two minutes of now. The device
 * diff and the statement's time are read first, as an early refusal that never reaches the held chain.
 */
async function unfitHead(
  client: pg.PoolClient,
  deps: PairingDeps,
  approval: { readonly user: string; readonly signer: Uint8Array; readonly device: Uint8Array; readonly head: Uint8Array; readonly now: number },
): Promise<Answer | { readonly headId: Uint8Array } | undefined> {
  const { user, signer, device, head, now } = approval;
  const newest = await newestHead(client, user);
  const before = newest === undefined ? undefined : deps.core.decodeBundleHead(newest.head);
  const decoded = deps.core.decodeBundleHead(head);
  if (before === undefined || !before.ok) {
    return refusal("proof_refused", "wrong_key_role");
  }
  if (!decoded.ok) {
    return refusal("proof_refused", decoded.code);
  }
  const added = decoded.devices.filter((each) => !before.devices.some((listed) => equal(listed, each)));
  const kept = before.devices.every((listed) => decoded.devices.some((each) => equal(listed, each)));
  if (!kept || added.length !== 1 || !equal(added[0] ?? null, device)) {
    return refusal("proof_refused", "change_mismatch");
  }
  const change = deps.core.headChange(head);
  if (change === null) {
    return refusal("proof_refused", "wrong_key_role");
  }
  if (Math.abs(now - change.at) > STATEMENT_SKEW_MS) {
    return refusal("proof_refused", "stale_statement");
  }
  // Taking the head leaves the held chain one head ahead of the stored ones, which the next use opens again (the cache's `with`), and which
  // the new device's storing of this very head makes right.
  return deps.chains.with(client, user, async (held) => {
    if (held === undefined || !held.ok) {
      return refusal("proof_refused", held === undefined ? "chain_broken" : held.code);
    }
    const taken = held.chain.extend(head);
    if (!taken.ok) {
      return refusal("proof_refused", taken.code);
    }
    const by = held.chain.keyDevice(change.by);
    if (by === null) {
      return refusal("proof_refused", "wrong_key_role");
    }
    return equal(by, signer) ? { headId: taken.head } : refusal("proof_refused", "wrong_device");
  });
}

/**
 * Rule 136 for `web`: the head an approval carries lists the device as a web entry exactly when the approval says `web`, so what the approver wrote in
 * `web` is what its own head says (rule 148); `wrong_device`, before anything is stored. A head that does not decode is checked as before, by the joiner.
 */
function webHeadRefusal(deps: PairingDeps, sent: Approval): Answer | undefined {
  if (sent.head === undefined || sent.device === undefined) {
    return undefined;
  }
  const decoded = deps.core.decodeBundleHead(sent.head);
  if (!decoded.ok) {
    return undefined;
  }
  const device = sent.device;
  return decoded.web.some((entry) => equal(entry.id, device)) === (sent.web === true) ? undefined : refusal("wrong_device");
}

/** True for a unique-index violation of the head's index (two approvals carrying one head). */
function headTaken(error: unknown): boolean {
  return typeof error === "object" && error !== null && Reflect.get(error, "code") === "23505" && Reflect.get(error, "constraint") === "pairings_head";
}

/**
 * Makes the pairing `approved` with what the approval named. A head approves one pairing, once: another pairing that is not declined carrying
 * the head refuses this one, `head_used`, and the unique index makes the later of two that arrive together refuse the same way.
 */
async function takeApproval(
  client: pg.PoolClient,
  approval: { readonly id: Uint8Array; readonly values: readonly unknown[]; readonly headId: Uint8Array | undefined; readonly web: boolean },
): Promise<Answer | undefined> {
  const { id, values, headId, web } = approval;
  if (
    headId !== undefined &&
    (await client.query("SELECT 1 FROM api.pairings WHERE head_id = $1 AND state <> 'declined' AND id <> $2", [headId, id])).rowCount !== 0
  ) {
    return refusal("proof_refused", "head_used");
  }
  try {
    await client.query(
      "UPDATE api.pairings SET state = 'approved', transfer = $2, approval_digest = $3, approved = $4, joined = $5, grant_id = $6, grant_exp = $7, head_id = $8, web = $9 WHERE id = $1",
      [id, ...values, headId ?? null, web],
    );
  } catch (error) {
    if (headTaken(error)) {
      return refusal("proof_refused", "head_used");
    }
    throw error;
  }
  return undefined;
}

async function approve(client: pg.PoolClient, deps: PairingDeps, context: RouteContext): Promise<{ readonly answer: Answer; readonly notice?: NotifyKind }> {
  const { user, params, digest, proof, now } = context;
  const sent = context.body as Approval;
  const row = await pairingById(client, pairingId(params), true);
  const same = equal(row?.approval_digest ?? null, digest);
  const unfit = await unfitProof(client, deps, { user: user.id, proof, body: sent, now, retried: same });
  if (unfit !== undefined && "status" in unfit) {
    return { answer: unfit };
  }
  const headId = unfit?.headId;
  const step = decide(row, { user: user.id }, { route: "post_approval", caller: "app", now, share: false, kind: approvalMember(sent), same });
  const done = settled(step, row);
  if (done !== undefined || row === undefined || !step.ok || proof === undefined) {
    return { answer: done ?? refusal("pairing_not_found") };
  }
  const grant = sent.grant === undefined ? undefined : await approvedGrant(client, deps, { user: user.id, grant: sent.grant, now });
  if (grant !== undefined && "answer" in grant) {
    return { answer: logged(grant.answer, row.kind, row.state) };
  }
  if (sent.device !== undefined) {
    await recordJoin(client, user.id, { device: sent.device, by: proof.device, at: now });
  }
  const verified = grant?.grant;
  const taken = await takeApproval(client, {
    id: row.id,
    values: [sent.transfer, digest, now, sent.device ?? null, verified?.id ?? null, verified?.exp ?? null],
    headId,
    web: sent.web === true,
  });
  if (taken !== undefined) {
    return { answer: taken };
  }
  await answerJoinAsk(client, user.id, { pairing: row, grant: verified, now });
  return { answer: logged(ok({}), row.kind, step.state), notice: row.kind === "browser" ? "login" : "device" };
}

/**
 * An approval answers the join notice its device made: a device asks once it shows its code, so the newest asking session since the pairing began
 * has its asks marked answered, and the notice read leaves them out. They stay, as rule 155's ledger: marking one frees no room under a limit, so an
 * ask made to be answered by someone else's approval gains nothing. An ask from a session this approval was not for stays unanswered. Only a joiner's
 * pairing asks: and a Chrome extension signs in to nothing and asks no one, so its hands grant answers none.
 */
async function answerJoinAsk(
  client: pg.PoolClient,
  user: string,
  approval: { readonly pairing: PairingRow; readonly grant: VerifiedIntent | undefined; readonly now: number },
): Promise<void> {
  const { pairing, grant, now } = approval;
  if (pairing.initiator !== "joiner" || (pairing.kind !== "device" && grant?.kind !== "web")) {
    return;
  }
  await client.query(
    "UPDATE api.join_notices SET answered = $3 WHERE user_id = $1 AND answered IS NULL AND session = " +
      "(SELECT session FROM api.join_notices WHERE user_id = $1 AND at >= $2 AND at <= $3 ORDER BY at DESC LIMIT 1)",
    [user, pairing.made - JOIN_ASK_SLACK_MS, now],
  );
}

/**
 * Rule 136's step 4 for a browser: the grant an intent, a web or a hands intent, verified as rule 27 verifies one. A web intent's deposit is
 * held, unless the newest head names a home (rule 163), and it is then registered as `post_intent` registers one. A hands intent opens no data, so
 * it has no deposit and no registration (rule 143). Either way its login record is made, `by` the device whose key signed the grant, as the chain
 * lists it: removing that device ends the grant (rule 140), whichever device's proof came with the approval.
 */
async function approvedGrant(
  client: pg.PoolClient,
  deps: PairingDeps,
  approval: { readonly user: string; readonly grant: Uint8Array; readonly now: number },
): Promise<{ readonly grant: VerifiedIntent } | { readonly answer: Answer }> {
  const { user, grant, now } = approval;
  const decoded = deps.core.decodeIntent(grant);
  if (!decoded.ok) {
    return { answer: refusal("intent_refused", decoded.code) };
  }
  if (decoded.kind !== "web" && decoded.kind !== "hands") {
    return { answer: refusal("intent_refused", "wrong_audience") };
  }
  const cancelled = await cancelRecords(client, user);
  type Checked = { readonly verified: CoreResult<VerifiedIntent>; readonly home: boolean } | { readonly answer: Answer };
  // The chain is read through the approval's transaction, which holds the user's row as storing a head does: a head that names or drops the
  // home lands wholly before or after this decision (rule 163).
  const checked = await deps.chains.with(client, user, async (heldChain): Promise<Checked> => {
    const chain = chainOrRefusal(heldChain);
    if ("answer" in chain) {
      return chain;
    }
    return { verified: chain.chain.verifyIntent({ intent: grant, now, parent: null, cancelled }), home: chain.chain.home() !== null };
  });
  if ("answer" in checked) {
    return checked;
  }
  const { verified, home } = checked;
  if (!verified.ok) {
    return { answer: refusal("intent_refused", verified.code) };
  }
  if (decoded.kind === "web") {
    // At home the computer's keeper releases the grant's keys to the browser's channel, and nothing in the cloud may hold them (rule 163).
    const deposit = home ? undefined : await client.query("SELECT 1 FROM api.deposits WHERE user_id = $1 AND intent = $2", [user, verified.id]);
    if (deposit?.rowCount === 0) {
      return { answer: refusal("deposit_not_found") };
    }
    await keep(client, user, { intent: grant, verified, parent: undefined, now });
  }
  await client.query(
    "INSERT INTO api.logins (user_id, grant_id, by_device, at, exp, kind) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (user_id, grant_id) DO NOTHING",
    [user, verified.id, verified.device, now, verified.exp, decoded.kind],
  );
  return { grant: verified };
}

/** `delete_pairing` (rule 137): declines the user's pairing, dropping its shares, boxes and place; again for one already declined. */
export function deletePairing(deps: PairingDeps): RouteHandler {
  return ({ user, params, now }) =>
    asUser(deps.pool, user.id, async (client) => {
      const row = await pairingById(client, pairingId(params), true);
      const step = decide(row, { user: user.id }, { route: "delete_pairing", caller: "app", now, share: false, same: false });
      if (!step.ok || row === undefined) {
        return logged(refusal(step.ok ? "pairing_not_found" : step.code), row?.kind, row?.state);
      }
      await client.query(
        "UPDATE api.pairings SET state = 'declined', initiator_share = NULL, responder_share = NULL, offer = NULL, country = NULL, region = NULL, " +
          "city = NULL, transfer = NULL WHERE id = $1",
        [row.id],
      );
      return logged(ok({}), row.kind, step.state);
    });
}

/** The handlers of the pairing routes, by route, for app requests and for a joiner's. */
export function pairingHandlers(deps: PairingDeps): {
  readonly app: Readonly<Partial<Record<PairingRoute, RouteHandler>>>;
  readonly joiner: Readonly<Partial<Record<PairingRoute, JoinerHandler>>>;
} {
  return {
    app: {
      post_pairing: postPairing(deps),
      find_pairing: findPairingApp(deps),
      post_answer: postAnswer(deps),
      get_pairing: getPairing(deps),
      post_approval: postApproval(deps),
      delete_pairing: deletePairing(deps),
    },
    joiner: {
      post_pairing: postPairingJoiner(deps),
      find_pairing: findPairingJoiner(deps),
      post_offer: postOffer(deps),
      poll_pairing: pollPairing(deps),
    },
  };
}

/**
 * Deletes the pairings past their time (rule 128), their boxes, shares and place with them: unapproved 5 minutes after they were made,
 * approved 2 minutes after their approval. Every route answers one as none before the sweep comes. Run each minute.
 */
export async function sweepPairings(db: Queryable, now: number): Promise<number> {
  const { rowCount } = await db.query("DELETE FROM api.pairings WHERE (approved IS NULL AND made <= $1) OR approved <= $2", [
    now - PAIRING_APPROVAL_MS,
    now - PAIRING_CLAIM_MS,
  ]);
  return rowCount ?? 0;
}

/** Forgets the pairing ids taken more than a day ago (rule 128), and answers how many went. */
export function sweepPairingIds(db: Queryable, now: number): Promise<number> {
  return deleteInBatches(
    db,
    "DELETE FROM api.pairing_ids WHERE ctid IN (SELECT ctid FROM api.pairing_ids WHERE taken < $1 LIMIT $2)",
    now - PAIRING_ID_KEEP_MS,
  );
}
