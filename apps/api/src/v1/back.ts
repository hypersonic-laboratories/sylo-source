// Putting back what a move to a computer took (docs/specs/backend-api/v1.md, rule 172). After a move in, the computer deleted the backend's
// copies of the person's Sylo (rule 166), which leaves each record's newest version a deletion and each blob a tombstone that no ordinary write
// reverses (rules 38 and 49). When the Sylo comes back to the cloud, your Sylo puts back what the computer's store held through these two
// routes: a record at the version its envelope's own context names, a blob under its own id, each sealed to any epoch the newest head lists for
// its scope. The backend takes one only where it holds nothing of it, or where the move's own deletion stands (its moved marks), and at the
// deleted version only the same content, perhaps re-wrapped: so no version ever holds two contents, and nothing the person or your Sylo deleted
// comes back. What it writes is what the account's packages held, so it isn't held to the quota.
import { createHash, randomBytes } from "node:crypto";
import { isPackageId, SCOPE } from "@sylo/protocol/api/routes";
import { checkEnvelope, checkRewrap, type Header, sameValue, type WritableEpoch } from "@sylo/protocol/api/rules";
import type pg from "pg";
import * as z from "zod";
import { type BlobStore, putNewObject, volumeOf } from "../blob-store.ts";
import type { Core, EpochEntry, HeldChain, LogItem } from "../core.ts";
import { type Answer, ok, refusal, type Spool } from "./answers.ts";
import type { GrantedIntent } from "./intents.ts";
import type { RouteContext, RouteHandler } from "./pipeline.ts";
import type { StoreDeps } from "./records.ts";
import { asUser, withChain } from "./transaction.ts";
import { appendWriteEntry, writeEntry } from "./unlock-log.ts";

export interface BackDeps extends StoreDeps {
  readonly store: BlobStore;
}

/** One record put back, as `post_back_records` takes it. */
interface BackRecord {
  readonly scope: string;
  readonly kind: string;
  readonly id: string;
  readonly envelope: Uint8Array;
}

const recordRow = z.strictObject({
  version: z.int(),
  envelope: z.instanceof(Uint8Array).nullable(),
  moved_version: z.int().nullable(),
  moved_head: z.instanceof(Uint8Array).nullable(),
  moved_length: z.int().nullable(),
  moved_payload: z.instanceof(Uint8Array).nullable(),
});

const blobRow = z.strictObject({
  scope: z.string(),
  digest: z.instanceof(Uint8Array),
  first_size: z.int(),
  first_at: z.int(),
  object: z.string().nullable(),
  moved_head: z.instanceof(Uint8Array).nullable(),
  moved_length: z.int().nullable(),
  moved_payload: z.instanceof(Uint8Array).nullable(),
});

const sumRow = z.strictObject({ total: z.int() });

/** Every epoch the newest head lists for `scope`, writable or not: a put-back brings an envelope back as the computer kept it (rule 172.1). */
function listedOf(entries: readonly EpochEntry[], scope: string): WritableEpoch[] {
  return entries.filter((entry) => entry.scope === scope).map(({ kid, epoch, kem }) => ({ kid, epoch, kem }));
}

function named(intent: GrantedIntent | undefined, scope: string): boolean {
  return scope !== "vault" && intent !== undefined && intent.scopes.some((pair) => pair.scope === scope);
}

/**
 * Whether `header` and `payload` are the content the moved marks kept: the same header but for the members a re-wrap changes (`kem`, `kid`,
 * `enc` and `wrap`), sealed to an epoch the head lists, and the same payload by its SHA-256.
 */
function sameContent(
  core: Core,
  marks: { readonly head: Uint8Array; readonly length: number; readonly payload: Uint8Array },
  header: Header,
  payload: Uint8Array,
  listed: readonly WritableEpoch[],
): boolean {
  const kept = core.decodeEnvelope(marks.head, marks.length);
  if (!kept.ok || !sameValue(marks.payload, payload)) {
    return false;
  }
  return checkRewrap(kept.header, header, null, listed).ok;
}

function payloadDigest(envelope: Uint8Array, headerLength: number): Uint8Array {
  return new Uint8Array(createHash("sha256").update(envelope.subarray(headerLength)).digest());
}

/** A record refused by rule 172: its code, and for a `version_conflict` the record's newest version, the move's deletion (from 1.48). */
interface BackRefusal {
  readonly code: string;
  readonly version?: number;
}

/** Rule 172's step 2 for one record, in the caller's transaction: why it was refused, or the version it was written at. */
async function putBackRecord(
  client: pg.PoolClient,
  core: Core,
  entries: readonly EpochEntry[],
  at: { readonly userId: string; readonly cursor: number; readonly place: number; readonly now: number },
  record: BackRecord,
): Promise<BackRefusal | number> {
  const decoded = core.decodeEnvelope(record.envelope, record.envelope.length);
  if (!decoded.ok) {
    return { code: "invalid_envelope" };
  }
  const ctx = decoded.header.ctx as { readonly version?: unknown } | null;
  const version = typeof ctx?.version === "number" && Number.isSafeInteger(ctx.version) && ctx.version >= 1 ? ctx.version : undefined;
  if (version === undefined) {
    return { code: "wrong_context" };
  }
  const listed = listedOf(entries, record.scope);
  const checked = checkEnvelope(decoded.header, { use: "record", scope: record.scope, kind: record.kind, id: record.id, version }, listed);
  if (!checked.ok) {
    return { code: checked.code };
  }
  const address = [at.userId, record.scope, record.kind, record.id];
  const { rows } = await client.query(
    "SELECT version, envelope, moved_version, moved_head, moved_length, moved_payload FROM api.records " +
      "WHERE user_id = $1 AND scope = $2 AND kind = $3 AND id = $4 FOR UPDATE",
    address,
  );
  const row = rows.length === 0 ? undefined : recordRow.parse(rows[0]);
  if (row !== undefined) {
    if (row.envelope !== null || row.moved_version === null || row.moved_head === null || row.moved_length === null || row.moved_payload === null) {
      return { code: "not_moved" };
    }
    // At or past the deletion's own version nothing held content; at the deleted version only that content comes back.
    const marks = { head: row.moved_head, length: row.moved_length, payload: row.moved_payload };
    const same = version === row.moved_version && sameContent(core, marks, decoded.header, payloadDigest(record.envelope, decoded.headerLength), listed);
    if (version < row.version && !same) {
      // The deletion's version, which the computer never saw: your Sylo seals the content again after it (the client protocol, rule 996).
      return { code: "version_conflict", version: row.version };
    }
  }
  await client.query(
    "INSERT INTO api.records (user_id, scope, kind, id, version, envelope, kid, size, at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) " +
      "ON CONFLICT (user_id, scope, kind, id) DO UPDATE SET version = EXCLUDED.version, envelope = EXCLUDED.envelope, kid = EXCLUDED.kid, " +
      "size = EXCLUDED.size, at = EXCLUDED.at, moved_version = NULL, moved_head = NULL, moved_length = NULL, moved_payload = NULL",
    [...address, version, record.envelope, decoded.header.kid, record.envelope.length, at.now],
  );
  await client.query("INSERT INTO api.changes (user_id, cursor, place, op, scope, kind, id, version, at) VALUES ($1, $2, $3, 'put', $4, $5, $6, $7, $8)", [
    at.userId,
    at.cursor,
    at.place,
    record.scope,
    record.kind,
    record.id,
    version,
    at.now,
  ]);
  return version;
}

// One `write` entry for a request's put-back (rule 172), as your Sylo's writes are logged; a log the backend can't seal leaves it unlogged.
async function logBack(client: pg.PoolClient, deps: StoreDeps, chain: HeldChain, context: RouteContext, items: LogItem[]): Promise<void> {
  const { user, intent, now } = context;
  if (items.length === 0 || intent === undefined || user.account === null) {
    return;
  }
  const entry = writeEntry(chain, { event: "write", intent: intent.id, items }, now);
  if (entry !== null) {
    await appendWriteEntry(client, deps.core, { id: user.id, account: user.account }, entry, now);
  }
}

/** Puts each record back, in order, at the changeset `cursor`: the items a `write` entry names, and each refused one's place and code. */
async function putBackAll(
  client: pg.PoolClient,
  core: Core,
  entries: readonly EpochEntry[],
  at: { readonly userId: string; readonly cursor: number; readonly now: number },
  records: readonly BackRecord[],
): Promise<{ readonly items: LogItem[]; readonly refused: ({ index: number } & BackRefusal)[] }> {
  const items: LogItem[] = [];
  const refused: ({ index: number } & BackRefusal)[] = [];
  for (const [index, record] of records.entries()) {
    const put = await putBackRecord(client, core, entries, { ...at, place: items.length }, record);
    if (typeof put === "number") {
      items.push({ scope: record.scope, kind: record.kind, id: record.id, version: put });
    } else {
      refused.push({ index, ...put });
    }
  }
  return { items, refused };
}

/**
 * `post_back_records` (rule 172): each record checked and written on its own, in one transaction and one changeset of the change feed, the
 * refused ones named by their place and code, and a version conflict by the version it is below.
 */
export function postBackRecords(deps: StoreDeps): RouteHandler {
  return (context) =>
    asUser(deps.pool, context.user.id, (client) =>
      withChain(deps.chains, client, context.user.id, async (chain): Promise<Answer> => {
        const { user, intent, now } = context;
        const { records } = context.body as { readonly records: readonly BackRecord[] };
        if (records.some((record) => !named(intent, record.scope))) {
          return refusal("not_in_intent");
        }
        const { rows } = await client.query("SELECT coalesce(max(cursor), 0)::bigint AS total FROM api.changesets WHERE user_id = $1", [user.id]);
        const cursor = sumRow.parse(rows[0]).total + 1;
        // The changeset first, as the change feed's rows name it; one that put nothing back is taken out again.
        const changesetId = randomBytes(16);
        await client.query("INSERT INTO api.changesets (user_id, id, cursor, body, at) VALUES ($1, $2, $3, $4, $5)", [
          user.id,
          changesetId,
          cursor,
          context.digest,
          now,
        ]);
        const { items, refused } = await putBackAll(client, deps.core, chain.epochs(), { userId: user.id, cursor, now }, records);
        if (items.length === 0) {
          await client.query("DELETE FROM api.changesets WHERE user_id = $1 AND id = $2", [user.id, changesetId]);
        }
        await logBack(client, deps, chain, context, items);
        return ok({ taken: items.length, refused });
      }),
    );
}

// The upload's payload digest, its bytes after the header, read as they stream.
async function streamedPayload(upload: Spool, headerLength: number): Promise<Uint8Array> {
  const hash = createHash("sha256");
  let skipped = 0;
  for await (const chunk of upload.stream()) {
    const bytes = Buffer.from(chunk as Uint8Array);
    const skip = Math.min(bytes.length, headerLength - skipped);
    skipped += skip;
    hash.update(bytes.subarray(skip));
  }
  return new Uint8Array(hash.digest());
}

/** A blob put back, checked with no row read yet: its scope, its header and the epochs it may be sealed to; or the refusal. */
type BackBlob =
  | { readonly scope: string; readonly header: Header; readonly headerLength: number; readonly listed: WritableEpoch[] }
  | { readonly answer: Answer };

// Rule 172's step 1 for a blob: never a package's id, an envelope of a scope's blob context for this id, sealed to an epoch the head lists, in the intent.
function checkBackBlob(core: Core, chain: HeldChain, context: RouteContext, id: string, upload: Spool): BackBlob {
  if (isPackageId(id)) {
    return { answer: refusal("wrong_context") };
  }
  const decoded = core.decodeEnvelope(upload.head, upload.length);
  if (!decoded.ok) {
    return { answer: refusal("invalid_envelope", decoded.code) };
  }
  const ctx = decoded.header.ctx as { readonly scope?: unknown } | null;
  const scope = typeof ctx?.scope === "string" && SCOPE.test(ctx.scope) ? ctx.scope : undefined;
  if (scope === undefined) {
    return { answer: refusal("wrong_context") };
  }
  const listed = listedOf(chain.epochs(), scope);
  const checked = checkEnvelope(decoded.header, { use: "blob", scope, id }, listed);
  if (!checked.ok) {
    return { answer: refusal(checked.code) };
  }
  return named(context.intent, scope) ? { scope, header: decoded.header, headerLength: decoded.headerLength, listed } : { answer: refusal("not_in_intent") };
}

// Rule 172's step 3 against the row: none takes it; a stored blob of these bytes is answered as stored; a tombstone with moved marks takes its own
// content alone; anything else is `blob_exists`. Undefined when the blob is to be stored.
async function blobBlocked(
  core: Core,
  row: z.infer<typeof blobRow> | undefined,
  given: { readonly id: string; readonly digest: Uint8Array; readonly upload: Spool; readonly blob: Exclude<BackBlob, { readonly answer: Answer }> },
): Promise<Answer | undefined> {
  if (row === undefined) {
    return undefined;
  }
  if (row.object !== null) {
    return Buffer.from(row.digest).equals(given.digest)
      ? ok({ id: given.id, scope: row.scope, size: row.first_size, at: row.first_at })
      : refusal("blob_exists");
  }
  if (row.moved_head === null || row.moved_length === null || row.moved_payload === null) {
    return refusal("blob_exists");
  }
  const marks = { head: row.moved_head, length: row.moved_length, payload: row.moved_payload };
  const payload = await streamedPayload(given.upload, given.blob.headerLength);
  return sameContent(core, marks, given.blob.header, payload, given.blob.listed) ? undefined : refusal("blob_exists");
}

// Stores a blob put back: its bytes in the bucket, then its row over a tombstone or none, its moved marks gone.
async function storeBack(
  client: pg.PoolClient,
  store: BlobStore,
  given: {
    readonly userId: string;
    readonly id: string;
    readonly digest: Uint8Array;
    readonly upload: Spool;
    readonly now: number;
    readonly blob: Exclude<BackBlob, { readonly answer: Answer }>;
  },
): Promise<void> {
  const { userId, id, digest, upload, now, blob } = given;
  const object = await putNewObject(store, userId, upload, digest);
  await client.query(
    "INSERT INTO api.blobs (user_id, id, scope, digest, first_size, first_at, payload, header, kid, object, payload_start, at, volume) " +
      "VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $6, $12) " +
      "ON CONFLICT (user_id, id) DO UPDATE SET digest = $4, first_size = $5, first_at = $6, payload = $7, header = $8, kid = $9, object = $10, " +
      "payload_start = $11, at = $6, volume = $12, deleted_by = NULL, moved_head = NULL, moved_length = NULL, moved_payload = NULL WHERE api.blobs.object IS NULL",
    [
      userId,
      id,
      blob.scope,
      digest,
      upload.length,
      now,
      upload.length - blob.headerLength,
      upload.head.subarray(0, blob.headerLength),
      blob.header.kid,
      object,
      blob.headerLength,
      volumeOf(store),
    ],
  );
}

/**
 * `put_back_blob` (rule 172): a blob of a scope, never a package's, under its own id. A tombstone the move left takes only the content it
 * deleted, perhaps re-wrapped; no row at all takes the blob as new; anything else is `blob_exists`, but a stored blob of these very bytes,
 * answered as stored.
 */
export function putBackBlob(deps: BackDeps): RouteHandler {
  return (context) =>
    asUser(deps.pool, context.user.id, (client) => withChain(deps.chains, client, context.user.id, (chain) => putBack(deps, client, chain, context)));
}

async function putBack(deps: BackDeps, client: pg.PoolClient, chain: HeldChain, context: RouteContext): Promise<Answer> {
  const { user, upload, digest, now } = context;
  const id = String(context.params.id);
  if (upload === undefined) {
    throw new Error("a blob upload with no bytes spooled");
  }
  const blob = checkBackBlob(deps.core, chain, context, id, upload);
  if ("answer" in blob) {
    return blob.answer;
  }
  const { rows } = await client.query(
    "SELECT scope, digest, first_size, first_at, object, moved_head, moved_length, moved_payload FROM api.blobs WHERE user_id = $1 AND id = $2 FOR UPDATE",
    [user.id, id],
  );
  const blocked = await blobBlocked(deps.core, rows.length === 0 ? undefined : blobRow.parse(rows[0]), { id, digest, upload, blob });
  if (blocked !== undefined) {
    return blocked;
  }
  await storeBack(client, deps.store, { userId: user.id, id, digest, upload, now, blob });
  await logBack(client, deps, chain, context, [{ scope: blob.scope, blob: id }]);
  return ok({ id, scope: blob.scope, size: upload.length, at: now });
}
