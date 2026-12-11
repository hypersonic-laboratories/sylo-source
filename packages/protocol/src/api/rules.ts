// The backend API's rules that need no key and no state of their own (docs/specs/backend-api/v1.md): what your Sylo may read and write under an
// intent, which epochs take new envelopes, the checks of an envelope header the Rust core has already decoded, and those around an activation.
import { decodeBase64url } from "../base64url.ts";

export interface ScopeEpoch {
  readonly scope: string;
  readonly epoch: number;
}

/** What a registered intent grants, with its root's read budget and how much of it is used. */
export interface IntentGrant {
  readonly scopes: readonly ScopeEpoch[];
  readonly reads: number;
  readonly used: number;
}

/** A value as the crypto core decodes canonical CBOR: maps become plain objects, byte strings Uint8Arrays. */
export type Decoded = null | boolean | number | string | Uint8Array | readonly Decoded[] | { readonly [member: string]: Decoded };

/** A decoded envelope header: the members these rules read, and whatever else it holds. */
export interface Header {
  readonly kid: Uint8Array;
  readonly ctx: Decoded;
  readonly auth?: boolean;
  readonly [member: string]: Decoded | undefined;
}

/** A decoded epoch entry of a bundle head. */
export interface EpochEntry {
  readonly scope: string;
  readonly epoch: number;
  readonly kem: number;
  readonly from: number;
}

type Refusal<Code extends string> = { readonly ok: false; readonly code: Code };

export type ReadDecision =
  | { readonly ok: true; readonly served: readonly boolean[]; readonly used: number }
  | Refusal<"not_in_intent" | "epoch_not_granted" | "read_budget_exhausted">;

const KEM_X25519 = 32;
const SKEW = 120_000;
const RECIPIENT_MEMBERS = new Set(["kem", "kid", "enc", "wrap"]);

function namedEpochs(grant: Pick<IntentGrant, "scopes">, scope: string): Set<number> {
  return new Set(grant.scopes.filter((pair) => pair.scope === scope).map((pair) => pair.epoch));
}

/**
 * Rules 57 and 58: which selected envelopes in `scope` a request serves. `epochs` holds the epoch each one's key id names in the newest head, or
 * null when the head lists none. Withheld envelopes stay in the page uncounted; the page stops before the first one the budget can't cover.
 */
export function authorizeRead(grant: IntentGrant, scope: string, epochs: readonly (number | null)[]): ReadDecision {
  const named = namedEpochs(grant, scope);
  if (named.size === 0) {
    return { ok: false, code: "not_in_intent" };
  }
  let left = grant.reads - grant.used;
  const served: boolean[] = [];
  for (const epoch of epochs) {
    const serve = epoch !== null && named.has(epoch);
    // Rules 28 and 58 keep used within reads; a root found past it anyway serves nothing more, rather than everything.
    if (serve && left <= 0) {
      if (served.length === 0) {
        return { ok: false, code: "read_budget_exhausted" };
      }
      break;
    }
    served.push(serve);
    left -= serve ? 1 : 0;
  }
  return { ok: true, served, used: grant.reads - left };
}

/** An epoch link of the chain without its secret (crypto objects spec, rule 291): its scope, the older epoch and the newer one that opens it. */
export interface EpochLinkEntry {
  readonly scope: string;
  readonly epoch: number;
  readonly to: number;
}

/**
 * Rules 57 and 60's named epochs, from 1.29: those the intent names, and each older epoch the newest head lists that the chain's epoch links
 * reach from one it names, every epoch on the way listed too. Your Sylo opens such an envelope through the links (crypto objects spec, rule
 * 292), as it opens one re-wrapped into the epoch it holds, so what moved in and back after a take-in turned the epochs is served.
 */
export function linkedScopes(
  named: readonly ScopeEpoch[],
  links: readonly EpochLinkEntry[],
  listed: readonly Pick<EpochEntry, "scope" | "epoch">[],
): ScopeEpoch[] {
  const isNamed = (scope: string, epoch: number) => named.some((pair) => pair.scope === scope && pair.epoch === epoch);
  const isListed = (scope: string, epoch: number) => listed.some((entry) => entry.scope === scope && entry.epoch === epoch);
  const reached: ScopeEpoch[] = [];
  for (const entry of listed) {
    if (isNamed(entry.scope, entry.epoch)) {
      continue;
    }
    // Every link's `to` is above its epoch, so the walk climbs and ends; the count bounds it all the same.
    let epoch = entry.epoch;
    for (let hops = 0; hops < links.length; hops += 1) {
      const link = links.find((each) => each.scope === entry.scope && each.epoch === epoch);
      if (link === undefined || link.to <= epoch || !isListed(entry.scope, link.to)) {
        break;
      }
      if (isNamed(entry.scope, link.to)) {
        reached.push({ scope: entry.scope, epoch: entry.epoch });
        break;
      }
      epoch = link.to;
    }
  }
  return [...named, ...reached];
}

/** Rule 60: one blob, which is refused rather than withheld when the intent doesn't name its epoch. */
export function authorizeBlobRead(grant: IntentGrant, scope: string, epoch: number | null): ReadDecision {
  const named = namedEpochs(grant, scope);
  if (named.size === 0) {
    return { ok: false, code: "not_in_intent" };
  }
  if (epoch === null || !named.has(epoch)) {
    return { ok: false, code: "epoch_not_granted" };
  }
  return authorizeRead(grant, scope, [epoch]);
}

export interface WriteChange {
  readonly op: "put" | "delete" | "rewrap";
  readonly scope: string;
  /** The epoch a put's or a re-wrap's new envelope is sealed to; null for a delete. */
  readonly epoch: number | null;
  /** A re-wrap's stored envelope's epoch; null otherwise. */
  readonly from: number | null;
}

/** Rule 62: whether a service caller's changes stay within its intent. */
export function authorizeWrite(grant: Pick<IntentGrant, "scopes">, changes: readonly WriteChange[]): { readonly ok: true } | Refusal<"not_in_intent"> {
  for (const change of changes) {
    const named = namedEpochs(grant, change.scope);
    const rewrapOutside = change.op === "rewrap" && !(change.from !== null && named.has(change.from) && change.epoch !== null && named.has(change.epoch));
    if (change.scope === "vault" || named.size === 0 || rewrapOutside) {
      return { ok: false, code: "not_in_intent" };
    }
  }
  return { ok: true };
}

/**
 * A scope's rotation epoch (rule 201; crypto objects rule 339), and when the backend stored the rotation head that lists it, by its own clock.
 */
export interface RotationEpoch {
  readonly epoch: number;
  readonly stored: number;
}

// Rule 33 among `own`, the entries of one scope: the one current 2 minutes ago, and each that starts within 2 minutes either way.
function writableAmong(own: readonly EpochEntry[], now: number, fallback?: EpochEntry): EpochEntry[] {
  let first: EpochEntry | undefined;
  for (const entry of own) {
    if (entry.from <= now - SKEW && (first === undefined || entry.from > first.from)) {
      first = entry;
    }
  }
  first ??= fallback;
  const within = own.filter((entry) => entry.from > now - SKEW && entry.from <= now + SKEW && entry !== first);
  return [...(first === undefined ? [] : [first]), ...within];
}

/**
 * Rule 33: the epochs of `scope` current at some moment within 2 minutes of now, either way, newest first. With the scope's rotation epoch
 * (rule 201): that epoch and those above it as rule 33 picks among them, the rotation epoch being current while none of them has started,
 * whatever its own `from` says; and an older epoch only within 2 minutes after the backend stored the rotation head, and only if rule 33
 * would take it.
 */
export function writableEpochs(entries: readonly EpochEntry[], scope: string, now: number, rotation?: RotationEpoch): number[] {
  const own = entries.filter((entry) => entry.scope === scope);
  const plain = writableAmong(own, now);
  if (rotation === undefined) {
    return plain.map((entry) => entry.epoch).sort((a, b) => b - a);
  }
  const kept = own.filter((entry) => entry.epoch >= rotation.epoch);
  const current = writableAmong(
    kept,
    now,
    kept.find((entry) => entry.epoch === rotation.epoch),
  );
  const older = now - rotation.stored <= SKEW ? plain.filter((entry) => entry.epoch < rotation.epoch) : [];
  return [...current, ...older].map((entry) => entry.epoch).sort((a, b) => b - a);
}

/** Rule 59: the current epoch of `core` the backend seals its own entries to, by its clock. */
export function logEpoch(entries: readonly EpochEntry[], now: number): { readonly ok: true; readonly epoch: number } | Refusal<"log_unavailable"> {
  let latest: EpochEntry | undefined;
  for (const entry of entries) {
    if (entry.scope === "core" && entry.from <= now && (latest === undefined || entry.from > latest.from)) {
      latest = entry;
    }
  }
  return latest?.kem === KEM_X25519 ? { ok: true, epoch: latest.epoch } : { ok: false, code: "log_unavailable" };
}

/** What rule 83 checks around the core's `verify_activation_request`, from the request and its intent. */
export interface ActivationContext {
  /** The intent's kind: `session`, `sub`, `routine`, `task` or `renewal`. */
  readonly kind: string;
  /** Whether the request carries `Sylo-Receipt`. */
  readonly receipt: boolean;
  /** The request's `Sylo-Time` and `Sylo-Nonce`, as sent; rule 15 has checked their format. */
  readonly time: string;
  readonly nonce: string;
}

/** Rule 83, step 1, before the core's `verify_activation_request`: no receipt under a session or sub-intent. */
export function checkActivationReceipt(request: Pick<ActivationContext, "kind" | "receipt">): { readonly ok: true } | Refusal<"invalid_request"> {
  return request.receipt && (request.kind === "session" || request.kind === "sub") ? { ok: false, code: "invalid_request" } : { ok: true };
}

/** The routes whose service request records a release the key-release Worker already made, so it may name an intent that has ended since (rule 26, step 3). */
export const RELEASE_LOG_ROUTES: readonly string[] = ["post_unlock_log"];

/** Why an intent that verified when its release was made may not verify now: a cancel statement, its device removed from the chain, its `exp`. */
const ENDED_AFTER_RELEASE: readonly string[] = ["cancelled", "unknown_key", "expired"];

/** The kinds of intent a release is made under, whose request carries the Worker's receipt (rule 83): a session or sub-intent has none. */
const RELEASED_KINDS: readonly string[] = ["routine", "task", "renewal"];

/**
 * Rule 26, step 3, with its one exception. An intent verifies against the chain and the cancel records as they are now; a request that only logs a release
 * the Worker already made (`RELEASE_LOG_ROUTES`) is also taken under an intent that has ended since, by a cancel, the removal of its device or its `exp`.
 * The release is a fact: the Worker's receipt, bound to this intent and this activation (rule 83), is in its chain and devices look for it in the Unlock
 * Log (key release spec, rule 37), so refusing the entry would hide the release and raise the tamper signal for an ordinary cancel or removal. The intent
 * must have been registered (verified once, rule 27) and the request must still carry a receipt it is bound to. The core's other codes still refuse.
 * The backend and the test backend both take their decision here.
 */
export function checkIntentNow(
  verified: { readonly ok: true } | { readonly ok: false; readonly code: string },
  request: { readonly route: string; readonly kind: string },
): { readonly ok: true; readonly late: boolean } | Refusal<string> {
  if (verified.ok) {
    return { ok: true, late: false };
  }
  const late = RELEASE_LOG_ROUTES.includes(request.route) && RELEASED_KINDS.includes(request.kind) && ENDED_AFTER_RELEASE.includes(verified.code);
  return late ? { ok: true, late: true } : { ok: false, code: verified.code };
}

/**
 * The idempotency key a receipt's `release` entry is kept under (rule 68, step 1, and rule 175): 16 bytes derived from the receipt it records, so a receipt is in the
 * log once, however often and by whichever writer it is handed over (the key-release Worker through the backend, or an object whose intent has ended since). The
 * backend answers a repeat from it with the entry kept, and a different entry for the same receipt `id_reused`. `sha256` is the caller's: this package has no hash
 * of its own. The prefix keeps the name it had when only a late entry used it: a key already kept under it must still be found.
 */
export async function receiptEntryKey(receipt: Uint8Array, sha256: (bytes: Uint8Array) => Uint8Array | Promise<Uint8Array>): Promise<Uint8Array> {
  const prefix = Uint8Array.from("sylo late release entry 1\0", (char) => char.charCodeAt(0));
  const bytes = new Uint8Array(prefix.length + receipt.length);
  bytes.set(prefix);
  bytes.set(receipt, prefix.length);
  return (await sha256(bytes)).slice(0, 16);
}

/** Rule 83, step 3, after the core verified the activation request: it carries the request's own time and nonce. */
export function checkActivationRequest(
  request: Pick<ActivationContext, "time" | "nonce">,
  verified: { readonly at: number; readonly nonce: Uint8Array },
): { readonly ok: true } | Refusal<"activation_refused"> {
  const nonce = decodeBase64url(request.nonce);
  const sameTime = /^(?:0|[1-9][0-9]*)$/.test(request.time) && Number(request.time) === verified.at;
  const sameNonce = nonce !== undefined && sameValue(nonce, verified.nonce);
  return sameTime && sameNonce ? { ok: true } : { ok: false, code: "activation_refused" };
}

/** A writable epoch (rule 33): its entry's key id, epoch number and KEM. */
export interface WritableEpoch {
  readonly kid: Uint8Array;
  readonly epoch: number;
  readonly kem: number;
}

// An envelope whose kid matches an epoch but whose kem doesn't could never be opened, so the KEM is checked with the key id.
function sealedTo(header: Header, writable: readonly WritableEpoch[]): WritableEpoch | undefined {
  return writable.find((entry) => sameValue(header.kid, entry.kid) && header.kem === entry.kem);
}

/** Rule 35, after the header decoded: its context, its epoch and KEM, and its authentication, in that order. */
export function checkEnvelope(
  header: Header,
  context: Decoded,
  writable: readonly WritableEpoch[],
): { readonly ok: true } | Refusal<"wrong_context" | "wrong_epoch" | "not_authenticated"> {
  if (!sameValue(header.ctx, context)) {
    return { ok: false, code: "wrong_context" };
  }
  if (sealedTo(header, writable) === undefined) {
    return { ok: false, code: "wrong_epoch" };
  }
  // An Unlock Log entry is checked by rule 35's steps 1 to 3 only (rule 68.2): your Sylo and the backend write unauthenticated ones.
  const logEntry = typeof context === "object" && context !== null && !Array.isArray(context) && (context as Record<string, Decoded>).use === "unlock-log";
  return logEntry || header.auth === true ? { ok: true } : { ok: false, code: "not_authenticated" };
}

/** An epoch entry as a reader looks it up: its scope, number, key id and KEM. */
export interface ReaderEpoch {
  readonly scope: string;
  readonly epoch: number;
  readonly kid: Uint8Array;
  readonly kem: number;
}

/**
 * Rule 32: the released secrets your Sylo opens with, those whose epoch its pinned last head lists, each entry matched whole. Once it pins a head
 * that drops an epoch, that epoch's secret is no longer among them, whatever intent released it.
 */
export function syloEpochs(released: readonly ReaderEpoch[], pinned: readonly ReaderEpoch[]): ReaderEpoch[] {
  return released.filter((entry) =>
    pinned.some((listed) => listed.scope === entry.scope && listed.epoch === entry.epoch && listed.kem === entry.kem && sameValue(listed.kid, entry.kid)),
  );
}

/** Rule 22: how long a device tries to store a head that drops an epoch or removes a device or key before it sends the head to both objects anyway. */
export const HEAD_WAIT_MS = 30000;

/** What the backend did with such a head: `answer` is "stored", the code it refused with, or null while it gives none. */
export interface HeadStoring {
  readonly answer: string | null;
  /**
   * What the chain the device fetched once more holds at that head's seq: its own head (stored after all), another head it verified (a conflict),
   * or none, which a fetch that failed or didn't answer within those HEAD_WAIT_MS counts as.
   */
  readonly chain: "own" | "other" | "none";
  /** How long the device has tried, in milliseconds. */
  readonly waited: number;
}

/**
 * Rule 22: what a device does next with a head that drops an epoch or removes a device or key. Stored, it sends the head to both objects. Refused,
 * or unanswered for HEAD_WAIT_MS, it signs again on top of a conflicting head, and otherwise sends the head anyway and tells the person, so a
 * breached backend can't hold the change back by refusing, stalling or claiming a conflict.
 */
export function headPush(storing: HeadStoring): { readonly push: boolean; readonly resign: boolean; readonly tell: boolean } {
  if (storing.answer === "stored") {
    return { push: true, resign: false, tell: false };
  }
  const noAnswer = storing.answer === null || storing.answer === "unavailable" || storing.answer === "internal";
  if (noAnswer && storing.waited < HEAD_WAIT_MS) {
    return { push: false, resign: false, tell: false };
  }
  if (storing.chain === "own") {
    return { push: true, resign: false, tell: false };
  }
  return storing.chain === "other" ? { push: false, resign: true, tell: false } : { push: true, resign: false, tell: true };
}

/** What a kept idempotency key applied: the target (a blob's id, or a route's) and the SHA-256 of the body. */
export interface KeptRequest {
  readonly target: string;
  readonly body: Uint8Array;
}

/**
 * Rules 39.1, 49.1, 51.1, 52.1 and 68.1: whether a request carrying a kept idempotency key gets its first answer. A key applied to another target
 * or body is refused; with no key kept, the route's checks run.
 */
export function replay(kept: KeptRequest | null, request: KeptRequest): { readonly ok: true; readonly replayed: boolean } | Refusal<"id_reused"> {
  if (kept === null) {
    return { ok: true, replayed: false };
  }
  return kept.target === request.target && sameValue(kept.body, request.body) ? { ok: true, replayed: true } : { ok: false, code: "id_reused" };
}

/** A blob's address and the SHA-256 of its bytes, as a restore's hand-off or the device's reading gives them. */
export interface RestoredBlob {
  readonly id: string;
  readonly scope: string;
  readonly digest: Uint8Array;
}

/**
 * Rule 41: whether a device opens a blob as restored, under an epoch since dropped: only when the hand-off names it with the bytes it read and a
 * record it holds names it by the same id and scope. Otherwise it reads it as anything in use, which refuses a dropped epoch.
 */
export function restoreUse(
  blob: RestoredBlob,
  handoff: readonly RestoredBlob[],
  named: readonly { readonly id: string; readonly scope: string }[],
): "restored" | "read" {
  const handed = handoff.some((entry) => entry.id === blob.id && entry.scope === blob.scope && sameValue(entry.digest, blob.digest));
  const held = named.some((entry) => entry.id === blob.id && entry.scope === blob.scope);
  return handed && held ? "restored" : "read";
}

/** The address a reader asked for: a get_record's scope, kind and id, or a list_records' scope and kind. */
export interface RequestedAddress {
  readonly scope: string;
  readonly kind: string;
  readonly id?: string;
}

/**
 * Rule 32: the record context a reader opens an answered record with, built from its own request and never from the backend's labels, which it
 * refuses when they name another address.
 */
export function readerContext(
  request: RequestedAddress,
  answer: { readonly scope: string; readonly kind: string; readonly id: string; readonly version: number },
): { readonly ok: true; readonly context: Decoded } | Refusal<"wrong_context"> {
  const relabelled = answer.scope !== request.scope || answer.kind !== request.kind || (request.id !== undefined && answer.id !== request.id);
  if (relabelled) {
    return { ok: false, code: "wrong_context" };
  }
  return { ok: true, context: { use: "record", scope: request.scope, kind: request.kind, id: answer.id, version: answer.version } };
}

/**
 * Rules 32, 47 and 67: the epoch whose secret a reader opens a record, blob or Unlock Log entry with, an epoch of the scope it expects whose key
 * id and KEM are the header's, among its last head's epochs and, for a restore or a log entry, those since dropped. Anything else is refused
 * before opening, so an envelope sealed to another scope's epoch, or in use to a dropped one, never opens, whatever its context says.
 */
export function readerEpoch(
  header: Pick<Header, "kid"> & { readonly kem: number },
  scope: string,
  epochs: readonly ReaderEpoch[],
  since?: { readonly dropped: readonly ReaderEpoch[]; readonly use: "read" | "restored" | "log" },
): { readonly ok: true; readonly epoch: number } | Refusal<"wrong_recipient"> {
  // Epochs since dropped open only what a restore hands a device, and Unlock Log entries, which are never re-wrapped.
  const throughDropped = since !== undefined && (since.use === "restored" || since.use === "log");
  const searched = throughDropped ? [...epochs, ...since.dropped] : epochs;
  const entry = searched.find((candidate) => candidate.scope === scope && sameValue(candidate.kid, header.kid) && candidate.kem === header.kem);
  return entry === undefined ? { ok: false, code: "wrong_recipient" } : { ok: true, epoch: entry.epoch };
}

/**
 * Rule 36, after the new header decoded: nothing but the recipient changed, and it moves forward to a writable epoch with that epoch's KEM.
 * `storedEpoch` is the stored envelope's epoch, or null when the newest head no longer lists it, which counts as older than every listed epoch.
 */
export function checkRewrap(
  stored: Header,
  header: Header,
  storedEpoch: number | null,
  writable: readonly WritableEpoch[],
): { readonly ok: true } | Refusal<"rewrap_mismatch" | "wrong_epoch"> {
  if (!sameValue(withoutRecipient(stored), withoutRecipient(header))) {
    return { ok: false, code: "rewrap_mismatch" };
  }
  const target = sealedTo(header, writable);
  return target !== undefined && (storedEpoch === null || target.epoch > storedEpoch) ? { ok: true } : { ok: false, code: "wrong_epoch" };
}

/**
 * One change of a changeset, with the header the core decoded: a put's envelope header, or a re-wrap's new header, and `size`, the bytes of the
 * envelope it leaves as the record's newest version.
 */
export type ChangesetChange =
  | {
      readonly op: "put" | "rewrap";
      readonly scope: string;
      readonly kind: string;
      readonly id: string;
      readonly version: number;
      readonly header: Header;
      readonly size: number;
    }
  | { readonly op: "delete"; readonly scope: string; readonly kind: string; readonly id: string; readonly version: number };

/**
 * A record's newest version as the backend holds it: 0 for none, its envelope's header (null for a deletion or none), that envelope's epoch, and
 * the bytes it counts toward the quota (the envelope's, 256 for a deletion row, 0 for none).
 */
export interface StoredVersion {
  readonly version: number;
  readonly header: Header | null;
  readonly epoch: number | null;
  readonly size: number;
}

/** Rule 79: what a record whose newest version is a deletion counts toward the records' quota. */
export const DELETION_BYTES = 256;

/** Rule 174: the plans an account can be on. */
export const ACCOUNT_PLANS = ["free", "plus", "pro", "max"] as const;
export type AccountPlan = (typeof ACCOUNT_PLANS)[number];

/** Rule 79: the Free plan's storage, in decimal bytes. */
export const STORAGE_LIMIT = 5_000_000_000;
/** Rule 79: each plan's storage, in decimal bytes. */
export const PLAN_STORAGE: Readonly<Record<AccountPlan, number>> = Object.freeze({
  free: STORAGE_LIMIT,
  plus: 25_000_000_000,
  pro: 100_000_000_000,
  max: 100_000_000_000,
});
/** Rule 79: what the limit keeps for what only the person's Durable Object holds (attachments 250 MiB, documents and pictures 256 MiB, files waiting for a key 250 MiB). */
export const STORAGE_RESERVE = 792_723_456;
/**
 * Rule 79 from 1.47: what the limit keeps for an account whose documents and pictures are held at the backend as `core` blobs (rule 176's `docs: "blobs"`): the documents'
 * 256 MiB leave the reserve, which then holds attachments (250 MiB) and files waiting for a key (250 MiB) alone.
 */
export const STORAGE_RESERVE_BLOBS = 524_288_000;
/** Rule 79: the bytes the records and blobs of a person on the Free plan hold at most, together. */
export const STORAGE_QUOTA = STORAGE_LIMIT - STORAGE_RESERVE;

/** What rule 39 decides from, besides the changes: the caller, the id's replay, the grant, the stored versions, the epochs, the quota and the log. */
export interface ChangesetState {
  readonly caller: "service" | "app";
  /** Whether a changeset with this id was applied before, with the same body or another. */
  readonly replay: "none" | "same" | "other";
  readonly granted: readonly ScopeEpoch[];
  readonly changes: readonly ChangesetChange[];
  /** The newest version of each change's record, in the order of the changes. */
  readonly stored: readonly StoredVersion[];
  /** The writable epochs (rule 33) of each scope the changes name. */
  readonly writable: Readonly<Record<string, readonly WritableEpoch[]>>;
  /** How many bytes the one quota (rule 79) has left for what fills the Drive, records and blobs together, negative past it: what a filling change's growth is held to (rule 39.6). */
  readonly quotaLeft: number;
  /** How many bytes the records' sub-cap (rule 79) has left, negative past it: what the growth of all the changes together is held to, living ones included (rule 39.6). */
  readonly recordsLeft: number;
  /** Whether the backend can seal a `write` entry now (rule 59's condition). */
  readonly logAvailable: boolean;
}

type ChangesetCode =
  | "id_reused"
  | "wrong_context"
  | "wrong_epoch"
  | "not_authenticated"
  | "not_in_intent"
  | "version_conflict"
  | "rewrap_mismatch"
  | "quota_exceeded"
  | "log_unavailable";

/** Rule 39's own checks, in its order, once rules 10 and 26 passed; `logged` says whether the backend appends a `write` entry (rule 63). */
export function checkChangeset(state: ChangesetState): { readonly ok: true; readonly replayed: boolean; readonly logged: boolean } | Refusal<ChangesetCode> {
  if (state.replay === "same") {
    return { ok: true, replayed: true, logged: false };
  }
  const code =
    (state.replay === "other" ? "id_reused" : undefined) ??
    envelopesRefusal(state) ??
    scopesRefusal(state) ??
    versionsRefusal(state) ??
    rewrapsRefusal(state) ??
    quotaRefusal(state);
  if (code !== undefined) {
    return { ok: false, code };
  }
  const service = state.caller === "service";
  const destructive = state.changes.some((change, index) => change.op === "rewrap" || state.stored[index]?.header != null);
  if (service && destructive && !state.logAvailable) {
    return { ok: false, code: "log_unavailable" };
  }
  return { ok: true, replayed: false, logged: service && destructive };
}

// Rule 39.2: each put's envelope against its record context, change by change.
function envelopesRefusal(state: ChangesetState): ChangesetCode | undefined {
  for (const change of state.changes) {
    if (change.op === "put") {
      const context = { use: "record", scope: change.scope, kind: change.kind, id: change.id, version: change.version };
      const checked = checkEnvelope(change.header, context, state.writable[change.scope] ?? []);
      if (!checked.ok) {
        return checked.code;
      }
    }
  }
  return undefined;
}

// Rule 39.3: your Sylo stays out of vault and in the scopes its intent names.
function scopesRefusal(state: ChangesetState): ChangesetCode | undefined {
  const outside = state.changes.some((change) => change.scope === "vault" || namedEpochs({ scopes: state.granted }, change.scope).size === 0);
  return state.caller === "service" && outside ? "not_in_intent" : undefined;
}

// Rule 39.4 (rule 38): a put or delete writes the next version; a re-wrap names the newest one, which is an envelope.
function versionsRefusal(state: ChangesetState): ChangesetCode | undefined {
  const follows = state.changes.every((change, index) => {
    const stored = state.stored[index];
    if (stored === undefined) {
      return false;
    }
    // A delete or a re-wrap needs an envelope to act on: a record never written, or already deleted, has none (rule 38).
    const envelopeNewest = change.op === "put" || stored.header !== null;
    return envelopeNewest && change.version === (change.op === "rewrap" ? stored.version : stored.version + 1);
  });
  return follows ? undefined : "version_conflict";
}

// Rule 39.5: each re-wrap as rule 36 says, then, from your Sylo, an intent naming both epochs.
function rewrapsRefusal(state: ChangesetState): ChangesetCode | undefined {
  for (const [index, change] of state.changes.entries()) {
    const stored = state.stored[index];
    if (change.op !== "rewrap" || stored?.header == null) {
      continue;
    }
    const writable = state.writable[change.scope] ?? [];
    const checked = checkRewrap(stored.header, change.header, stored.epoch, writable);
    if (!checked.ok) {
      return checked.code;
    }
    const target = sealedTo(change.header, writable);
    const named = namedEpochs({ scopes: state.granted }, change.scope);
    const bothNamed = stored.epoch !== null && named.has(stored.epoch) && target !== undefined && named.has(target.epoch);
    if (state.caller === "service" && !bothNamed) {
      return "not_in_intent";
    }
  }
  return undefined;
}

/** The kinds of `core` records that fill the Drive as a file does: an app's saved items and, from 1.47, a document's catalog record (rule 39.6). */
const FILLING_CORE_KINDS: ReadonlySet<string> = new Set(["app-kv", "app-table", "app-key", "artifact"]);

/**
 * Rule 39.6: whether a record fills the Drive (a record of scope `files`, an app's saved items) and so waits for the plan's room, or is living (all the rest:
 * the conversation, memory, the journal, settings), which a full Drive never stops. Decided from the scope and kind the backend holds in the clear, never from
 * anything the sender claims. A blob always fills (rules 49 and 51).
 */
export function isFillingRecord(scope: string, kind: string): boolean {
  return scope === "files" || (scope === "core" && FILLING_CORE_KINDS.has(kind));
}

// Rule 39.6: the net change, so a write that doesn't grow usage is never refused for the quota, even past it. A delete's row counts at most
// what the envelope it deletes did, so a delete never counts positive. What grows the Drive (`isFillingRecord`) is held to the one quota; every
// change together is held to the records' sub-cap, so the living records (the conversation, memory, the journal) are never stopped by a full Drive.
function quotaRefusal(state: ChangesetState): ChangesetCode | undefined {
  let adds = 0;
  let fills = 0;
  for (const [index, change] of state.changes.entries()) {
    const replaced = state.stored[index]?.size ?? 0;
    const grew = (change.op === "delete" ? Math.min(DELETION_BYTES, replaced) : change.size) - replaced;
    adds += grew;
    if (isFillingRecord(change.scope, change.kind)) {
      fills += grew;
    }
  }
  return (fills > 0 && fills > state.quotaLeft) || (adds > 0 && adds > state.recordsLeft) ? "quota_exceeded" : undefined;
}

function withoutRecipient(header: Header): Decoded {
  return Object.fromEntries(Object.entries(header).filter(([member, value]) => !RECIPIENT_MEMBERS.has(member) && value !== undefined)) as Decoded;
}

/** Equality of decoded values: bytes equal bytes, text equals text, and maps have the same members. */
export function sameValue(left: Decoded | undefined, right: Decoded | undefined): boolean {
  if (left instanceof Uint8Array || right instanceof Uint8Array) {
    return left instanceof Uint8Array && right instanceof Uint8Array && left.length === right.length && left.every((byte, i) => byte === right[i]);
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    return Array.isArray(left) && Array.isArray(right) && left.length === right.length && left.every((item, i) => sameValue(item, right[i]));
  }
  if (typeof left === "object" && left !== null && typeof right === "object" && right !== null) {
    const leftMap = left as { readonly [member: string]: Decoded };
    const rightMap = right as { readonly [member: string]: Decoded };
    const names = Object.keys(leftMap);
    return names.length === Object.keys(rightMap).length && names.every((name) => Object.hasOwn(rightMap, name) && sameValue(leftMap[name], rightMap[name]));
  }
  return left === right;
}
