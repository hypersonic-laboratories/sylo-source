// Sealed records (docs/specs/backend-api/v1.md, rules 30 to 46 and 53 to 63): changesets that apply all at once or not at all, compare-and-set
// on each record's version, re-wraps that move an envelope forward without changing it, reads by version and by page, and the change feed.
// Your Sylo reads only under an intent, within its root's read budget, and every envelope it is served is in the Unlock Log before the answer
// goes out; its deletes, overwrites and re-wraps are logged in the transaction that applies them. Apps act for themselves and log nothing.

import { createHash } from "node:crypto";
import {
  authorizeRead,
  type ChangesetChange,
  type ChangesetState,
  checkChangeset,
  checkEnvelope,
  checkRewrap,
  DELETION_BYTES,
  type Header,
  linkedScopes,
  type StoredVersion,
} from "@sylo/protocol/api/rules";
import { encodeBase64url } from "@sylo/protocol/base64url";
import type pg from "pg";
import * as z from "zod";
import { type Core, type EpochEntry, HEADER_MAX, type HeldChain, type LogItem } from "../core.ts";
import { type Answer, ok, refusal } from "./answers.ts";
import { PACKAGE_ID } from "./blobs.ts";
import type { ChainCache, StoredChain } from "./chains.ts";
import { entryOf, epochOf, type Rotated, rotatedOf, writableOf } from "./epochs.ts";
import { isHomeAccount } from "./host.ts";
import type { GrantedIntent } from "./intents.ts";
import { edgeOrApp, type RouteContext, type RouteHandler } from "./pipeline.ts";
import { asUser, withChain } from "./transaction.ts";
import { appendEntry, appendWriteEntry, writeEntry } from "./unlock-log.ts";
import { quotaLeft, type StorageBound, storageUsed } from "./usage.ts";

/** The bytes a user's records hold at most: their newest versions, a deletion counting at most 256 and at most what it replaced (rule 79). The one quota bounds them with the blobs. */
export const RECORDS_QUOTA = 536_870_912;
/** A page of records stops before its envelopes would pass this many bytes (rule 45). */
export const RECORDS_PAGE_BYTES = 4_194_304;
/** A page of the change feed reads at most this many changesets (rule 46). */
const FEED_CHANGESETS = 1000;

export interface StoreDeps {
  readonly pool: pg.Pool;
  readonly core: Core;
  readonly chains: ChainCache;
  /** What bounds the deployment's storage (rule 79): the plan, a test limit standing in for it where the deployment is lenient, or the disk. */
  readonly storage: StorageBound;
}

type Queryable = Pick<pg.Pool, "query">;

interface Change {
  readonly op: "put" | "delete" | "rewrap";
  readonly scope: string;
  readonly kind: string;
  readonly id: string;
  readonly version: number;
  readonly envelope?: Uint8Array;
  readonly header?: Uint8Array;
}

const storedRow = z.strictObject({
  version: z.int(),
  envelope: z.instanceof(Uint8Array).nullable(),
  kid: z.instanceof(Uint8Array).nullable(),
  size: z.int(),
  at: z.int(),
});
type StoredRow = z.infer<typeof storedRow>;

async function storedRecord(db: Queryable, userId: string, address: Pick<Change, "scope" | "kind" | "id">): Promise<StoredRow | undefined> {
  const { rows } = await db.query("SELECT version, envelope, kid, size, at FROM api.records WHERE user_id = $1 AND scope = $2 AND kind = $3 AND id = $4", [
    userId,
    address.scope,
    address.kind,
    address.id,
  ]);
  return rows.length === 0 ? undefined : storedRow.parse(rows[0]);
}

const sumRow = z.strictObject({ total: z.int() });

function named(intent: Pick<GrantedIntent, "scopes">, scope: string): boolean {
  return intent.scopes.some((pair) => pair.scope === scope);
}

const appliedRow = z.strictObject({ cursor: z.int(), body: z.instanceof(Uint8Array), at: z.int() });

/** What rule 39.6 holds a changeset's growth to (rule 79): what the one quota has left for what fills the Drive, and what the records' sub-cap has left for all of them. */
async function growthLeft(db: Queryable, userId: string, bound: StorageBound): Promise<{ readonly quotaLeft: number; readonly recordsLeft: number }> {
  const used = await storageUsed(db, userId, bound);
  return { quotaLeft: quotaLeft(used), recordsLeft: RECORDS_QUOTA - used.records };
}

/** `post_changeset` (rules 37 to 40 and 63): rule 39's checks in its order, and the apply, in one transaction holding the user's row. */
export function postChangeset(deps: StoreDeps): RouteHandler {
  return (context) =>
    asUser(deps.pool, context.user.id, async (client) => {
      const { id, changes } = context.body as { readonly id: Uint8Array; readonly changes: readonly Change[] };
      const { rows } = await client.query("SELECT cursor, body, at FROM api.changesets WHERE user_id = $1 AND id = $2", [context.user.id, id]);
      if (rows.length > 0) {
        const applied = appliedRow.parse(rows[0]);
        return Buffer.from(applied.body).equals(context.digest) ? ok({ cursor: applied.cursor, at: applied.at }) : refusal("id_reused");
      }
      return withChain(deps.chains, client, context.user.id, (chain) => applyChangeset(client, deps.core, chain, context, { id, changes }, deps.storage));
    });
}

interface Checked {
  readonly stored: (StoredRow | undefined)[];
  readonly headers: (Header | undefined)[];
  /** Each re-wrap's new envelope: its new header followed by the stored envelope's payload. */
  readonly rewrapped: (Uint8Array | undefined)[];
}

/** A chain's epoch entries as its last head lists them, and its newest rotation (rule 201), which say together what takes a write. */
interface Listed {
  readonly entries: readonly EpochEntry[];
  readonly rotated: Rotated | undefined;
}

// Rule 39's steps 2 to 5, which need the core to decode envelopes: each answers its first refusal, in the rule's order.
async function checkChanges(
  client: pg.PoolClient,
  core: Core,
  listed: Listed,
  context: RouteContext,
  changes: readonly Change[],
): Promise<Checked | { readonly answer: Answer }> {
  const { user, caller, intent } = context;
  const headers = checkPuts(core, listed, context.now, changes);
  if ("answer" in headers) {
    return headers;
  }
  if (caller === "service" && changes.some((change) => change.scope === "vault" || intent === undefined || !named(intent, change.scope))) {
    return { answer: refusal("not_in_intent") };
  }
  const stored: (StoredRow | undefined)[] = [];
  for (const change of changes) {
    stored.push(await storedRecord(client, user.id, change));
  }
  const conflicts = conflictsOf(changes, stored);
  if (conflicts.length > 0) {
    return { answer: { ...refusal("version_conflict"), body: { error: "version_conflict", conflicts } } };
  }
  const rewrapped: (Uint8Array | undefined)[] = [];
  for (const [index, change] of changes.entries()) {
    const row = stored[index];
    if (change.op !== "rewrap" || change.header === undefined || row?.envelope == null) {
      rewrapped.push(undefined);
      continue;
    }
    const refused = rewrapRefusal(core, listed, context, { change, row, header: change.header });
    if ("answer" in refused) {
      return refused;
    }
    headers.list[index] = refused.header;
    rewrapped.push(refused.envelope);
  }
  return { stored, headers: headers.list, rewrapped };
}

// Rule 39.2: each put's envelope, change by change, as rule 35 says.
function checkPuts(
  core: Core,
  listed: Listed,
  now: number,
  changes: readonly Change[],
): { readonly list: (Header | undefined)[] } | { readonly answer: Answer } {
  const list: (Header | undefined)[] = [];
  for (const change of changes) {
    if (change.op !== "put" || change.envelope === undefined) {
      list.push(undefined);
      continue;
    }
    const decoded = core.decodeEnvelope(change.envelope, change.envelope.length);
    if (!decoded.ok) {
      return { answer: refusal("invalid_envelope", decoded.code) };
    }
    const context = { use: "record", scope: change.scope, kind: change.kind, id: change.id, version: change.version };
    const checked = checkEnvelope(decoded.header, context, writableOf(listed.entries, change.scope, now, listed.rotated));
    if (!checked.ok) {
      return { answer: refusal(checked.code) };
    }
    list.push(decoded.header);
  }
  return { list };
}

// Rules 38 and 40: each change whose version doesn't follow its record's newest, by its place, with that newest version (0 for none).
function conflictsOf(changes: readonly Change[], stored: readonly (StoredRow | undefined)[]): { readonly index: number; readonly version: number }[] {
  return changes.flatMap((change, index) => {
    const row = stored[index];
    const newest = row?.version ?? 0;
    // A delete or a re-wrap needs an envelope to act on; a re-wrap keeps the version it moves.
    const follows = change.op === "put" ? change.version === newest + 1 : row?.envelope != null && change.version === newest + (change.op === "delete" ? 1 : 0);
    return follows ? [] : [{ index, version: newest }];
  });
}

// Rule 39.5 for one re-wrap: rule 36's checks, then, from your Sylo, an intent naming both epochs.
function rewrapRefusal(
  core: Core,
  { entries, rotated }: Listed,
  context: RouteContext,
  given: { readonly change: Change; readonly row: StoredRow; readonly header: Uint8Array },
): { readonly header: Header; readonly envelope: Uint8Array } | { readonly answer: Answer } {
  const { change, row, header } = given;
  const envelope = row.envelope ?? new Uint8Array();
  const stored = core.decodeEnvelope(envelope, envelope.length);
  if (!stored.ok) {
    throw new Error("a stored envelope no longer decodes");
  }
  const moved = new Uint8Array(header.length + envelope.length - stored.headerLength);
  moved.set(header);
  moved.set(envelope.subarray(stored.headerLength), header.length);
  const decoded = core.decodeEnvelope(moved, moved.length);
  if (!decoded.ok) {
    return { answer: refusal("invalid_envelope", decoded.code) };
  }
  const writable = writableOf(entries, change.scope, context.now, rotated);
  const from = epochOf(entries, change.scope, row.kid);
  const checked = checkRewrap(stored.header, decoded.header, from, writable);
  if (!checked.ok) {
    return { answer: refusal(checked.code) };
  }
  const to = epochOf(entries, change.scope, decoded.header.kid);
  const scopes = context.intent?.scopes ?? [];
  const both = [from, to].every((epoch) => scopes.some((pair) => pair.scope === change.scope && pair.epoch === epoch));
  if (context.caller === "service" && !both) {
    return { answer: refusal("not_in_intent") };
  }
  return { header: decoded.header, envelope: moved };
}

async function applyChangeset(
  client: pg.PoolClient,
  core: Core,
  chain: StoredChain,
  context: RouteContext,
  changeset: { readonly id: Uint8Array; readonly changes: readonly Change[] },
  bound: StorageBound,
): Promise<Answer> {
  const { user, intent, now } = context;
  const caller = edgeOrApp(context.caller);
  const { changes } = changeset;
  const entries = chain.epochs();
  const rotated = rotatedOf(chain);
  const checked = await checkChanges(client, core, { entries, rotated }, context, changes);
  if ("answer" in checked) {
    return checked.answer;
  }
  const { stored, headers, rewrapped } = checked;
  // The items a `write` entry names: each envelope deleted, overwritten or re-wrapped, at the version it was (rule 77).
  const items: LogItem[] = changes.flatMap((change, index) => {
    const row = stored[index];
    return row?.envelope == null ? [] : [{ scope: change.scope, kind: change.kind, id: change.id, version: row.version }];
  });
  const logged = caller === "service" && items.length > 0 && intent !== undefined;
  const entry = logged ? writeEntry(chain, { event: "write", intent: intent.id, items }, now) : undefined;
  const state: ChangesetState = {
    caller,
    replay: "none",
    granted: intent?.scopes ?? [],
    changes: changes.map((change, index): ChangesetChange => {
      const header = headers[index];
      if (change.op === "delete") {
        return { op: "delete", scope: change.scope, kind: change.kind, id: change.id, version: change.version };
      }
      if (header === undefined) {
        throw new Error("a put or re-wrap whose header wasn't decoded");
      }
      const size = change.op === "put" ? (change.envelope?.length ?? 0) : (rewrapped[index]?.length ?? 0);
      return { op: change.op, scope: change.scope, kind: change.kind, id: change.id, version: change.version, header, size };
    }),
    stored: changes.map((change, index): StoredVersion => storedVersion(core, entries, change.scope, stored[index])),
    writable: Object.fromEntries([...new Set(changes.map((change) => change.scope))].map((scope) => [scope, writableOf(entries, scope, now, rotated)])),
    ...(await growthLeft(client, user.id, bound)),
    logAvailable: entry !== null,
  };
  const decided = checkChangeset(state);
  if (!decided.ok) {
    return refusal(decided.code);
  }
  const { rows } = await client.query("SELECT coalesce(max(cursor), 0)::bigint AS total FROM api.changesets WHERE user_id = $1", [user.id]);
  const cursor = sumRow.parse(rows[0]).total + 1;
  await client.query("INSERT INTO api.changesets (user_id, id, cursor, body, at) VALUES ($1, $2, $3, $4, $5)", [
    user.id,
    changeset.id,
    cursor,
    context.digest,
    now,
  ]);
  for (const [place, change] of changes.entries()) {
    const row = stored[place];
    await applyChange(client, user.id, {
      change,
      place,
      cursor,
      now,
      envelope: change.op === "put" ? change.envelope : rewrapped[place],
      header: headers[place],
      // A host's delete is the cleanup after a move in (rule 166): what it deleted is kept by digest, for rule 172's put-back.
      moved: hostDeletion(core, context, change, row),
    });
  }
  if (decided.logged && entry != null && user.account !== null) {
    await appendWriteEntry(client, core, { id: user.id, account: user.account }, entry, now);
  }
  return ok({ cursor, at: now });
}

// A stored version as rule 39 weighs it: its envelope's header and epoch, and what it counts toward the quota.
function storedVersion(core: Core, entries: readonly EpochEntry[], scope: string, row: StoredRow | undefined): StoredVersion {
  if (row === undefined) {
    return { version: 0, header: null, epoch: null, size: 0 };
  }
  if (row.envelope === null) {
    return { version: row.version, header: null, epoch: null, size: row.size };
  }
  const decoded = core.decodeEnvelope(row.envelope, row.envelope.length);
  if (!decoded.ok) {
    throw new Error("a stored envelope no longer decodes");
  }
  return { version: row.version, header: decoded.header, epoch: epochOf(entries, scope, row.kid), size: row.size };
}

interface Applying {
  readonly change: Change;
  readonly place: number;
  readonly cursor: number;
  readonly now: number;
  /** A put's envelope, or a re-wrap's new one. */
  readonly envelope: Uint8Array | undefined;
  readonly header: Header | undefined;
  /** For a host's delete, what it deleted (rule 172's moved marks). */
  readonly moved?: MovedMarks | undefined;
}

/** What a move's cleanup deleted (rule 172): the version, the envelope's first bytes and length, and its payload's SHA-256. */
export interface MovedMarks {
  readonly version: number;
  readonly head: Uint8Array;
  readonly length: number;
  readonly payload: Uint8Array;
}

/** A host's deletion of a stored envelope: its moved marks; anything else, none. */
function hostDeletion(core: Core, context: RouteContext, change: Change, row: StoredRow | undefined): MovedMarks | undefined {
  return context.caller === "host" && change.op === "delete" && row?.envelope != null ? movedMarks(core, row.version, row.envelope) : undefined;
}

/** The moved marks of a record's envelope at `version`: its header with as much payload as fills 4096 bytes, its length, its payload's digest. */
export function movedMarks(core: Core, version: number, envelope: Uint8Array): MovedMarks {
  const decoded = core.decodeEnvelope(envelope, envelope.length);
  if (!decoded.ok) {
    throw new Error("a stored envelope no longer decodes");
  }
  const payload = createHash("sha256").update(envelope.subarray(decoded.headerLength)).digest();
  return { version, head: envelope.slice(0, Math.min(HEADER_MAX, envelope.length)), length: envelope.length, payload: new Uint8Array(payload) };
}

async function applyChange(client: pg.PoolClient, userId: string, applying: Applying): Promise<void> {
  const { change, place, cursor, now, envelope, header, moved } = applying;
  const address = [userId, change.scope, change.kind, change.id];
  if (change.op === "delete") {
    await client.query(
      "UPDATE api.records SET version = $5, envelope = NULL, kid = NULL, size = least($6::bigint, size), at = $7, " +
        "moved_version = $8, moved_head = $9, moved_length = $10, moved_payload = $11 WHERE user_id = $1 AND scope = $2 AND kind = $3 AND id = $4",
      [...address, change.version, DELETION_BYTES, now, moved?.version ?? null, moved?.head ?? null, moved?.length ?? null, moved?.payload ?? null],
    );
  } else if (envelope !== undefined && header !== undefined) {
    await client.query(
      "INSERT INTO api.records (user_id, scope, kind, id, version, envelope, kid, size, at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) " +
        "ON CONFLICT (user_id, scope, kind, id) DO UPDATE SET version = EXCLUDED.version, envelope = EXCLUDED.envelope, kid = EXCLUDED.kid, " +
        "size = EXCLUDED.size, at = EXCLUDED.at, moved_version = NULL, moved_head = NULL, moved_length = NULL, moved_payload = NULL",
      [...address, change.version, envelope, header.kid, envelope.length, now],
    );
  } else {
    throw new Error("a put or re-wrap with no envelope to apply");
  }
  await client.query("INSERT INTO api.changes (user_id, cursor, place, op, scope, kind, id, version, at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)", [
    userId,
    cursor,
    place,
    change.op,
    change.scope,
    change.kind,
    change.id,
    change.version,
    now,
  ]);
}

const pageRow = z.strictObject({ id: z.string(), version: z.int(), kid: z.instanceof(Uint8Array).nullable(), size: z.int(), at: z.int() });
type PageRow = z.infer<typeof pageRow>;

interface Address {
  readonly scope: string;
  readonly kind: string;
}

/** A record as an answer carries it (rule 43): its envelope, a deletion, or for your Sylo an envelope withheld. */
function recordAnswer(address: Address, row: PageRow & { readonly envelope?: Uint8Array | null }, withheld = false) {
  const common = { scope: address.scope, kind: address.kind, id: row.id, version: row.version, at: row.at };
  if (withheld) {
    return { ...common, withheld: "epoch_not_granted" };
  }
  return row.envelope == null ? { ...common, deleted: true } : { ...common, envelope: encodeBase64url(row.envelope) };
}

const usedRow = z.strictObject({ reads: z.int(), used: z.int() });

/**
 * Rules 58 and 59 for a page of envelopes your Sylo selected, in the caller's transaction: the root's row held while its budget decides the
 * page and is charged, and a `read` entry naming every envelope served appended, before anything is answered. Answers how many of the page it
 * serves (withheld ones included), which of them it serves, and the root's `used` after.
 */
async function charge(
  client: pg.PoolClient,
  core: Core,
  chain: HeldChain,
  read: { readonly context: RouteContext; readonly intent: GrantedIntent; readonly scope: string; readonly items: readonly LogItem[] },
  epochs: readonly (number | null)[],
): Promise<{ readonly served: readonly boolean[]; readonly used: number } | { readonly answer: Answer }> {
  const { context, intent, scope, items } = read;
  const { rows } = await client.query("SELECT reads, used FROM api.intents WHERE user_id = $1 AND id = $2 FOR UPDATE", [context.user.id, intent.root]);
  const budget = usedRow.parse(rows[0]);
  const decided = authorizeRead({ scopes: linkedScopes(intent.scopes, chain.links(), chain.epochs()), reads: budget.reads, used: budget.used }, scope, epochs);
  if (!decided.ok) {
    return { answer: refusal(decided.code) };
  }
  const served = items.filter((_, index) => decided.served[index] === true);
  if (served.length === 0) {
    return { served: decided.served, used: budget.used };
  }
  const sealed = chain.sealLogEntry({ event: "read", intent: intent.id, items: served }, context.now);
  if (!sealed.ok || context.user.account === null) {
    return { answer: refusal("log_unavailable") };
  }
  await client.query("UPDATE api.intents SET used = $3 WHERE user_id = $1 AND id = $2", [context.user.id, intent.root, decided.used]);
  const user = { id: context.user.id, account: context.user.account };
  await appendEntry(client, core, user, { writer: "backend", envelope: sealed.envelope, key: null, cap: null }, context.now);
  return { served: decided.served, used: decided.used };
}

const recordRow = pageRow.extend({ envelope: z.instanceof(Uint8Array).nullable() });

async function readRecord(db: Queryable, userId: string, address: Address & { readonly id: string }) {
  const { rows } = await db.query("SELECT id, version, kid, size, at, envelope FROM api.records WHERE user_id = $1 AND scope = $2 AND kind = $3 AND id = $4", [
    userId,
    address.scope,
    address.kind,
    address.id,
  ]);
  return rows.length === 0 ? undefined : recordRow.parse(rows[0]);
}

/** `get_record` (rules 44 and 57): the newest version; for your Sylo, under its intent, withheld or served and logged. */
export function getRecord(deps: StoreDeps): RouteHandler {
  return async (context) => {
    const { user, params, intent } = context;
    const address = { scope: String(params.scope), kind: String(params.kind), id: String(params.id) };
    if (intent === undefined) {
      const row = await readRecord(deps.pool, user.id, address);
      return row === undefined ? refusal("record_not_found") : ok({ record: recordAnswer(address, row) });
    }
    if (!named(intent, address.scope)) {
      return refusal("not_in_intent");
    }
    return asUser(deps.pool, user.id, async (client) => {
      const row = await readRecord(client, user.id, address);
      if (row === undefined) {
        return refusal("record_not_found");
      }
      return withChain(deps.chains, client, user.id, async (chain) => {
        const epoch = row.envelope === null ? null : epochOf(chain.epochs(), address.scope, row.kid);
        const item = { scope: address.scope, kind: address.kind, id: row.id, version: row.version };
        // A deletion holds no envelope: nothing to serve or withhold, and nothing counted.
        if (row.envelope === null) {
          return ok({ record: recordAnswer(address, row), used: await rootUsed(client, user.id, intent) });
        }
        const charged = await charge(client, deps.core, chain, { context, intent, scope: address.scope, items: [item] }, [epoch]);
        if ("answer" in charged) {
          return charged.answer;
        }
        return ok({ record: recordAnswer(address, row, charged.served[0] !== true), used: charged.used });
      });
    });
  };
}

async function rootUsed(db: Queryable, userId: string, intent: GrantedIntent): Promise<number> {
  const { rows } = await db.query("SELECT reads, used FROM api.intents WHERE user_id = $1 AND id = $2", [userId, intent.root]);
  return usedRow.parse(rows[0]).used;
}

/** The live records of a scope and kind after `after`, in id order, one more than the page can hold: their sizes, not their envelopes. */
async function candidates(db: Queryable, userId: string, address: Address, after: string | undefined, limit: number): Promise<PageRow[]> {
  const { rows } = await db.query(
    "SELECT id, version, kid, octet_length(envelope)::bigint AS size, at FROM api.records " +
      'WHERE user_id = $1 AND scope = $2 AND kind = $3 AND envelope IS NOT NULL AND ($4::text IS NULL OR id > $4::text COLLATE "C") ORDER BY id LIMIT $5',
    [userId, address.scope, address.kind, after ?? null, limit + 1],
  );
  return rows.map((row: unknown) => pageRow.parse(row));
}

async function envelopesOf(db: Queryable, userId: string, address: Address, ids: readonly string[]): Promise<Map<string, Uint8Array>> {
  if (ids.length === 0) {
    return new Map();
  }
  const { rows } = await db.query("SELECT id, envelope FROM api.records WHERE user_id = $1 AND scope = $2 AND kind = $3 AND id = ANY($4::text[])", [
    userId,
    address.scope,
    address.kind,
    ids,
  ]);
  const parsed = rows.map((row: unknown) => z.strictObject({ id: z.string(), envelope: z.instanceof(Uint8Array) }).parse(row));
  return new Map(parsed.map((row) => [row.id, row.envelope]));
}

// A page holds at least one record, and stops before the envelopes it serves would pass the page's bytes (rule 45).
function bytesPage(rows: readonly PageRow[], limit: number, serves: (row: PageRow) => boolean): PageRow[] {
  const page: PageRow[] = [];
  let total = 0;
  for (const row of rows.slice(0, limit)) {
    const bytes = serves(row) ? row.size : 0;
    if (page.length > 0 && total + bytes > RECORDS_PAGE_BYTES) {
      break;
    }
    total += bytes;
    page.push(row);
  }
  return page;
}

/** `list_records` (rules 45 and 57): a page of the live records of a scope and kind, by id; for your Sylo, each withheld or served and logged. */
export function listRecords(deps: StoreDeps): RouteHandler {
  return async (context) => {
    const { user, params, intent } = context;
    const address = { scope: String(params.scope), kind: String(params.kind) };
    const after = typeof params.after === "string" ? params.after : undefined;
    const limit = typeof params.limit === "number" ? params.limit : 100;
    if (intent === undefined) {
      const rows = await candidates(deps.pool, user.id, address, after, limit);
      const page = bytesPage(rows, limit, () => true);
      const envelopes = await envelopesOf(
        deps.pool,
        user.id,
        address,
        page.map((row) => row.id),
      );
      const records = page.map((row) => recordAnswer(address, { ...row, envelope: envelopes.get(row.id) ?? null }));
      return ok({ records, ...nextOf(page, rows) });
    }
    if (!named(intent, address.scope)) {
      return refusal("not_in_intent");
    }
    return asUser(deps.pool, user.id, (client) =>
      withChain(deps.chains, client, user.id, async (chain) => {
        const entries = chain.epochs();
        const scopes = linkedScopes(intent.scopes, chain.links(), entries);
        const rows = await candidates(client, user.id, address, after, limit);
        const granted = (row: PageRow): boolean => {
          const epoch = epochOf(entries, address.scope, row.kid);
          return scopes.some((pair) => pair.scope === address.scope && pair.epoch === epoch);
        };
        const selected = bytesPage(rows, limit, granted);
        const items = selected.map((row) => ({ scope: address.scope, kind: address.kind, id: row.id, version: row.version }));
        const epochs = selected.map((row) => epochOf(entries, address.scope, row.kid));
        const charged = await charge(client, deps.core, chain, { context, intent, scope: address.scope, items }, epochs);
        if ("answer" in charged) {
          return charged.answer;
        }
        const page = selected.slice(0, charged.served.length);
        const envelopes = await envelopesOf(
          client,
          user.id,
          address,
          page.filter((_, index) => charged.served[index]).map((row) => row.id),
        );
        const records = page.map((row, index) => recordAnswer(address, { ...row, envelope: envelopes.get(row.id) ?? null }, charged.served[index] !== true));
        return ok({ records, ...nextOf(page, rows), used: charged.used });
      }),
    );
  };
}

// `next` is the last id the page holds, exactly when a record after it existed when the page was read.
function nextOf(page: readonly PageRow[], rows: readonly PageRow[]): { readonly next?: string } {
  const last = page.at(-1);
  return last !== undefined && rows.length > page.length ? { next: last.id } : {};
}

const cursorRow = z.strictObject({ cursor: z.int() });
const changeRow = z.strictObject({
  cursor: z.int(),
  op: z.enum(["put", "delete", "rewrap"]),
  scope: z.string(),
  kind: z.string(),
  id: z.string(),
  version: z.int(),
  at: z.int(),
});

/**
 * `get_changes` (rule 46): the changes of the changesets applied after `after`, read whole and in cursor order, never an envelope; for your
 * Sylo only those in scopes its intent names, and for a home account's app only the vault's (rule 161). A page stops before the changes it
 * answers would pass `limit`, unless its first changeset alone holds more, and after reading 1000 changesets. Changes are kept for good here,
 * so only an `after` past the latest cursor is expired.
 */
export function getChanges(deps: StoreDeps): RouteHandler {
  return async ({ caller, user, params, intent }) => {
    const after = typeof params.after === "number" ? params.after : 0;
    const limit = typeof params.limit === "number" ? params.limit : 1000;
    const latestRows = await deps.pool.query("SELECT coalesce(max(cursor), 0)::bigint AS cursor FROM api.changesets WHERE user_id = $1", [user.id]);
    const latest = cursorRow.parse(latestRows.rows[0]).cursor;
    if (after > latest) {
      return refusal("cursor_expired");
    }
    const { rows } = await deps.pool.query(
      "SELECT cursor, op, scope, kind, id, version, at FROM api.changes WHERE user_id = $1 AND cursor > $2 AND cursor <= $3 ORDER BY cursor, place",
      [user.id, after, after + FEED_CHANGESETS],
    );
    // Rule 161, step 4: the rest of a home account's feed is the cloud's records left behind and the computer's deletes of them, which its
    // apps read at the computer. The changesets left out are still read, so `latest` and `next` stay the feed's own.
    const vaultOnly = caller === "app" && (await isHomeAccount(deps, user));
    const shown = rows
      .map((value: unknown) => changeRow.parse(value))
      .filter((change) => (intent === undefined || named(intent, change.scope)) && (!vaultOnly || change.scope === "vault"));
    const { answered, read } = feedPage(shown, { after, latest, limit });
    return ok({ changes: answered.map(changeAnswer), latest, ...(read < latest ? { next: read } : {}) });
  };
}

type FeedChange = z.infer<typeof changeRow>;

// Whole changesets in cursor order (cursors are consecutive), stopping before the changes answered would pass `limit` unless the first alone
// does, and after 1000 changesets. Answers the changes and the cursor of the last changeset read.
function feedPage(shown: readonly FeedChange[], page: { readonly after: number; readonly latest: number; readonly limit: number }) {
  const byCursor = Map.groupBy(shown, (change) => change.cursor);
  const answered: FeedChange[] = [];
  let read = page.after;
  for (let cursor = page.after + 1; cursor <= Math.min(page.latest, page.after + FEED_CHANGESETS); cursor++) {
    const changes = byCursor.get(cursor) ?? [];
    if (answered.length > 0 && answered.length + changes.length > page.limit) {
      break;
    }
    answered.push(...changes);
    read = cursor;
  }
  return { answered, read };
}

function changeAnswer(change: FeedChange): Record<string, unknown> {
  const { cursor, scope, kind, id, version, at } = change;
  const common = { cursor, scope, kind, id, version, at };
  if (change.op === "delete") {
    return { ...common, deleted: true };
  }
  return change.op === "rewrap" ? { ...common, rewrapped: true } : common;
}

const epochRow = z.strictObject({ kid: z.instanceof(Uint8Array), records: z.int(), blobs: z.int() });

/**
 * `get_epochs` (rule 54): for every key id a record's newest envelope or a blob is sealed to, the counts, and the epoch the newest head names.
 * For a home account only what the backend holds of it counts, its vault and its packages, their files each under its own key id: the rest is
 * the computer's to count (rule 161).
 */
export function getEpochs(deps: StoreDeps): RouteHandler {
  return async ({ user }) => {
    const { entries, home } = await withChain(deps.chains, deps.pool, user.id, (chain) => ({ entries: chain.epochs(), home: chain.home() !== null }));
    const { rows } = await deps.pool.query(
      "SELECT kid, sum(records)::bigint AS records, sum(blobs)::bigint AS blobs FROM (" +
        "SELECT kid, 1 AS records, 0 AS blobs FROM api.records WHERE user_id = $1 AND kid IS NOT NULL AND (NOT $2 OR scope = 'vault') " +
        "UNION ALL SELECT kid, 0 AS records, 1 AS blobs FROM api.blobs WHERE user_id = $1 AND kid IS NOT NULL AND (NOT $2 OR id ~ $3)) AS sealed " +
        "GROUP BY kid ORDER BY kid",
      [user.id, home, PACKAGE_ID],
    );
    const epochs = rows.map((row: unknown) => {
      const { kid, records, blobs } = epochRow.parse(row);
      const entry = entryOf(entries, kid);
      return { kid: encodeBase64url(kid), records, blobs, ...(entry === undefined ? {} : { scope: entry.scope, epoch: entry.epoch }) };
    });
    return ok({ epochs });
  };
}
