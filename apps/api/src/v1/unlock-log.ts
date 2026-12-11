// The Unlock Log (docs/specs/backend-api/v1.md, rules 64 to 80): one hash-chained chain of sealed entries per user, appended one at a time and
// never changed. Devices append the intents they sign, your Sylo the releases it receives, and the backend its own reads and destructive writes;
// devices read the log and check it with the core's `verify_log`. The backend can't open an entry: it hashes and seals them through the core.
import { createHash } from "node:crypto";
import type { RouteCaller } from "@sylo/protocol/api/routes";
import { checkEnvelope, receiptEntryKey } from "@sylo/protocol/api/rules";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { KeySet } from "@sylo/protocol/keyrelease/binding";
import type pg from "pg";
import * as z from "zod";
import type { BackendEvent, Core, HeldChain } from "../core.ts";
import { receiptKeyFor } from "../keyrelease.ts";
import { type Answer, ok, refusal } from "./answers.ts";
import type { ChainCache } from "./chains.ts";
import { rotatedOf, writableOf } from "./epochs.ts";
import type { GrantedIntent } from "./intents.ts";
import { edgeOrApp, type RouteHandler } from "./pipeline.ts";
import { asUser, withChain } from "./transaction.ts";

type Queryable = Pick<pg.Pool, "query">;

/** How many entries, and bytes of their envelopes, each kind of caller appends through `post_unlock_log` per user per UTC day (rule 80). */
export const LOG_CAP_ENTRIES = 10_000;
export const LOG_CAP_BYTES = 67_108_864;
const DAY_MS = 86_400_000;

/** Who wrote an entry (rule 65): the backend itself, or the kind of caller that appended it, a person's computer among them (rule 165). */
export type Writer = "backend" | "service" | "app" | "host";

const headRow = z.strictObject({ seq: z.int(), hash: z.instanceof(Uint8Array) });

/** An entry to append, its envelope sealed already, with the caller's idempotency key and the cap it counts toward, when it has them. */
export interface NewEntry {
  readonly writer: Writer;
  readonly envelope: Uint8Array;
  readonly key: Uint8Array | null;
  readonly cap: "service" | "app" | null;
}

/**
 * Appends one entry after the head, in the caller's transaction, which holds the user's row (rule 70): the next `seq`, `prev` the head's hash,
 * and the entry's own hash from the core (rule 66).
 */
export async function appendEntry(
  client: pg.PoolClient,
  core: Core,
  user: { readonly id: string; readonly account: Uint8Array },
  entry: NewEntry,
  at: number,
): Promise<{ readonly seq: number; readonly at: number; readonly hash: Uint8Array }> {
  const { rows } = await client.query("SELECT seq, hash FROM api.unlock_log WHERE user_id = $1 ORDER BY seq DESC LIMIT 1", [user.id]);
  const head = rows.length === 0 ? undefined : headRow.parse(rows[0]);
  const seq = (head?.seq ?? 0) + 1;
  const prev = head === undefined ? null : new Uint8Array(head.hash);
  const hash = core.logHash({ account: user.account, seq, at, writer: entry.writer, prev, envelope: entry.envelope });
  await client.query("INSERT INTO api.unlock_log (user_id, seq, at, writer, prev, envelope, hash, key, cap) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)", [
    user.id,
    seq,
    at,
    entry.writer,
    prev,
    entry.envelope,
    hash,
    entry.key,
    entry.cap,
  ]);
  return { seq, at, hash };
}

const capRow = z.strictObject({ entries: z.int(), bytes: z.int() });

/**
 * What a kind of caller has left of its cap for this user today (rule 80): entries, and bytes of envelopes, of what it appended through `post_unlock_log`.
 * The backend's own entries count toward none: a `write` entry logged while they still counted carries the service callers' mark, and is left out here.
 */
async function capLeft(db: Queryable, userId: string, cap: "service" | "app", now: number): Promise<{ readonly entries: number; readonly bytes: number }> {
  const { rows } = await db.query(
    "SELECT count(*)::bigint AS entries, coalesce(sum(octet_length(envelope)), 0)::bigint AS bytes FROM api.unlock_log " +
      "WHERE user_id = $1 AND cap = $2 AND at >= $3 AND writer <> 'backend'",
    [userId, cap, now - (now % DAY_MS)],
  );
  const used = capRow.parse(rows[0]);
  return { entries: LOG_CAP_ENTRIES - used.entries, bytes: LOG_CAP_BYTES - used.bytes };
}

/**
 * The backend's own `write` entry for a destructive write your Sylo makes (rule 63), sealed but not yet appended; null when it can't be sealed, and the
 * write is then refused `log_unavailable`. Nothing is counted here and no count refuses it (rule 80): every such write is logged, however many a day holds.
 */
export function writeEntry(chain: HeldChain, event: BackendEvent, now: number): Uint8Array | null {
  const sealed = chain.sealLogEntry(event, now);
  return sealed.ok ? sealed.envelope : null;
}

/**
 * Appends the backend's `write` entry in the transaction that applies the write it names (rule 63), counted toward no cap (rule 80). This is the one place
 * a `write` entry enters the log, and it has no refusal.
 */
export function appendWriteEntry(
  client: pg.PoolClient,
  core: Core,
  user: { readonly id: string; readonly account: Uint8Array },
  envelope: Uint8Array,
  now: number,
): Promise<{ readonly seq: number; readonly at: number; readonly hash: Uint8Array }> {
  return appendEntry(client, core, user, { writer: "backend", envelope, key: null, cap: null }, now);
}

const keptRow = z.strictObject({ seq: z.int(), at: z.int(), hash: z.instanceof(Uint8Array), envelope: z.instanceof(Uint8Array) });

/** Rule 68, step 1: the answer an entry already kept under `key` is given, the same envelope as it was then or `id_reused`; undefined when none is kept. */
async function takenAs(client: pg.PoolClient, userId: string, key: Uint8Array, envelope: Uint8Array): Promise<Answer | undefined> {
  const { rows } = await client.query("SELECT seq, at, hash, envelope FROM api.unlock_log WHERE user_id = $1 AND key = $2", [userId, key]);
  if (rows.length === 0) {
    return undefined;
  }
  const kept = keptRow.parse(rows[0]);
  return Buffer.from(kept.envelope).equals(envelope) ? ok({ seq: kept.seq, at: kept.at, hash: encodeBase64url(kept.hash) }) : refusal("id_reused");
}

/** Rule 68, step 1: what an entry already kept answers, under the request's own `id` or else the key it is kept under (`entryKey`). */
async function alreadyKept(
  client: pg.PoolClient,
  userId: string,
  keys: { readonly id: Uint8Array; readonly key: Uint8Array },
  envelope: Uint8Array,
): Promise<Answer | undefined> {
  const own = await takenAs(client, userId, keys.id, envelope);
  return own ?? (keys.key === keys.id ? undefined : takenAs(client, userId, keys.key, envelope));
}

/**
 * The key an entry is kept under: its own `id`, or for an entry under an intent that has ended since the release it records (rule 26, step 3's exception) the key
 * its receipt gives, so that intent appends one entry for the receipt whatever `id` it picks.
 */
function entryKey(id: Uint8Array, intent: GrantedIntent | undefined): Promise<Uint8Array> | Uint8Array {
  return intent?.late === undefined ? id : receiptEntryKey(intent.late, (bytes) => createHash("sha256").update(bytes).digest());
}

/**
 * `post_unlock_log` (rule 68): an entry's key already applied answers as then; the envelope must be sealed to a writable epoch of `core` with the
 * log's context; the caller's kind within its cap. The backend sets `writer` from the caller it saw: a computer's entry is `host`, checked as a
 * service caller's and counted in the service callers' cap (rule 165).
 */
export function postUnlockLog(pool: pg.Pool, core: Core, chains: ChainCache): RouteHandler {
  return ({ user, caller, body, now, intent }) =>
    asUser(pool, user.id, async (client): Promise<Answer> => {
      const { id, envelope } = body as { readonly id: Uint8Array; readonly envelope: Uint8Array };
      const account = user.account ?? new Uint8Array();
      const key = await entryKey(id, intent);
      const answered = await alreadyKept(client, user.id, { id, key }, envelope);
      if (answered !== undefined) {
        return answered;
      }
      const refused = await entryRefusal(client, { core, chains }, { userId: user.id, account, envelope, now });
      if (refused !== undefined) {
        return refused;
      }
      const { writer, cap } = writerOf(caller);
      const left = await capLeft(client, user.id, cap, now);
      if (left.entries < 1 || left.bytes < envelope.length) {
        return refusal("quota_exceeded");
      }
      const appended = await appendEntry(client, core, { id: user.id, account }, { writer, envelope, key, cap }, now);
      return ok({ seq: appended.seq, at: appended.at, hash: encodeBase64url(appended.hash) });
    });
}

/** The receipt's own entry key (rule 175): the one `receiptEntryKey` gives, so a receipt is in the log once whoever put it there and however often it is handed over. */
function sha256(bytes: Uint8Array): Uint8Array {
  return new Uint8Array(createHash("sha256").update(bytes).digest());
}

/**
 * `post_release` (rule 175), the key-release Worker's alone: the receipt of a release it has made and is about to answer, appended to the Unlock Log as a
 * `release` entry the backend seals, before the Worker tells its object of the release. The receipt is checked as a device checks it (rule 87: the account, the
 * Worker's key from the build, the signature); `receipt_refused` with the core's code. It is kept under a key its bytes give (rule 68, step 1), so a receipt
 * handed over again, after a crash or a lost answer, is answered as the first time and never logged twice. No cap of rule 80 counts it or refuses it: what the
 * person signed bounds releases (the intent's `releases`), as read budgets bound `read` entries, so a day's writes never stand between a person and their keys.
 */
export function postRelease(pool: pg.Pool, core: Core, chains: ChainCache, keySet: KeySet | undefined): RouteHandler {
  return ({ user, body, now }) =>
    asUser(pool, user.id, async (client): Promise<Answer> => {
      const { receipt } = body as { readonly receipt: Uint8Array };
      const key = await receiptEntryKey(receipt, sha256);
      const { rows } = await client.query("SELECT seq, at, hash, envelope FROM api.unlock_log WHERE user_id = $1 AND key = $2", [user.id, key]);
      if (rows.length > 0) {
        const kept = keptRow.parse(rows[0]);
        return ok({ seq: kept.seq, at: kept.at, hash: encodeBase64url(kept.hash) });
      }
      const sealed = await withChain(chains, client, user.id, (chain) => {
        const verified = chain.verifyReceipt(receipt, receiptKeyFor(core, keySet, receipt));
        return verified.ok ? chain.sealLogEntry({ event: "release", receipt }, now) : verified;
      });
      if (!sealed.ok) {
        return releaseRefusal(sealed.code);
      }
      const account = user.account ?? new Uint8Array();
      const appended = await appendEntry(client, core, { id: user.id, account }, { writer: "service", envelope: sealed.envelope, key, cap: null }, now);
      return ok({ seq: appended.seq, at: appended.at, hash: encodeBase64url(appended.hash) });
    });
}

/** Rule 175: a receipt the core would not check or seal is `receipt_refused` with the core's code; a log it cannot extend is `log_unavailable`. */
function releaseRefusal(code: string): Answer {
  return code === "log_unavailable" ? refusal("log_unavailable") : refusal("receipt_refused", code);
}

// Rule 65: who wrote an entry, from the caller the backend saw, and the cap it counts toward: a computer's, as a service caller's (rule 165).
function writerOf(caller: RouteCaller): { readonly writer: Writer; readonly cap: "service" | "app" } {
  if (caller === "host") {
    return { writer: "host", cap: "service" };
  }
  const writer = edgeOrApp(caller);
  return { writer, cap: writer };
}

// Rule 68.2: rule 35's steps 1 to 3 for an entry, with the log's context and the scope `core`.
async function entryRefusal(
  client: pg.PoolClient,
  deps: { readonly core: Core; readonly chains: ChainCache },
  entry: { readonly userId: string; readonly account: Uint8Array; readonly envelope: Uint8Array; readonly now: number },
): Promise<Answer | undefined> {
  const decoded = deps.core.decodeEnvelope(entry.envelope, entry.envelope.length);
  if (!decoded.ok) {
    return refusal("invalid_envelope", decoded.code);
  }
  const writable = await withChain(deps.chains, client, entry.userId, (chain) => writableOf(chain.epochs(), "core", entry.now, rotatedOf(chain)));
  const checked = checkEnvelope(decoded.header, { use: "unlock-log", account: entry.account }, writable);
  return checked.ok ? undefined : refusal(checked.code);
}

const entryRow = z.strictObject({
  seq: z.int(),
  at: z.int(),
  writer: z.string(),
  prev: z.instanceof(Uint8Array).nullable(),
  envelope: z.instanceof(Uint8Array),
});

/** `get_unlock_log` (rule 69): the entries after `after`, in order, the head, and `next` exactly when a later entry exists. */
export function getUnlockLog(pool: pg.Pool): RouteHandler {
  return async ({ user, params }) => {
    const after = typeof params.after === "number" ? params.after : 0;
    const limit = typeof params.limit === "number" ? params.limit : 100;
    const { rows } = await pool.query("SELECT seq, at, writer, prev, envelope FROM api.unlock_log WHERE user_id = $1 AND seq > $2 ORDER BY seq LIMIT $3", [
      user.id,
      after,
      limit + 1,
    ]);
    const page = rows.slice(0, limit).map((row: unknown) => {
      const entry = entryRow.parse(row);
      const prev = entry.prev === null ? {} : { prev: encodeBase64url(entry.prev) };
      return { seq: entry.seq, at: entry.at, writer: entry.writer, ...prev, envelope: encodeBase64url(entry.envelope) };
    });
    const newest = await pool.query("SELECT seq, hash FROM api.unlock_log WHERE user_id = $1 ORDER BY seq DESC LIMIT 1", [user.id]);
    const head = newest.rows.length === 0 ? undefined : headRow.parse(newest.rows[0]);
    const last = page.at(-1);
    return ok({
      entries: page,
      ...(head === undefined ? {} : { head: { seq: head.seq, hash: encodeBase64url(head.hash) } }),
      ...(last !== undefined && rows.length > limit ? { next: last.seq } : {}),
    });
  };
}
