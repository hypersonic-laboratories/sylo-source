// Blobs (docs/specs/backend-api/v1.md, rules 47 to 52, 60, 63 and 162): envelopes of up to 64 MiB, written once under an id the writer makes and
// changed only by re-wraps. The bytes first uploaded go to the bucket, checked there against the SHA-256 taken as they streamed in; the
// database keeps the header as it stands now, so a re-wrap changes a row and never moves the bytes. A delete leaves a tombstone for good, so
// the id is never written again. Your Sylo's reads are budgeted and logged like records', and its deletes and re-wraps are logged. A package's
// parts, manifest and file list, a whole Sylo's storage sealed by a computer or by the cloud's export of a move, are blobs too, checked with no
// key, as are the files its list names: each a blob of the computer's store, kept once under its SHA-256 for every package that lists it, and
// written again over its tombstone, since its id can only ever name those bytes. `list_packages` lists them all, so a computer finds what to
// delete.
import { createHash } from "node:crypto";
import { Readable } from "node:stream";
import { boxPiece, isPackageId, type PackageBlob, packageBlob, packageFile, SCOPE } from "@sylo/protocol/api/routes";
import { authorizeBlobRead, checkEnvelope, checkRewrap, type Header, linkedScopes, sameValue } from "@sylo/protocol/api/rules";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import type pg from "pg";
import * as z from "zod";
import { type BlobStore, putNewObject, volumeOf } from "../blob-store.ts";
import { HEADER_MAX, type HeldChain } from "../core.ts";
import { ApiError, errFields } from "../errors.ts";
import type { Logger } from "../log.ts";
import { type Answer, ok, refusal, type Spool } from "./answers.ts";
import type { StoredChain } from "./chains.ts";
import { epochOf, rotatedOf, writableOf } from "./epochs.ts";
import type { GrantedIntent } from "./intents.ts";
import type { RouteContext, RouteHandler } from "./pipeline.ts";
import type { StoreDeps } from "./records.ts";
import { asUser, withChain } from "./transaction.ts";
import { appendEntry, appendWriteEntry, writeEntry } from "./unlock-log.ts";
import { quotaLeft, storageUsed } from "./usage.ts";

export interface BlobDeps extends StoreDeps {
  readonly store: BlobStore;
  readonly log: Logger;
  readonly report: (error: unknown) => void;
}

type Queryable = Pick<pg.Pool, "query">;

const blobRow = z.strictObject({
  scope: z.string(),
  digest: z.instanceof(Uint8Array),
  first_size: z.int(),
  first_at: z.int(),
  payload: z.int(),
  header: z.instanceof(Uint8Array).nullable(),
  kid: z.instanceof(Uint8Array).nullable(),
  object: z.string().nullable(),
  payload_start: z.int(),
  volume: z.string(),
});
type BlobRow = z.infer<typeof blobRow>;

/** A blob stored now: one whose object is there, with its header and key id but for a package's manifest or file list, which are no envelopes. */
type Stored = BlobRow & { readonly object: string };
/** A stored envelope: every stored blob but a manifest or a file list. */
type Sealed = Stored & { readonly header: Uint8Array; readonly kid: Uint8Array };

/** The most bytes a package's part holds (rule 162), its manifest (crypto objects spec, rule 49), its file list and a file (rule 286). */
export const PART_MAX = 33_554_432;
const MANIFEST_MAX = 65_536;
const FILE_LIST_MAX = 33_554_432;
const FILE_MAX = 67_108_864;
/** The scope a package's parts are sealed to (crypto objects spec, rule 282), under which the backend stores a package's blobs. */
const PACKAGE_SCOPE = "core";

async function blobOf(db: Queryable, userId: string, id: string): Promise<BlobRow | undefined> {
  const { rows } = await db.query(
    "SELECT scope, digest, first_size, first_at, payload, header, kid, object, payload_start, volume FROM api.blobs WHERE user_id = $1 AND id = $2",
    [userId, id],
  );
  return rows.length === 0 ? undefined : blobRow.parse(rows[0]);
}

/** A blob whose object is on a volume this backend does not hold: nothing to read it from. Content-free, as every error here. */
class VolumeNotHeld extends ApiError<"volume.not_held"> {
  constructor() {
    super("volume.not_held", "a blob's object is on a volume this backend does not hold");
  }
}

/**
 * The store that holds a blob's object, by its row's `volume` (the Drive spec, section 2.2). The backend holds one volume, its own bucket, which every
 * blob is on today; a blob on any other is never read from this one by another's name.
 */
function holding(deps: BlobDeps, blob: Pick<BlobRow, "volume">): BlobStore {
  if (blob.volume !== volumeOf(deps.store)) {
    throw new VolumeNotHeld();
  }
  return deps.store;
}

function stored(row: BlobRow | undefined): Stored | undefined {
  return row !== undefined && row.object !== null ? (row as Stored) : undefined;
}

function asEnvelope(blob: Stored | undefined): Sealed | undefined {
  return blob !== undefined && blob.header !== null && blob.kid !== null ? (blob as Sealed) : undefined;
}

function named(intent: GrantedIntent | undefined, scope: string): boolean {
  return scope !== "vault" && intent !== undefined && intent.scopes.some((pair) => pair.scope === scope);
}

function blobAnswer(id: string, scope: string, size: number, at: number): Answer {
  return ok({ id, scope, size, at });
}

/**
 * `put_blob` (rule 49): an id already used answers as its first upload did, with the same bytes, or is refused; then the envelope's header,
 * its scope as its own context names it, your Sylo's intent, and the quota. The bytes go to the bucket under a name the backend makes, then the
 * row, in the transaction holding the user's row: a failure after the bucket leaves only an object no row names.
 */
export function putBlob(deps: BlobDeps): RouteHandler {
  return (context) =>
    asUser(deps.pool, context.user.id, async (client) => {
      const { user, upload, digest, now } = context;
      const id = String(context.params.id);
      if (upload === undefined) {
        throw new Error("a blob upload with no bytes spooled");
      }
      const existing = await blobOf(client, user.id, id);
      if (existing !== undefined && !refilled(id, existing)) {
        return Buffer.from(existing.digest).equals(digest) ? blobAnswer(id, existing.scope, existing.first_size, existing.first_at) : refusal("blob_exists");
      }
      const checked = await checkNew(deps, client, context, { id, upload });
      if ("answer" in checked) {
        return checked.answer;
      }
      const { scope, kid, headerLength } = checked;
      const object = await putNewObject(deps.store, user.id, upload, digest);
      const header = headerOf(upload, kid, headerLength);
      // Only a file's tombstone is ever replaced here, by the same bytes: its delete's key stays applied (rule 52, step 1).
      await client.query(
        "INSERT INTO api.blobs (user_id, id, scope, digest, first_size, first_at, payload, header, kid, object, payload_start, at, volume) " +
          "VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $6, $12) " +
          "ON CONFLICT (user_id, id) DO UPDATE SET first_at = $6, payload = $7, header = $8, kid = $9, object = $10, payload_start = $11, at = $6, " +
          "volume = $12, deleted_by = NULL WHERE api.blobs.object IS NULL",
        [user.id, id, scope, digest, upload.length, now, upload.length - headerLength, header, kid, object, headerLength, volumeOf(deps.store)],
      );
      return blobAnswer(id, scope, upload.length, now);
    });
}

/**
 * Whether an upload under a stored id goes on to be checked and stored: only a package file's over its tombstone. Its id names its bytes, so
 * a computer that deleted it once no package listed it, or turned its backups off and on again, uploads it again (the home spec, rules 45 and
 * 46); answered from the tombstone, as any other blob's same bytes are, the package listing it would have lost it.
 */
function refilled(id: string, existing: BlobRow): boolean {
  return existing.object === null && (packageFile(id) !== undefined || boxPiece(id) !== undefined);
}

// Rule 49's steps 2 to 4 for an envelope, or rule 162's for a package's blob or file, by the form of its id.
function checkNew(deps: BlobDeps, client: pg.PoolClient, context: RouteContext, given: { readonly id: string; readonly upload: Spool }): Promise<Checked> {
  const pkg = packageIdOf(given.id);
  return pkg === undefined ? checkUpload(deps, client, context, given) : checkPackage(deps, client, context, { pkg, upload: given.upload });
}

/** The header a row keeps: an envelope's or a part's first bytes, and none for a manifest or a file list, which name no key. */
function headerOf(upload: Spool, kid: Uint8Array | null, headerLength: number): Uint8Array | null {
  return kid === null ? null : upload.head.subarray(0, headerLength);
}

/** What an upload's checks give its row: the scope it is stored under, the key id its header names (none for a manifest or a list) and its length. */
type Checked = { readonly scope: string; readonly kid: Uint8Array | null; readonly headerLength: number } | { readonly answer: Answer };

// Rule 49's steps 2 to 4: the header as rule 35 says, its scope the one its own context names, then your Sylo's intent, then the quota.
async function checkUpload(
  deps: BlobDeps,
  client: pg.PoolClient,
  context: RouteContext,
  given: { readonly id: string; readonly upload: Spool },
): Promise<Checked> {
  const { user, caller, intent, now } = context;
  const { id, upload } = given;
  const decoded = deps.core.decodeEnvelope(upload.head, upload.length);
  if (!decoded.ok) {
    return { answer: refusal("invalid_envelope", decoded.code) };
  }
  const { header, headerLength } = decoded;
  const scope = scopeOf(header);
  if (scope === undefined) {
    return { answer: refusal("wrong_context") };
  }
  const writable = await withChain(deps.chains, client, user.id, (chain) => writableOf(chain.epochs(), scope, now, rotatedOf(chain)));
  const checked = checkEnvelope(header, { use: "blob", scope, id }, writable);
  if (!checked.ok) {
    return { answer: refusal(checked.code) };
  }
  if (caller === "service" && !named(intent, scope)) {
    return { answer: refusal("not_in_intent") };
  }
  if (upload.length > quotaLeft(await storageUsed(client, user.id, deps.testLimits))) {
    return { answer: refusal("quota_exceeded") };
  }
  return { scope, kid: header.kid, headerLength };
}

/** A package's blob by its id: a part, its manifest or its file list; a file, by the SHA-256 its id names; or a box piece (rule 173). */
type PackageId = PackageBlob | { readonly file: Uint8Array } | { readonly box: true };

function packageIdOf(id: string): PackageId | undefined {
  const file = packageFile(id);
  if (file !== undefined) {
    return { file: file.hash };
  }
  return packageBlob(id) ?? (boxPiece(id) === undefined ? undefined : { box: true });
}

/**
 * Rule 162's checks of a package's blob, in place of rule 49's step 2, then its steps 3 and 4. A part: its header read with no key, its context
 * this account's, this package's and this part's, and at most 32 MiB. A manifest: a `home-manifest` for this account and package, signed by
 * the key its writer must use, which the importer verifies. A file list: one rule 286 reads with no key, at most 32 MiB. A file: an envelope
 * whose header reads with no key, a blob's, whose bytes hash to its id. Packages are written by a host request, and by your Sylo's export of a
 * move under an intent naming `core`; an app reads and deletes them and writes none.
 */
async function checkPackage(
  deps: BlobDeps,
  client: pg.PoolClient,
  context: RouteContext,
  given: { readonly pkg: PackageId; readonly upload: Spool },
): Promise<Checked> {
  const { user, caller, intent } = context;
  // A box piece comes only from the computer that took the box's saved home in (rule 173).
  if (caller === "app" || (caller !== "host" && "box" in given.pkg)) {
    return { answer: refusal("caller_not_allowed") };
  }
  const read = await checkPackageBlob(deps, client, context, given);
  if ("answer" in read) {
    return read;
  }
  if (caller === "service" && !named(intent, PACKAGE_SCOPE)) {
    return { answer: refusal("not_in_intent") };
  }
  if (given.upload.length > quotaLeft(await storageUsed(client, user.id, deps.testLimits))) {
    return { answer: refusal("quota_exceeded") };
  }
  return read;
}

function checkPackageBlob(deps: BlobDeps, client: pg.PoolClient, context: RouteContext, given: { readonly pkg: PackageId; readonly upload: Spool }) {
  const { pkg, upload } = given;
  if ("box" in pkg) {
    // A box piece is the box's own sealed bytes, which no key here reads: only its size is checked (rule 173).
    return upload.length > PART_MAX ? { answer: refusal("too_large") } : { scope: PACKAGE_SCOPE, kid: null, headerLength: 0 };
  }
  if ("file" in pkg) {
    return checkFile(deps, context, { hash: pkg.file, upload });
  }
  if (pkg.part === "manifest") {
    return checkManifest(deps, client, context, { pkg, upload });
  }
  return pkg.part === "list" ? checkFileList(deps, upload) : checkPart(deps, context.user.account ?? new Uint8Array(), pkg, upload);
}

function checkPart(deps: BlobDeps, account: Uint8Array, pkg: PackageBlob, upload: Spool): Checked {
  const decoded = deps.core.decodePart(upload.head, upload.length);
  if (!decoded.ok) {
    return { answer: refusal("invalid_envelope", decoded.code) };
  }
  const expected = { use: "package", scope: PACKAGE_SCOPE, account, package: pkg.package, part: pkg.part };
  if (!sameValue(decoded.ctx as Parameters<typeof sameValue>[0], expected)) {
    return { answer: refusal("wrong_context") };
  }
  if (upload.length > PART_MAX) {
    return { answer: refusal("too_large") };
  }
  return { scope: PACKAGE_SCOPE, kid: decoded.kid, headerLength: decoded.headerLength };
}

// A file list is no envelope and names no key: it is stored whole and served from its first byte, as a manifest is. One past 32 MiB is refused
// before its bytes are read, as no reader would take it.
async function checkFileList(deps: BlobDeps, upload: Spool): Promise<Checked> {
  if (upload.length > FILE_LIST_MAX) {
    return { answer: refusal("too_large") };
  }
  const read = deps.core.readPackageFileList(await spooled(upload));
  return read.ok ? { scope: PACKAGE_SCOPE, kid: null, headerLength: 0 } : { answer: refusal("invalid_envelope", read.code) };
}

// A file is a blob of the computer's store as it took it, sealed to its own scope's key, perhaps an epoch the head has since dropped (rule
// 162): only its header's form and kind are checked, and its bytes against the hash its id names. It is kept under `core` with the package's
// other blobs, so they are read and deleted alike, its own key id with it.
function checkFile(deps: BlobDeps, context: RouteContext, given: { readonly hash: Uint8Array; readonly upload: Spool }): Checked {
  const { hash, upload } = given;
  const decoded = deps.core.decodeEnvelope(upload.head, upload.length);
  if (!decoded.ok) {
    return { answer: refusal("invalid_envelope", decoded.code) };
  }
  const ctx = decoded.header.ctx as { readonly use?: unknown } | null;
  if (ctx?.use !== "blob" || !sameValue(context.digest, hash)) {
    return { answer: refusal("wrong_context") };
  }
  if (upload.length > FILE_MAX) {
    return { answer: refusal("too_large") };
  }
  return { scope: PACKAGE_SCOPE, kid: decoded.header.kid, headerLength: decoded.headerLength };
}

// A manifest's signer, as the backend checks it and leaves its signature to the importer: a host's, the home device's background key; your
// Sylo's, the signing key of the activation its request came from.
async function checkManifest(
  deps: BlobDeps,
  client: pg.PoolClient,
  context: RouteContext,
  given: { readonly pkg: PackageBlob; readonly upload: Spool },
): Promise<Checked> {
  const { user } = context;
  const bytes = given.upload.length > MANIFEST_MAX ? undefined : await spooled(given.upload);
  const decoded = bytes === undefined ? ({ ok: false, code: "too_large" } as const) : deps.core.decodeManifest(bytes);
  if (!decoded.ok) {
    return { answer: refusal("invalid_envelope", decoded.code) };
  }
  if (!sameValue(decoded.account, user.account ?? new Uint8Array()) || !sameValue(decoded.package, given.pkg.package)) {
    return { answer: refusal("wrong_context") };
  }
  const signer = await manifestSigner(deps, client, context);
  if (signer === null || !sameValue(decoded.by, signer)) {
    return { answer: refusal("invalid_envelope", "unknown_key") };
  }
  return { scope: PACKAGE_SCOPE, kid: null, headerLength: 0 };
}

// The key id a manifest's writer signs it with: a host's, the home device's background key, or a computer the newest head left its own (rule 162,
// from 1.49); your Sylo's, its activation's signing key.
function manifestSigner(deps: BlobDeps, client: pg.PoolClient, context: RouteContext): Promise<Uint8Array | null> | Uint8Array | null {
  if (context.caller === "host") {
    const left = context.host?.left === true ? context.host.device : undefined;
    return withChain(deps.chains, client, context.user.id, (chain) => (left === undefined ? chain.homeKey() : chain.backgroundKey(left)));
  }
  return context.intent === undefined ? null : deps.core.activationSigner(context.intent.activation);
}

// An upload's bytes in memory: only a manifest's, at most 64 KiB, and a file list's, at most 32 MiB.
async function spooled(upload: Spool): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  for await (const chunk of upload.stream()) {
    chunks.push(Buffer.from(chunk as Uint8Array));
  }
  return new Uint8Array(Buffer.concat(chunks));
}

/** The scope a blob's own context names, when it names one of rule 30's scope texts. */
function scopeOf(header: Header): string | undefined {
  const ctx = header.ctx as { readonly scope?: unknown } | null;
  return typeof ctx?.scope === "string" && SCOPE.test(ctx.scope) ? ctx.scope : undefined;
}

/** A stored blob's bytes as an answer: its header as it stands, then the bytes first uploaded from where their header ended; a manifest or list whole. */
function bytesOf(deps: BlobDeps, blob: Stored, headers: Readonly<Record<string, string>>): Answer {
  const { header, object, payload_start: start } = blob;
  const open = async (): Promise<Readable> => {
    try {
      const rest = await holding(deps, blob).get(object, start);
      return Readable.from(
        (async function* () {
          if (header !== null) {
            yield Buffer.from(header);
          }
          yield* rest;
        })(),
        { objectMode: false },
      );
    } catch (error) {
      deps.log.event("request.failed", errFields(error));
      deps.report(error);
      throw error;
    }
  };
  return { status: 200, body: {}, bytes: { length: (header?.length ?? 0) + blob.payload, headers, open } };
}

/**
 * `get_blob` (rules 50 and 60): the envelope's bytes. For your Sylo, under its intent: no such blob, then its scope, then its epoch, then the
 * budget, and the read logged before the answer is written.
 */
export function getBlob(deps: BlobDeps): RouteHandler {
  return async (context) => {
    const { user, intent } = context;
    const id = String(context.params.id);
    if (intent === undefined) {
      const blob = stored(await blobOf(deps.pool, user.id, id));
      if (blob === undefined) {
        return refusal("blob_not_found");
      }
      // A computer taking a Sylo in reads the scopes' blobs before its head is stored, never the vault's (rule 160).
      return context.host?.move != null && blob.scope === "vault" ? refusal("caller_not_allowed") : bytesOf(deps, blob, {});
    }
    return asUser(deps.pool, user.id, async (client) => {
      const blob = stored(await blobOf(client, user.id, id));
      if (blob === undefined) {
        return refusal("blob_not_found");
      }
      return withChain(deps.chains, client, user.id, async (chain) => {
        const charged = await chargeBlob(client, deps, chain, { context, intent, blob, id });
        return "answer" in charged ? charged.answer : bytesOf(deps, blob, { "sylo-reads-used": String(charged.used) });
      });
    });
  };
}

const budgetRow = z.strictObject({ reads: z.int(), used: z.int() });

// The epoch a read of a blob is granted by. A package's blobs are sealed to no epoch the head need still list (rule 162): an intent naming
// `core` reads them, its reader checking them against the signed manifest.
function readEpoch(chain: HeldChain, intent: GrantedIntent, blob: Stored, id: string): number | null {
  if (!isPackageId(id)) {
    return epochOf(chain.epochs(), blob.scope, blob.kid);
  }
  return intent.scopes.find((pair) => pair.scope === PACKAGE_SCOPE)?.epoch ?? null;
}

// Rules 58 to 60 for one blob: the root's budget held, decided and charged, and the read logged, in the caller's transaction.
async function chargeBlob(
  client: pg.PoolClient,
  deps: BlobDeps,
  chain: HeldChain,
  read: { readonly context: RouteContext; readonly intent: GrantedIntent; readonly blob: Stored; readonly id: string },
): Promise<{ readonly used: number } | { readonly answer: Answer }> {
  const { context, intent, blob, id } = read;
  const { rows } = await client.query("SELECT reads, used FROM api.intents WHERE user_id = $1 AND id = $2 FOR UPDATE", [context.user.id, intent.root]);
  const budget = budgetRow.parse(rows[0]);
  const epoch = readEpoch(chain, intent, blob, id);
  const scopes = linkedScopes(intent.scopes, chain.links(), chain.epochs());
  const decided = authorizeBlobRead({ scopes, reads: budget.reads, used: budget.used }, blob.scope, epoch);
  if (!decided.ok) {
    return { answer: refusal(decided.code) };
  }
  const sealed = chain.sealLogEntry({ event: "read", intent: intent.id, items: [{ scope: blob.scope, blob: id }] }, context.now);
  if (!sealed.ok || context.user.account === null) {
    return { answer: refusal("log_unavailable") };
  }
  await client.query("UPDATE api.intents SET used = $3 WHERE user_id = $1 AND id = $2", [context.user.id, intent.root, decided.used]);
  const user = { id: context.user.id, account: context.user.account };
  await appendEntry(client, deps.core, user, { writer: "backend", envelope: sealed.envelope, key: null, cap: null }, context.now);
  return { used: decided.used };
}

const rewrapRow = z.strictObject({ blob: z.string(), body: z.instanceof(Uint8Array), scope: z.string(), size: z.int(), at: z.int() });

/**
 * `rewrap_blob` (rules 36 and 51): a key already applied answers as then; then the blob, the new header against the stored one, the quota for
 * a larger header, and from your Sylo its intent, its cap and the log. The new header replaces the stored one; the bytes stay.
 */
export function rewrapBlob(deps: BlobDeps): RouteHandler {
  return (context) =>
    asUser(deps.pool, context.user.id, async (client) => {
      const { user, digest } = context;
      const id = String(context.params.id);
      const { id: key, header } = context.body as { readonly id: Uint8Array; readonly header: Uint8Array };
      const kept = await keptRewrap(client, user.id, { key, id, digest });
      if (kept !== undefined) {
        return kept;
      }
      const blob = rewrappable(id, await blobOf(client, user.id, id));
      if ("status" in blob) {
        return blob;
      }
      // The core reads a header from an envelope's first 4096 bytes: the header, then as much of the payload as fills them.
      const payload = await payloadHead(deps, blob, HEADER_MAX - Math.min(header.length, blob.header.length));
      const decoded = deps.core.decodeEnvelope(joined(header, payload), header.length + blob.payload);
      if (!decoded.ok) {
        return refusal("invalid_envelope", decoded.code);
      }
      const old = deps.core.decodeEnvelope(joined(blob.header, payload), blob.header.length + blob.payload);
      if (!old.ok) {
        throw new Error("a stored blob's header no longer decodes");
      }
      const moving: Moving = { id, key, header, stored: old.header, moved: decoded.header, blob };
      return withChain(deps.chains, client, user.id, (chain) => applyRewrap(client, deps, chain, context, moving));
    });
}

// Rule 51's step 2, then a package's blob, which no key is ever wrapped again in: a part's (crypto objects spec, rule 282), a file's, which
// stays as the store took it (rule 286), and a manifest and a file list, which are no envelopes.
function rewrappable(id: string, row: BlobRow | undefined): Sealed | Answer {
  const found = stored(row);
  if (found === undefined) {
    return refusal("blob_not_found");
  }
  return (isPackageId(id) ? undefined : asEnvelope(found)) ?? refusal("invalid_envelope", "wrong_type");
}

// The first `wanted` bytes of a stored blob's payload (all of a shorter one), from the bucket.
async function payloadHead(deps: BlobDeps, blob: Sealed, wanted: number): Promise<Uint8Array> {
  const length = Math.min(wanted, blob.payload);
  const chunks: Buffer[] = [];
  for await (const chunk of await holding(deps, blob).get(blob.object, blob.payload_start, length)) {
    chunks.push(Buffer.from(chunk as Uint8Array));
  }
  const bytes = Buffer.concat(chunks);
  if (bytes.length !== length) {
    throw new Error("the bucket gave another length than the range asked for");
  }
  return new Uint8Array(bytes);
}

function joined(header: Uint8Array, payload: Uint8Array): Uint8Array {
  const bytes = new Uint8Array(header.length + payload.length);
  bytes.set(header);
  bytes.set(payload, header.length);
  return bytes;
}

// Rule 51.1: a key applied before answers as it did then, for the same blob and body, and is refused for any other.
async function keptRewrap(client: pg.PoolClient, userId: string, given: { readonly key: Uint8Array; readonly id: string; readonly digest: Uint8Array }) {
  const { rows } = await client.query("SELECT blob, body, scope, size, at FROM api.blob_rewraps WHERE user_id = $1 AND key = $2", [userId, given.key]);
  if (rows.length === 0) {
    return undefined;
  }
  const kept = rewrapRow.parse(rows[0]);
  return kept.blob === given.id && Buffer.from(kept.body).equals(given.digest) ? blobAnswer(given.id, kept.scope, kept.size, kept.at) : refusal("id_reused");
}

/** A blob re-wrap rule 51's first steps passed: its key, the new header's bytes, and the stored and new headers decoded. */
interface Moving {
  readonly id: string;
  readonly key: Uint8Array;
  readonly header: Uint8Array;
  readonly stored: Header;
  readonly moved: Header;
  readonly blob: Sealed;
}

// Rule 51's steps 3 to 5 after the decoding, then the apply: the stored header replaced, the key kept, and your Sylo's re-wrap logged.
async function applyRewrap(client: pg.PoolClient, deps: BlobDeps, chain: StoredChain, context: RouteContext, moving: Moving): Promise<Answer> {
  const { user, digest, now } = context;
  const { id, key, header, blob } = moving;
  const entries = chain.epochs();
  const from = epochOf(entries, blob.scope, blob.kid);
  const checked = checkRewrap(moving.stored, moving.moved, from, writableOf(entries, blob.scope, now, rotatedOf(chain)));
  if (!checked.ok) {
    return refusal(checked.code);
  }
  // Only a re-wrap that grows the user's bytes is refused, so one that doesn't still passes for a user past the quota.
  const growth = header.length - blob.header.length;
  if (growth > 0 && growth > quotaLeft(await storageUsed(client, user.id, deps.testLimits))) {
    return refusal("quota_exceeded");
  }
  const to = epochOf(entries, blob.scope, moving.moved.kid);
  const logged = serviceWrite(chain, context, { scope: blob.scope, blob: id }, [from, to]);
  if ("answer" in logged) {
    return logged.answer;
  }
  const size = header.length + blob.payload;
  await client.query("UPDATE api.blobs SET header = $3, kid = $4, at = $5 WHERE user_id = $1 AND id = $2", [user.id, id, header, moving.moved.kid, now]);
  await client.query("INSERT INTO api.blob_rewraps (user_id, key, blob, body, scope, size, at) VALUES ($1, $2, $3, $4, $5, $6, $7)", [
    user.id,
    key,
    id,
    digest,
    blob.scope,
    size,
    now,
  ]);
  await appendWrite(client, deps, context, logged.envelope);
  return blobAnswer(id, blob.scope, size, now);
}

/**
 * Rule 62's and rule 63's part of a destructive blob write from your Sylo: an intent naming the blob's scope (and for a re-wrap both epochs),
 * then a `write` entry that can be sealed, which no cap counts or refuses. An app's write passes with nothing to log.
 */
function serviceWrite(
  chain: HeldChain,
  context: RouteContext,
  item: { readonly scope: string; readonly blob: string },
  epochs: readonly (number | null)[],
): { readonly envelope: Uint8Array | null } | { readonly answer: Answer } {
  const { caller, intent, now } = context;
  if (caller !== "service" || intent === undefined) {
    return { envelope: null };
  }
  const covered = epochs.every((epoch) => intent.scopes.some((pair) => pair.scope === item.scope && pair.epoch === epoch));
  if (!named(intent, item.scope) || !covered) {
    return { answer: refusal("not_in_intent") };
  }
  const entry = writeEntry(chain, { event: "write", intent: intent.id, items: [item] }, now);
  return entry === null ? { answer: refusal("log_unavailable") } : { envelope: entry };
}

async function appendWrite(client: pg.PoolClient, deps: BlobDeps, context: RouteContext, envelope: Uint8Array | null): Promise<void> {
  const { account } = context.user;
  if (envelope !== null && account !== null) {
    await appendWriteEntry(client, deps.core, { id: context.user.id, account }, envelope, context.now);
  }
}

const deleteRow = z.strictObject({ blob: z.string() });

/**
 * `delete_blob` (rule 52): a key already applied answers `{}` if it named this blob; a blob not stored is answered `{}` with nothing more; a
 * stored one, from your Sylo, needs its scope in the intent and a `write` entry. It leaves a tombstone, and its bytes leave the
 * bucket once the delete has committed.
 */
export function deleteBlob(deps: BlobDeps): RouteHandler {
  return async (context) => {
    let removed: (Pick<BlobRow, "volume"> & { readonly object: string }) | undefined;
    const answer = await asUser(deps.pool, context.user.id, async (client) => {
      const { user, now } = context;
      const id = String(context.params.id);
      const idem = decodeBase64url(String(context.params.idem)) ?? new Uint8Array();
      const { rows } = await client.query("SELECT blob FROM api.blob_deletes WHERE user_id = $1 AND idem = $2", [user.id, idem]);
      if (rows.length > 0) {
        return deleteRow.parse(rows[0]).blob === id ? ok({}) : refusal("id_reused");
      }
      const row = await blobOf(client, user.id, id);
      const blob = stored(row);
      if (blob === undefined) {
        // A tombstone's id keeps the key, so a retry of this delete gets its answer; an id never stored keeps nothing.
        if (row !== undefined) {
          await client.query("INSERT INTO api.blob_deletes (user_id, idem, blob, at) VALUES ($1, $2, $3, $4)", [user.id, idem, id, now]);
        }
        return ok({});
      }
      return withChain(deps.chains, client, user.id, async (chain) => {
        const logged = serviceWrite(chain, context, { scope: blob.scope, blob: id }, []);
        if ("answer" in logged) {
          return logged.answer;
        }
        // A host's delete of a scope's blob is the cleanup after a move in (rule 166): what it deleted is kept by digest for rule 172's put-back.
        const marks = context.caller === "host" && !isPackageId(id) ? await blobMarks(deps, asEnvelope(blob)) : undefined;
        await client.query(
          "UPDATE api.blobs SET header = NULL, kid = NULL, object = NULL, deleted_by = $3, at = $4, moved_head = $5, moved_length = $6, moved_payload = $7 " +
            "WHERE user_id = $1 AND id = $2",
          [user.id, id, idem, now, marks?.head ?? null, marks?.length ?? null, marks?.payload ?? null],
        );
        await client.query("INSERT INTO api.blob_deletes (user_id, idem, blob, at) VALUES ($1, $2, $3, $4)", [user.id, idem, id, now]);
        await appendWrite(client, deps, context, logged.envelope);
        removed = { object: blob.object, volume: blob.volume };
        return ok({});
      });
    });
    if (removed !== undefined) {
      // From the volume the row names: an object on a volume this backend does not hold is left where it is, and reported.
      const { object, volume } = removed;
      await Promise.resolve()
        .then(() => holding(deps, { volume }).delete(object))
        .catch((error: unknown) => {
          deps.log.event("request.failed", errFields(error));
          deps.report(error);
        });
    }
    return answer;
  };
}

/** What a move's cleanup deleted of a blob (rule 172): its envelope's first bytes and length as it stood, and its payload's SHA-256. */
export interface BlobMarks {
  readonly head: Uint8Array;
  readonly length: number;
  readonly payload: Uint8Array;
}

// The marks of a stored envelope, its payload read from the bucket and hashed as it streams: once, at the move's cleanup, at most 64 MiB.
async function blobMarks(deps: BlobDeps, blob: Sealed | undefined): Promise<BlobMarks | undefined> {
  if (blob === undefined) {
    return undefined;
  }
  const hash = createHash("sha256");
  const head: Buffer[] = [Buffer.from(blob.header)];
  let held = blob.header.length;
  for await (const chunk of await holding(deps, blob).get(blob.object, blob.payload_start)) {
    const bytes = Buffer.from(chunk as Uint8Array);
    hash.update(bytes);
    if (held < HEADER_MAX) {
      head.push(bytes.subarray(0, HEADER_MAX - held));
      held += Math.min(bytes.length, HEADER_MAX - held);
    }
  }
  return { head: new Uint8Array(Buffer.concat(head)), length: blob.header.length + blob.payload, payload: new Uint8Array(hash.digest()) };
}

const B64U = "[A-Za-z0-9_-]";
/** The characters that end base64url of 32 bytes written the one way, whose two bits past the bytes' end are zero: every fourth of the alphabet. */
const LAST_OF_32 = Array.from({ length: 16 }, (_, value) => encodeBase64url(Uint8Array.of(value << 4)).charAt(0)).join("");
const LIST_PACKAGES_LIMIT = 1000;
/**
 * A package's blob or file id (rule 162), as Postgres matches it: exactly the ids `isPackageId` takes, the last character of each base64url
 * one whose bits past the bytes' end are zero, so it is the one way of writing them.
 */
export const PACKAGE_ID = `^(pkg-${B64U}{21}[AQgw]-(0|[1-9][0-9]{0,15}|m|f)|pkf-${B64U}{42}[${LAST_OF_32}]|pkb-${B64U}{21}[AQgw]-(0|[1-9][0-9]{0,3}))$`;

const listedRow = z.strictObject({ id: z.string(), size: z.int(), at: z.int() });

/**
 * `list_packages` (rule 168): the package blobs and files stored now, tombstones left out, by id compared as text, a page at a time. It opens
 * none of them, so it takes no intent and spends no read; what a computer deletes, keeps or takes in is decided from it, never from its own
 * record alone.
 */
export function listPackages(pool: Pick<pg.Pool, "query">): RouteHandler {
  return async ({ user, params, caller, intent }) => {
    // Your Sylo back in the cloud lists them under an intent naming `core`; a home account's relay never gets here (rules 161 and 171).
    if (caller === "service" && !named(intent, PACKAGE_SCOPE)) {
      return refusal("not_in_intent");
    }
    const after = typeof params.after === "string" ? params.after : null;
    const limit = typeof params.limit === "number" ? params.limit : LIST_PACKAGES_LIMIT;
    const { rows } = await pool.query(
      "SELECT id, coalesce(octet_length(header), 0) + payload AS size, first_at AS at FROM api.blobs " +
        'WHERE user_id = $1 AND object IS NOT NULL AND id ~ $2 AND ($3::text IS NULL OR id > $3::text COLLATE "C") ORDER BY id COLLATE "C" LIMIT $4',
      [user.id, PACKAGE_ID, after, limit + 1],
    );
    const listed = rows.map((row: unknown) => listedRow.parse(row));
    const page = listed.slice(0, limit);
    const last = page.at(-1);
    return ok({ stored: page, ...(last !== undefined && listed.length > page.length ? { next: last.id } : {}) });
  };
}

const LIST_BLOBS_LIMIT = 1000;
const LIST_KINDS_LIMIT = 1000;
const kindRow = z.strictObject({ scope: z.string(), kind: z.string(), count: z.int() });
const scopeBlobRow = z.strictObject({ id: z.string(), scope: z.string(), size: z.int(), at: z.int() });

/**
 * `list_kinds` and `list_blobs` (rules 169 and 170): what the backend holds of a person's Sylo's scopes, but the vault and the packages, for a
 * computer that takes the Sylo in and then deletes it here. Neither opens anything, so neither takes an intent or spends a read.
 */
export function listScopes(pool: Pick<pg.Pool, "query">): { readonly kinds: RouteHandler; readonly blobs: RouteHandler } {
  return {
    kinds: async ({ user }) => {
      const { rows } = await pool.query(
        "SELECT scope, kind, count(*)::int AS count FROM api.records WHERE user_id = $1 AND envelope IS NOT NULL AND scope <> 'vault' " +
          'GROUP BY scope, kind ORDER BY scope COLLATE "C", kind COLLATE "C" LIMIT $2',
        [user.id, LIST_KINDS_LIMIT],
      );
      return ok({ kinds: rows.map((row: unknown) => kindRow.parse(row)) });
    },
    blobs: async ({ user, params }) => {
      const after = typeof params.after === "string" ? params.after : null;
      const limit = typeof params.limit === "number" ? params.limit : LIST_BLOBS_LIMIT;
      const { rows } = await pool.query(
        "SELECT id, scope, coalesce(octet_length(header), 0) + payload AS size, first_at AS at FROM api.blobs " +
          "WHERE user_id = $1 AND object IS NOT NULL AND scope <> 'vault' AND id !~ $2 " +
          'AND ($3::text IS NULL OR id > $3::text COLLATE "C") ORDER BY id COLLATE "C" LIMIT $4',
        [user.id, PACKAGE_ID, after, limit + 1],
      );
      const listed = rows.map((row: unknown) => scopeBlobRow.parse(row));
      const page = listed.slice(0, limit);
      const last = page.at(-1);
      return ok({ stored: page, ...(last !== undefined && listed.length > page.length ? { next: last.id } : {}) });
    },
  };
}
