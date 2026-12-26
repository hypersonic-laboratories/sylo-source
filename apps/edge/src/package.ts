// The package: the whole storage of a person's Sylo, sealed, for moving it out and in (crypto objects spec, rules 282 and 283; the home spec,
// rules 11 and 39; the client protocol, rules 958 to 961; backend API spec, rule 162). Every SQLite table and the KV storage, as this object
// holds them (rows already envelopes or content-free metadata), with the storage version, go out as one stream of frames (package-codec.ts),
// cut into parts of at most 32 MiB of data, each a backup sealed with no secret to the current epoch of `core`, so a package is written while
// no key is held. A manifest lists the parts' sizes and hashes and is signed by the home device's background key (the home's backups, a move
// back to the cloud) or by the exporting activation (the cloud's move to a computer). The same code runs in the cloud's object and at home;
// where the parts and the manifest are stored, and who signs the home's manifests, are the caller's (`PackageSink`, `PackageSource`,
// `ManifestSigner`).
//
// At home the store's blobs travel beside the parts as the package's files (crypto objects spec, rule 286; the home spec, rule 45): each blob's
// envelope as the store took it, named by its SHA-256, listed in an unsealed file list the manifest binds, and uploaded once, as the backend
// keeps one copy of each for every package that lists it. A backup is made in two steps there: the runtime writes and sends the parts and the
// list while it holds no key (`preparePackage`), and the computer's agent uploads the files it lacks and signs the manifest itself.
//
// An export reads the storage in one synchronous pass, so the package is one moment of it whatever runs meanwhile, and seals each segment as
// it is cut into this object's own holding table (`package_export`) rather than memory; the parts then go to the sink one at a time from it,
// so an export holds about one part, never the package (`preparePackage`). The manifest lists each part's size and hash, kept as it is sent.
//
// Import takes a package in place of this storage, whole or not at all: the core checks the manifest against this object's own pinned chain,
// for its own account, once, and opens the parts one at a time in pieces, which are checked and held apart from the live storage; only once
// every part opened is the storage replaced, in one transaction, so an import holds about one part and what a piece of it opened to. The storage version an importer takes
// is the signed manifest's, never the data's own word, and a newer one than this code's is refused (`refused`, the home spec's rule 39). An
// older one is taken as it was written and brought forward: first by the steps in `MIGRATIONS`, then, as the object restarts, by each desk's
// own setup, which makes its tables and adds its columns on any storage it finds, as it does on a storage the last release left.

import type { BackupSealer, Empty, PackageFile, PackageFileList, PackagePartSum, Result } from "@sylo/crypto";
import { packageFileId } from "@sylo/protocol/api/routes";
import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { type KeptBlob, keptBlobs, keptBlobsOf } from "./at-home/blobs.ts";
import { HOME_DISK_KEY } from "./at-home/disk.ts";
import { OWN_CHAT_KEY_PREFIX, OWN_CHAT_TABLES } from "./chat/own-store.ts";
import { SCHEMA_STAMP_KEY } from "./migrate-once.ts";
import {
  ByteReader,
  ByteWriter,
  FRAME,
  type FrameKind,
  jsonPayload,
  PackageFormatError,
  readJson,
  readKvValue,
  readSqlValue,
  type TypedSqlValue,
  typedSqlValue,
  writeFrame,
  writeKvValue,
  writeSqlValue,
} from "./package-codec.ts";
import { PEER_KEY_PREFIX, UNLINKED_KEY } from "./peer-store.ts";

/**
 * The version of this object's storage layout: the tables, their columns and indexes every desk makes. A package carries it, the runtime's
 * `home_hello` tells it to the relay (the home spec, rule 4), and an importer refuses a newer one. Any change to a table of the person's Sylo
 * raises it by one, saves the new layout beside the old in `package-fixtures/`, and gives the old version its step in `MIGRATIONS` if the
 * desks' own setup can't bring it forward alone (package-layout.test.ts fails until it is done).
 */
export const STORAGE_VERSION = 42;

/** The format of the frames inside the parts, which the header says; this code reads only its own. */
const FORMAT = 1;

/**
 * Steps from one storage version to the next that the desks' own setup can't take (a table renamed, a value rewritten), keyed by the version
 * they start from, run in the import's transaction after the package's tables are written. From 34 and from 35: the session log's tables, where it had none or lacked the anchor's.
 * Nothing writes those tables any more; a package that carries them is still taken in, and the tables stay in place, unread.
 */
const MIGRATIONS: Readonly<Record<number, (sql: SqlStorage) => void>> = Object.freeze({ 34: makeSessionLogTables, 35: makeSessionLogTables });

/** The tables of the retired session log, as storage layouts 35 and 36 hold them: made so a package of those layouts is read into a layout that has them. */
export function makeSessionLogTables(sql: Pick<SqlStorage, "exec">): void {
  sql.exec(`
    CREATE TABLE IF NOT EXISTS pi_log_rows (
      seq INTEGER PRIMARY KEY,
      size INTEGER NOT NULL,
      due INTEGER,
      sealed BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS pi_log_meta (
      slot TEXT PRIMARY KEY CHECK (slot IN ('head', 'snapshot')),
      seq INTEGER NOT NULL,
      sealed BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS pi_log_anchor (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      seq INTEGER NOT NULL
    );
  `);
}

/** How a package is cut: at most 32 MiB of data a part and 1 MiB a segment, as the core takes them (crypto objects spec, rules 232 and 282). */
export interface PackageLimits {
  readonly part: number;
  readonly segment: number;
}

export const PACKAGE_LIMITS: PackageLimits = Object.freeze({ part: 33_554_432, segment: 1_048_576 });

/** The most parts a manifest lists (rule 283). */
const MAX_PARTS = 1024;

/**
 * This object's own, never a package's: the pinned chain, which an importer checks the manifest against and keeps; a relay's mailbox, which
 * holds what a device left for its computer (src/home/relay.ts); a relay's calls of the computer's Sylo, what it holds of them for the computer
 * and the counts its checks keep (src/home/calls.ts); the roots a home registered, the registrar's record as the backend's is in the cloud
 * (src/at-home/intents.ts); an import's holding table and an export's, while one runs; what a Sylo back from a computer has yet to put back
 * or set aside (src/home/back.ts), which its import keeps; its own count of the packages it made, which goes on past a restore; and a dev user's id, a name
 * a package must never give an object; and the copies of "On its own" logins (src/pod-logins.ts, client protocol rule 1092), which a device made from its Vault and
 * puts again at its next session, so a restored or moved object holds none until it does, and the day's count of logins made (`pod_makes`), which a restore starts again;
 * and what the route between two people's Sylos keeps (src/peers.ts, the people spec's rules 39 to 45): the blocked, muted and contacts lists, the sealed items other
 * Sylos put here, the ids taken from each sender, the senders' counts, the ids it opened or saw withdrawn and the `hello`s that came; and what waits to be sent (src/peers-outbox.ts, rules 66
 * and 68), made again from the records of `people_items`, which a package does carry. Whoever made a package could write any list or
 * count, so none is carried and none is taken: the importer's own stay, the blocks come back from the backend at the next activation, and a device signs each pin
 * again. Neither exported nor replaced on import. And the person's list of chats with what each is still to be told (src/chat/own-store.ts, the chats spec's rules 8,
 * 15 and 29): it stays with the object the chats call, wherever the Sylo lives.
 */
const OWN_TABLES: readonly string[] = Object.freeze([
  "chain_heads",
  "home_intents",
  "relay_mailbox",
  "relay_tail",
  "relay_call_endings",
  "relay_call_envelopes",
  "relay_call_stops",
  "package_import",
  "package_export",
  "back_records",
  "back_blobs",
  "back_files",
  "back_records_aside",
  "back_blobs_aside",
  "home_blob_places",
  "pod_logins",
  "pod_makes",
  "peer_lists",
  "peer_contacts",
  "peer_items",
  "peer_seen",
  "peer_senders",
  "peer_opened",
  "peer_hellos",
  "peer_records",
  "peer_handed",
  "peer_told_blocks",
  "peer_staged",
  "peer_from_cloud",
  "peer_cards",
  "peer_outbox",
  "peer_waits",
  "peer_withdrawn",
  "peer_forgotten",
  ...OWN_CHAT_TABLES,
]);
/** The table an import holds what a package's parts opened to in, until it replaces the storage from it (`importPackage`). */
export const IMPORT_TABLE = "package_import";
/** The table an export holds its sealed parts in, from its one read of the storage until each is sent (`preparePackage`). */
export const EXPORT_TABLE = "package_export";
/** The count of packages this object made, for each manifest's `seq` (rule 283). */
export const PACKAGE_SEQ_KEY = "package.seq";
/**
 * The record of a move in at home (the home spec, rule 50): the statement's id, the package taken and its tail, which an import of the tail
 * keeps and a backup never carries.
 */
export const HOME_MOVE_KEY = "home.move";
/**
 * Prefixes of keys that are this object's own. `move.`: the cloud's own record of a move to a computer (./home/move.ts): its state, the
 * newest statement taken, the packages left to delete. `chain.` and `rotations.`: what the object derives from the chain it verified
 * itself, or counts against it (the rotation record of crypto objects rule 342, the count of rotations ended for): whoever made a
 * package could write any value, so none is carried and none is taken, and the importer's stay as its own chain made them. The chain's
 * heads, and with them the pin and the trusted set read from them, are the table `chain_heads`, the object's own too (`OWN_TABLES`).
 * `peers.`: what the route between two people's Sylos counts and last read of its own account (src/peers.ts): the day's totals, the sender's reach of the
 * day, the not-opened count, the standing, card and test pairs as last read, and the rotations its pins were signed under. An imported package must never
 * set a limit's count or admit a sender.
 */
const OWN_KEY_PREFIXES: readonly string[] = Object.freeze(["move.", "chain.", "rotations.", PEER_KEY_PREFIX, OWN_CHAT_KEY_PREFIX]);
/** A move back's leave record at home (the home spec, rule 65), the object's own as the move in's record is. */
export const HOME_LEAVE_KEY = "home.leave";
/** The move back's record in the cloud (./home/back.ts), kept over the import it makes. */
const BACK_RECORD_KEY = "back.record";
/**
 * How many rotation heads a storage was ended for (crypto objects spec, rule 341; `Sylo`'s `#rotationOwed`). No package carries it and no
 * import takes it: whoever made the package could write any count, a holder of the old root key who moved the home to a computer of
 * theirs among them. An import deletes the importer's own, so what came in owes every rotation its chain holds.
 */
export const ROTATIONS_ENDED_KEY = "rotations.ended";
/**
 * The devices the head listed when the object last looked at who was removed (`Sylo`'s `#pinMoved`): read from its own verified chain,
 * so no package carries it and no import takes one. A package's list could leave out a device the next head removes, which would then
 * look as if it had never been there. A whole import deletes the importer's: the next look goes by the chain and by who is here.
 */
export const LISTED_DEVICES_KEY = "devices.listed";
const OWN_KEYS: readonly string[] = Object.freeze([
  LISTED_DEVICES_KEY,
  PACKAGE_SEQ_KEY,
  "userId",
  HOME_MOVE_KEY,
  HOME_LEAVE_KEY,
  BACK_RECORD_KEY,
  HOME_DISK_KEY,
  SCHEMA_STAMP_KEY,
  ROTATIONS_ENDED_KEY,
]);

/** Whether `key` is this object's own, never a package's. */
function isOwnKey(key: string): boolean {
  return OWN_KEYS.includes(key) || OWN_KEY_PREFIXES.some((prefix) => key.startsWith(prefix));
}

/** A name the package writes into a statement: SQLite's own tables and the runtime's (`_cf_`) never, and nothing that needs quoting. */
const NAME = /^[A-Za-z][A-Za-z0-9_]{0,127}$/;

/** A package's blob at the backend (rule 162): `pkg-`, the package's id in base64url, `-`, and the part's index, `m` for its manifest or `f`
 * for its file list. A file's is `pkf-` and its hash's (`packageFileId`). */
export function packageBlobId(pkg: Uint8Array, part: number | "m" | "f"): string {
  return `pkg-${encodeBase64url(pkg)}-${part}`;
}

/** What an importer expects of a package (rule 283): its purpose; for a move, the statement it verified; for a move in, the cloud's activation. */
export interface ExpectedPackage {
  /** `back`, a Sylo brought back to the cloud: the home's backup or move, of any statement (crypto objects rule 283). */
  readonly purpose: "backup" | "move" | "back";
  readonly move?: Uint8Array;
  readonly signer?: Uint8Array;
}

/** A manifest as decoded with no check, for what to fetch: the core checks all of it before anything is taken. */
export interface ManifestOutline {
  readonly account: Uint8Array;
  readonly package: Uint8Array;
  readonly parts: number;
  readonly at: number;
  /** Whether it names a file list (`files`, rule 283). */
  readonly files: boolean;
  /** A move's statement, or a drop's head (rule 283's `move`), as signed: what a move back looks for a drop's package by. */
  readonly move?: Uint8Array;
  /** The head it names as `bundle`, as signed. */
  readonly bundle?: Uint8Array;
}

/** What the package needs of the object's keys: the instance holding them (`SyloKeys`) gives each, and no key leaves it. */
export interface PackageKeys {
  /** The account this object is, from its own name. */
  readonly account: Uint8Array;
  /** The id of the newest head this object pinned, which a manifest's `bundle` names. */
  pinnedHead(): Uint8Array | undefined;
  /** Starts part `part` (rule 282): sealed with no secret to the pinned chain's current epoch of `core`. */
  beginPackagePart(input: {
    readonly package: Uint8Array;
    readonly part: number;
  }): Result<{ readonly backupSealer: BackupSealer; readonly header: Uint8Array }>;
  outlineManifest(manifest: Uint8Array): Result<ManifestOutline>;
  /**
   * Checks the manifest against the pinned chain, and the file list, once, and starts opening the package (rules 283 and 288): its parts go to
   * what it gives one piece at a time, and open with the `core` secrets held.
   */
  beginPackage(input: { readonly manifest: Uint8Array; readonly expected: ExpectedPackage; readonly files?: Uint8Array }): Promise<Result<PackageBeingOpened>>;
  /** The file list of a package's files (rule 286), which needs no key. */
  packageFileList(files: readonly PackageFile[]): Result<PackageFileList>;
  /** A file against its entry (rule 286). */
  checkPackageFile(input: { readonly hash: Uint8Array; readonly size: number; readonly bytes: Uint8Array }): Result<Empty>;
}

/**
 * A package whose manifest and file list checked, being opened in the instance that checked them (crypto objects spec, rule 288): what the
 * manifest says, and each part's pieces in turn. What `part` gives is the package's only once `finish` passes; `drop` wipes the part's key.
 */
export interface PackageBeingOpened {
  readonly package: Uint8Array;
  readonly storage: number;
  readonly parts: number;
  readonly files: readonly PackageFile[];
  part(index: number, bytes: Uint8Array): Result<{ readonly data: Uint8Array; readonly done: boolean }>;
  finish(): Result<Empty>;
  drop(): void;
}

/** What a manifest's `files` says (rule 283): the file list's count, the sum of its sizes and its hash. */
export interface FilesSum {
  readonly count: number;
  readonly size: number;
  readonly hash: Uint8Array;
}

/** A manifest to sign (rule 283): each part's length and hash as written and sent, which the signer lists. */
export interface ManifestDraft {
  readonly account: Uint8Array;
  readonly bundle: Uint8Array;
  readonly package: Uint8Array;
  readonly purpose: "backup" | "move";
  readonly move?: Uint8Array;
  readonly seq: number;
  readonly storage: number;
  readonly parts: readonly PackagePartSum[];
  readonly at: number;
  /** The file list's `files`, for a package with files. */
  readonly files?: FilesSum;
}

/**
 * Who signs a manifest: at home, the computer's keeper with the home device's background key; in the cloud, for a move to a computer, this
 * object's activation (`activationSigner`).
 */
export interface ManifestSigner {
  sign(draft: ManifestDraft): Promise<Result<{ readonly manifest: Uint8Array }>>;
}

/** Where a package's blobs go (rule 162's ids): the backend through host or service requests, or a test's map. Rejects when one isn't stored,
 * with a `PackageSinkError` when the backend refused it by a code the caller acts on (`quota_exceeded`). */
export interface PackageSink {
  put(id: string, bytes: Uint8Array): Promise<void>;
}

/** A blob the backend refused, by its code. */
export class PackageSinkError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(`the backend refused a package's blob: ${code}`);
    this.name = "PackageSinkError";
    this.code = code;
  }
}

/** Where an import writes a package's files (rule 45): the home's blob folder, each under its blob's id. Rejects when one isn't written. */
export interface FileSink {
  put(id: string, bytes: Uint8Array): Promise<void>;
  /** Removes files it wrote, or the old storage's that the new one doesn't keep; a file already gone is no failure. */
  remove(ids: readonly string[]): Promise<void>;
}

/** Where a package's blobs come from: undefined for one that isn't there, a rejection when it can't be asked. */
export interface PackageSource {
  get(id: string): Promise<Uint8Array | undefined>;
}

/** What was carried: every table but this object's own, their rows, and the KV entries. */
export interface PackageCounts {
  readonly tables: number;
  readonly rows: number;
  readonly kv: number;
}

/**
 * Why a package wasn't taken. An import whose own storage failed under it says so apart from a package at fault: `disk_full` for a disk with no room left
 * (the home spec, rule 36), `storage_failed` for one that can't be opened, read or written, each with `storage`, the kind of failure, for the logs.
 */
export type PackageRefusal = { readonly ok: false; readonly code: string; readonly storage?: StorageFailure };

/** The failures of the storage itself, each SQLite's result code of that name: never anything of what the storage holds. */
const STORAGE_FAILURES = ["full", "cantopen", "ioerr", "readonly", "corrupt", "notadb", "nomem", "busy", "locked", "perm", "protocol", "nolfs"] as const;
export type StorageFailure = (typeof STORAGE_FAILURES)[number];

// workerd ends a SQLite error's message with its result code, and the extended one after it: "...: SQLITE_IOERR (extended: SQLITE_IOERR_WRITE)".
const SQLITE_CODE = /: SQLITE_([A-Z]+)(?: \(extended: SQLITE_[A-Z_]+\))?$/;

/**
 * The kind of storage failure an error is, or undefined for any other: a constraint, a missing table or a value too big is the package's rows not fitting
 * its own statements. Only the code is read, never the rest of the message, which may quote a value.
 */
export function storageFailure(error: unknown): StorageFailure | undefined {
  const match: RegExpExecArray | null = error instanceof Error ? SQLITE_CODE.exec(error.message) : null;
  const code = match?.[1]?.toLowerCase();
  return STORAGE_FAILURES.find((kind) => kind === code);
}

/** Why the storage's replacement failed: the storage itself, or else the package's rows not fitting their own statements. */
function applyRefusal(error: unknown): PackageRefusal {
  return storageFailure(error) === undefined ? refusal("invalid_object") : storageRefusal(error);
}

/** The refusal of an import its own storage failed, or the error again when it is no failure of the storage. */
function storageRefusal(error: unknown): PackageRefusal {
  const storage = storageFailure(error);
  if (storage === undefined) {
    throw error;
  }
  return { ok: false, code: storage === "full" ? "disk_full" : "storage_failed", storage };
}

export interface ExportedPackage {
  readonly ok: true;
  readonly package: Uint8Array;
  readonly manifest: Uint8Array;
  readonly storage: number;
  readonly seq: number;
  readonly parts: number;
  readonly bytes: number;
  readonly counts: PackageCounts;
}

/** A package written and sent but not yet signed (rule 45): what the agent signs, and the blobs whose files it uploads. */
export interface PreparedPackage {
  readonly ok: true;
  readonly package: Uint8Array;
  readonly storage: number;
  readonly bundle: Uint8Array;
  /** Each part's length and hash, as sent. */
  readonly parts: readonly PackagePartSum[];
  /** The file list and its `files`, for a storage that keeps blobs. */
  readonly list?: PackageFileList;
  /** Each kept blob: its id in the store, its file's hash and size. */
  readonly blobs: readonly KeptBlob[];
  readonly bytes: number;
  readonly counts: PackageCounts;
}

export interface ImportedPackage {
  readonly ok: true;
  readonly package: Uint8Array;
  /** The storage version the package held, which `MIGRATIONS` and the restart bring forward to `STORAGE_VERSION`. */
  readonly storage: number;
  /** When the package was made, by its signer's clock, which a restore names: a backend may serve an older package than the newest. */
  readonly at: number;
  readonly parts: number;
  /** How many files it brought. */
  readonly files: number;
  readonly counts: PackageCounts;
}

/** The package's header, inside the sealed data: it must say what the signed manifest says. */
export interface PackageHeader {
  readonly storage: number;
  readonly package: Uint8Array;
}

/** What the import leaves as the importer has it, beyond this object's own: the move back's relay state, say. */
export interface KeptOnImport {
  readonly tables?: readonly string[];
  readonly kv?: readonly string[];
  /**
   * Only these tables of the package are taken, each in place of this storage's own, and nothing else changes: every other table and every key
   * stays as it is, and no migration runs. A Sylo in the cloud takes a computer's late package's store this way (the client protocol's change
   * `home-drop-sends`).
   */
  readonly only?: readonly string[];
}

class PackageRefused extends Error {
  readonly code: string;

  constructor(code: string) {
    super(`the package was refused: ${code}`);
    this.name = "PackageRefused";
    this.code = code;
  }
}

function refusal(code: string): PackageRefusal {
  return { ok: false, code };
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

/**
 * Whether a bucket holds, or still holds, any blob (`home_blob_places` has a row). Files in a bucket are not in a package, so a move waits
 * until each is back on the computer's disk or gone (the home spec, rule 76).
 */
function placesInUse(storage: DurableObjectStorage): boolean {
  const made = storage.sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'home_blob_places'").toArray().length > 0;
  return made && storage.sql.exec("SELECT 1 FROM home_blob_places LIMIT 1").toArray().length > 0;
}

/**
 * Exports this object's storage as a package and stores it: every part (and the file list), then the manifest, so a manifest found names
 * parts that are there. The storage is read in one synchronous pass, so the package is one moment of it whatever runs meanwhile; the uploads,
 * one part at a time, and the signing come after. `no_chain` before any head is pinned; the core's code when it refuses; a `PackageSinkError`'s code, or
 * `unavailable`, when a blob can't be stored. A package with files needs them at the backend before its manifest, which only the home's
 * agent uploads (rule 45), so this export, the cloud's and a move's, refuses one (`refused`).
 */
export async function exportPackage(input: {
  readonly storage: DurableObjectStorage;
  readonly keys: PackageKeys;
  readonly signer: ManifestSigner;
  readonly sink: PackageSink;
  readonly purpose: "backup" | "move";
  readonly move?: Uint8Array;
  readonly now: () => number;
  readonly limits?: PackageLimits;
}): Promise<ExportedPackage | PackageRefusal> {
  if ((input.purpose === "move") !== (input.move !== undefined)) {
    throw new TypeError("a move's package names its statement, and a backup's names none");
  }
  if (keptBlobs(input.storage).length > 0) {
    return refusal("refused");
  }
  if (input.purpose === "move" && placesInUse(input.storage)) {
    return refusal("places_in_use");
  }
  const prepared = await preparePackage({
    storage: input.storage,
    keys: input.keys,
    sink: input.sink,
    ...(input.limits === undefined ? {} : { limits: input.limits }),
  });
  if (!prepared.ok) {
    return prepared;
  }
  const seq = nextSeq(input.storage);
  const signed = await input.signer.sign({
    account: input.keys.account,
    bundle: prepared.bundle,
    package: prepared.package,
    purpose: input.purpose,
    ...(input.move === undefined ? {} : { move: input.move }),
    seq,
    storage: STORAGE_VERSION,
    parts: prepared.parts,
    at: input.now(),
  });
  if (!signed.ok) {
    return signed;
  }
  const stored = await storeBlob(input.sink, packageBlobId(prepared.package, "m"), signed.manifest);
  if (stored !== undefined) {
    return stored;
  }
  const { parts, bytes, counts } = prepared;
  return { ok: true, package: prepared.package, manifest: signed.manifest, storage: STORAGE_VERSION, seq, parts: parts.length, bytes, counts };
}

/**
 * Writes this object's storage as a package's parts and sends them, and its file list when it keeps blobs, to `sink`, holding no key: the
 * parts sealed to `core`'s public key, the list naming each kept blob's file by the hash its row holds (rule 286). Gives what a manifest
 * signs; no manifest is made or stored here. The home's backups (rule 45) and `exportPackage` start with it.
 *
 * The storage is read in one synchronous pass, so the rows and the blobs they keep are of one moment, and each segment is sealed as it is cut
 * and written into the export's holding table (`package_export`), not kept: the pass holds no more than the segment being cut. Then each part
 * is read back whole, hashed, sent, and its rows deleted, before the next: an export holds about one part, never the package. The holding
 * table is this object's own (never exported, never replaced), holds only the sealed parts the backend is about to hold too, and loses the
 * export's rows at its end whatever the outcome; what an export stopped partway left goes as the object next starts.
 */
export async function preparePackage(input: {
  readonly storage: DurableObjectStorage;
  readonly keys: Pick<PackageKeys, "pinnedHead" | "beginPackagePart" | "packageFileList">;
  readonly sink: PackageSink;
  readonly limits?: PackageLimits;
}): Promise<PreparedPackage | PackageRefusal> {
  const bundle = input.keys.pinnedHead();
  if (bundle === undefined) {
    return refusal("no_chain");
  }
  const pkg = crypto.getRandomValues(new Uint8Array(16));
  const holding = new ExportHolding(input.storage, pkg);
  try {
    let written: { readonly parts: number; readonly counts: PackageCounts };
    let blobs: readonly KeptBlob[];
    try {
      // One synchronous pass: the rows and the blobs they keep are of one moment.
      written = writeFrames(input.storage, input.keys, { storage: STORAGE_VERSION, package: pkg }, input.limits ?? PACKAGE_LIMITS, holding);
      blobs = keptBlobs(input.storage);
    } catch (error) {
      if (error instanceof PackageRefused) {
        return refusal(error.code);
      }
      throw error;
    }
    const list = blobs.length > 0 ? input.keys.packageFileList(blobs.map((blob) => ({ hash: blob.hash, size: blob.size }))) : undefined;
    if (list !== undefined && !list.ok) {
      return list;
    }
    const parts = await sendParts(holding, written.parts, input.sink);
    if (!Array.isArray(parts)) {
      return parts;
    }
    if (list !== undefined) {
      const failed = await storeBlob(input.sink, packageBlobId(pkg, "f"), list.bytes);
      if (failed !== undefined) {
        return failed;
      }
    }
    const bytes = parts.reduce((sum, part) => sum + part.size, 0);
    return {
      ok: true,
      package: pkg,
      storage: STORAGE_VERSION,
      bundle,
      parts,
      ...(list === undefined ? {} : { list }),
      blobs,
      bytes,
      counts: written.counts,
    };
  } finally {
    holding.end();
  }
}

/** Each part in turn from the holding table to the sink: their sizes and hashes in order, or the first refusal. */
async function sendParts(holding: ExportHolding, count: number, sink: PackageSink): Promise<PackagePartSum[] | PackageRefusal> {
  const parts: PackagePartSum[] = [];
  for (let index = 0; index < count; index += 1) {
    const sent = await holding.send(index, sink);
    if (!("hash" in sent)) {
      return sent;
    }
    parts.push(sent);
  }
  return parts;
}

/** One blob into the sink: nothing when stored, else its refusal by the backend's code or `unavailable`. */
async function storeBlob(sink: PackageSink, id: string, bytes: Uint8Array): Promise<PackageRefusal | undefined> {
  try {
    await sink.put(id, bytes);
    return undefined;
  } catch (error) {
    return refusal(error instanceof PackageSinkError ? error.code : "unavailable");
  }
}

/** One more than the last package this object made: kept in its own KV, which no package carries or replaces. */
function nextSeq(storage: DurableObjectStorage): number {
  const last: unknown = storage.kv.get(PACKAGE_SEQ_KEY);
  const seq = (typeof last === "number" && Number.isSafeInteger(last) && last > 0 ? last : 0) + 1;
  storage.kv.put(PACKAGE_SEQ_KEY, seq);
  return seq;
}

/** A move's manifest as an activation signs it: always a move, naming its statement. */
export type MoveManifest = Omit<ManifestDraft, "purpose" | "move"> & { readonly move: Uint8Array };

/** The manifest of a move to a computer, signed by this object's activation (rule 283): the cloud's object exports while no head names a home. */
export function activationSigner(keys: { signManifest(input: MoveManifest): Result<{ readonly manifest: Uint8Array }> }): ManifestSigner {
  return {
    sign: (draft) => {
      const { purpose, move, ...rest } = draft;
      // No activation signs a backup's manifest: only the home device does (rule 283).
      return Promise.resolve(purpose === "move" && move !== undefined ? keys.signManifest({ ...rest, move }) : refusal("invalid_object"));
    },
  };
}

/**
 * Writes the storage into sealed parts in memory, synchronously, as `preparePackage` writes them into its holding table: the tests make
 * packages with it, `header.storage` naming the version the package says it holds (the export gives `STORAGE_VERSION`, and only the tests'
 * fixtures of older layouts give another).
 */
export function writePackage(
  storage: DurableObjectStorage,
  keys: Pick<PackageKeys, "beginPackagePart">,
  header: PackageHeader,
  limits: PackageLimits = PACKAGE_LIMITS,
): { readonly parts: readonly Uint8Array[]; readonly counts: PackageCounts } {
  const held: Uint8Array[][] = [];
  const sink: SegmentSink = {
    put: (part, bytes) => {
      const chunks = held[part] ?? [];
      chunks.push(bytes);
      held[part] = chunks;
    },
  };
  const { counts } = writeFrames(storage, keys, header, limits, sink);
  return { parts: held.map(joined), counts };
}

/** Bytes given in order, as one. */
function joined(chunks: readonly Uint8Array[]): Uint8Array {
  const whole = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  let at = 0;
  for (const chunk of chunks) {
    whole.set(chunk, at);
    at += chunk.length;
  }
  return whole;
}

/**
 * Writes the storage as frames into sealed parts, synchronously: the header, every table with its rows, the indexes, the AUTOINCREMENT marks,
 * the KV entries and the end, each part's header and sealed segments to `sink` as they are cut. Gives how many parts, and what was carried.
 */
function writeFrames(
  storage: DurableObjectStorage,
  keys: Pick<PackageKeys, "beginPackagePart">,
  header: PackageHeader,
  limits: PackageLimits,
  sink: SegmentSink,
): { readonly parts: number; readonly counts: PackageCounts } {
  const out = new FrameWriter(new PartWriter(keys, header.package, limits, sink));
  try {
    return writeStorage(out, storage, header);
  } finally {
    out.parts.abandon();
  }
}

function writeStorage(out: FrameWriter, storage: DurableObjectStorage, header: PackageHeader): { readonly parts: number; readonly counts: PackageCounts } {
  out.emit(FRAME.header, jsonPayload({ format: FORMAT, storage: header.storage, package: encodeBase64url(header.package) }));
  const sql = storage.sql;
  if (sql.exec("SELECT count(*) AS n FROM sqlite_master WHERE type IN ('trigger', 'view')").one().n !== 0) {
    throw new Error("the storage holds a trigger or a view, which the package doesn't carry");
  }
  const tables = packagedTables(storage);
  const rows = tables.reduce((sum, table) => sum + writeTable(out, sql, table), 0);
  writeIndexesAndMarks(out, sql, new Set(tables.map((table) => table.name)));
  let kv = 0;
  for (const [key, value] of storage.kv.list()) {
    if (!isOwnKey(key)) {
      out.values.text(key);
      writeKvValue(out.values, value);
      out.emit(FRAME.kv, out.values.take());
      kv += 1;
    }
  }
  const counts = { tables: tables.length, rows, kv };
  out.emit(FRAME.end, jsonPayload(counts));
  return { parts: out.parts.end(), counts };
}

/** Frames into parts: `values` is where a row or an entry is put together before it is framed. */
class FrameWriter {
  readonly parts: PartWriter;
  readonly values = new ByteWriter();
  readonly #frame = new ByteWriter();

  constructor(parts: PartWriter) {
    this.parts = parts;
  }

  emit(kind: FrameKind, payload: Uint8Array): void {
    writeFrame(this.#frame, kind, payload);
    this.parts.write(this.#frame.take());
  }
}

/** A table's frame, then each of its rows with every value's storage class, in rowid order where it has one; gives how many rows. */
function writeTable(out: FrameWriter, sql: SqlStorage, table: { readonly name: string; readonly sql: string }): number {
  const shape = shapeOf(sql, table.name, table.sql);
  out.emit(FRAME.table, jsonPayload({ name: table.name, sql: table.sql, columns: shape.columns, rowid: shape.rowid }));
  const picked = [...(shape.rowid ? ["rowid"] : []), ...shape.columns.map((column) => `"${column}"`)];
  const query = `SELECT ${picked.map((column) => `typeof(${column}), ${column}`).join(", ")} FROM "${table.name}"${shape.rowid ? " ORDER BY rowid" : ""}`;
  let rows = 0;
  for (const row of sql.exec(query).raw()) {
    for (let at = 0; at < row.length; at += 2) {
      writeSqlValue(out.values, typedSqlValue(row[at], row[at + 1]));
    }
    out.emit(FRAME.row, out.values.take());
    rows += 1;
  }
  return rows;
}

/** The indexes of the tables carried, as the storage made them, and their AUTOINCREMENT marks. */
function writeIndexesAndMarks(out: FrameWriter, sql: SqlStorage, packaged: ReadonlySet<string>): void {
  for (const index of sql.exec("SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL ORDER BY name").toArray()) {
    const table = String(index.tbl_name);
    if (packaged.has(table)) {
      out.emit(FRAME.index, jsonPayload({ name: checkedName(String(index.name)), table, sql: String(index.sql) }));
    }
  }
  if (sql.exec("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'sqlite_sequence'").toArray().length === 0) {
    return;
  }
  for (const mark of sql.exec("SELECT name, seq FROM sqlite_sequence ORDER BY name").toArray()) {
    const name = String(mark.name);
    if (packaged.has(name) && typeof mark.seq === "number") {
      out.emit(FRAME.sequence, jsonPayload({ name, seq: mark.seq }));
    }
  }
}

/** Every table a package carries: all of the storage's but SQLite's own, the runtime's (its KV) and this object's own. */
function packagedTables(storage: DurableObjectStorage): { readonly name: string; readonly sql: string }[] {
  return storage.sql
    .exec(
      "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\' ORDER BY name",
    )
    .toArray()
    .map((row) => ({ name: checkedName(String(row.name)), sql: String(row.sql) }))
    .filter((table) => !OWN_TABLES.includes(table.name));
}

function checkedName(name: string): string {
  if (!NAME.test(name)) {
    throw new Error("a table, column or index whose name the package doesn't carry");
  }
  return name;
}

/** A table's columns in order, and whether its rows carry their rowid: a rowid table whose rowid no column aliases (SQLite's rowid tables). */
function shapeOf(sql: SqlStorage, table: string, statement: string): { readonly columns: readonly string[]; readonly rowid: boolean } {
  const info = sql.exec(`PRAGMA table_info("${table}")`).toArray();
  const columns = info.map((column) => checkedName(String(column.name)));
  const keys = info.filter((column) => Number(column.pk) > 0);
  const aliased = keys.length === 1 && String(keys[0]?.type).toUpperCase() === "INTEGER";
  const withoutRowid = /\bWITHOUT\s+ROWID\b/i.test(statement);
  const named = columns.some((column) => ["rowid", "oid", "_rowid_"].includes(column.toLowerCase()));
  return { columns, rowid: !withoutRowid && !aliased && !named };
}

/** Where a part's bytes go as they are written: its header first, then each sealed segment in order. */
interface SegmentSink {
  put(part: number, bytes: Uint8Array): void;
}

/** The part being written: its index, its sealer, and how many bytes of data it holds so far. */
interface OpenPart {
  readonly index: number;
  readonly sealer: BackupSealer;
  data: number;
}

/**
 * Cuts the frames into segments and parts as they come, sealing each segment at once and giving it to the sink: only the current segment is
 * ever held unsealed, and nothing sealed is kept here.
 */
class PartWriter {
  readonly #keys: Pick<PackageKeys, "beginPackagePart">;
  readonly #package: Uint8Array;
  readonly #limits: PackageLimits;
  readonly #sink: SegmentSink;
  readonly #pending: Uint8Array[] = [];
  #pendingLength = 0;
  #parts = 0;
  #part: OpenPart | undefined;

  constructor(keys: Pick<PackageKeys, "beginPackagePart">, pkg: Uint8Array, limits: PackageLimits, sink: SegmentSink) {
    if (limits.segment < 1 || limits.segment > PACKAGE_LIMITS.segment || limits.part > PACKAGE_LIMITS.part || limits.part % limits.segment !== 0) {
      throw new RangeError("a part holds whole segments, within the core's limits");
    }
    this.#keys = keys;
    this.#package = pkg;
    this.#limits = limits;
    this.#sink = sink;
  }

  write(bytes: Uint8Array): void {
    this.#pending.push(bytes);
    this.#pendingLength += bytes.length;
    while (this.#pendingLength >= this.#limits.segment) {
      this.#segment(this.#cut(this.#limits.segment));
    }
  }

  /** Seals what's left as the last part's last segment, and gives how many parts were written. */
  end(): number {
    if (this.#pendingLength > 0 || this.#part !== undefined || this.#parts === 0) {
      const part = this.#open();
      this.#close(part, this.#cut(this.#pendingLength));
    }
    return this.#parts;
  }

  /** Lets go of a part an export left open as it failed: its key goes, and the core holds nothing of it. */
  abandon(): void {
    this.#part?.sealer.drop();
    this.#part = undefined;
  }

  #cut(length: number): Uint8Array {
    const cut = new Uint8Array(length);
    let filled = 0;
    while (filled < length) {
      const head = this.#pending[0] as Uint8Array;
      const take = Math.min(head.length, length - filled);
      cut.set(head.subarray(0, take), filled);
      filled += take;
      if (take === head.length) {
        this.#pending.shift();
      } else {
        this.#pending[0] = head.subarray(take);
      }
    }
    this.#pendingLength -= length;
    return cut;
  }

  #segment(data: Uint8Array): void {
    const part = this.#open();
    if (part.data + data.length >= this.#limits.part) {
      this.#close(part, data);
      return;
    }
    this.#sink.put(part.index, sealed(part.sealer.seal(data)));
    part.data += data.length;
  }

  #open(): OpenPart {
    if (this.#part !== undefined) {
      return this.#part;
    }
    if (this.#parts >= MAX_PARTS) {
      throw new PackageRefused("too_large");
    }
    const begun = this.#keys.beginPackagePart({ package: this.#package, part: this.#parts });
    if (!begun.ok) {
      throw new PackageRefused(begun.code);
    }
    this.#part = { index: this.#parts, sealer: begun.backupSealer, data: 0 };
    this.#sink.put(this.#part.index, begun.header);
    return this.#part;
  }

  #close(part: OpenPart, data: Uint8Array): void {
    this.#sink.put(part.index, sealed(part.sealer.finish(data)));
    this.#parts += 1;
    this.#part = undefined;
  }
}

/**
 * Drops the export's holding table and whatever an export stopped partway left in it (the object was evicted mid-upload): the object calls
 * it as it starts, before any export of this instance can run.
 */
export function dropExportHolding(storage: DurableObjectStorage): void {
  storage.sql.exec(`DROP TABLE IF EXISTS ${EXPORT_TABLE}`);
}

/**
 * An export's holding table (`package_export`): each part's header and sealed segments, written as they are sealed during the export's one
 * read of the storage, in rows of one segment (at most 1 MiB and its tag) in the order they were cut. Each part is then read back whole, sent
 * and deleted in turn. A segment is never kept once written, so the read holds no more than the segment being cut, and the sends no more
 * than one part. The table holds ciphertext sealed to `core` and nothing else, and is this object's own (`OWN_TABLES`). Exports running at
 * once each keep their own package's rows; the table goes with the last export's end, and the object drops what an export stopped partway
 * left as it next starts (`dropExportHolding`).
 */
class ExportHolding implements SegmentSink {
  readonly #sql: SqlStorage;
  readonly #package: Uint8Array;
  readonly #id: string;

  constructor(storage: DurableObjectStorage, pkg: Uint8Array) {
    this.#sql = storage.sql;
    this.#package = pkg;
    this.#id = encodeBase64url(pkg);
    this.#sql.exec("CREATE TABLE IF NOT EXISTS package_export (n INTEGER PRIMARY KEY, package TEXT NOT NULL, part INTEGER NOT NULL, bytes BLOB NOT NULL)");
  }

  put(part: number, bytes: Uint8Array): void {
    this.#sql.exec(`INSERT INTO ${EXPORT_TABLE} (package, part, bytes) VALUES (?, ?, ?)`, this.#id, part, bytes);
  }

  /**
   * Part `index` read back whole, hashed and sent to `sink` under its blob's id, then its rows deleted: its size and hash, or the sink's
   * refusal; `unavailable` when its rows are gone (the storage was wiped meanwhile).
   */
  async send(index: number, sink: PackageSink): Promise<PackagePartSum | PackageRefusal> {
    const part = this.#part(index);
    if (part === undefined) {
      return refusal("unavailable");
    }
    const hash = await sha256Of(part);
    const failed = await storeBlob(sink, packageBlobId(this.#package, index), part);
    if (failed !== undefined) {
      return failed;
    }
    try {
      this.#sql.exec(`DELETE FROM ${EXPORT_TABLE} WHERE package = ? AND part = ?`, this.#id, index);
    } catch {
      // The storage was wiped meanwhile, the table with it: the next part is refused as `unavailable`.
    }
    return { size: part.length, hash };
  }

  /**
   * Every row of the export goes, and the table with them when no other export holds rows in it: an export writes its first row in the same
   * synchronous pass that makes the table, so an empty table is no running export's.
   */
  end(): void {
    try {
      this.#sql.exec(`DELETE FROM ${EXPORT_TABLE} WHERE package = ?`, this.#id);
      if (this.#sql.exec(`SELECT count(*) AS n FROM ${EXPORT_TABLE}`).one().n === 0) {
        this.#sql.exec(`DROP TABLE ${EXPORT_TABLE}`);
      }
    } catch {
      // The storage was wiped meanwhile, the table with it.
    }
  }

  /** The part's rows joined in their order into one buffer of its size, one row at a time: undefined when none are held. */
  #part(index: number): Uint8Array | undefined {
    let size: number;
    try {
      const held = this.#sql
        .exec(`SELECT count(*) AS n, coalesce(sum(length(bytes)), 0) AS size FROM ${EXPORT_TABLE} WHERE package = ? AND part = ?`, this.#id, index)
        .one();
      if (held.n === 0) {
        return undefined;
      }
      size = Number(held.size);
    } catch {
      return undefined;
    }
    const part = new Uint8Array(size);
    let at = 0;
    for (const row of this.#sql.exec(`SELECT bytes FROM ${EXPORT_TABLE} WHERE package = ? AND part = ? ORDER BY n`, this.#id, index)) {
      const bytes = new Uint8Array(row.bytes as ArrayBuffer);
      part.set(bytes, at);
      at += bytes.length;
    }
    return part;
  }
}

/** The most of a part hashed at once: the hash runs across the part in pieces of this size, so no copy of the whole part is made for it. */
const HASH_PIECE = 1_048_576;

/** A part's SHA-256, taken across it in pieces. */
async function sha256Of(part: Uint8Array): Promise<Uint8Array> {
  const stream = new crypto.DigestStream("SHA-256");
  const writer = stream.getWriter();
  for (let at = 0; at < part.length; at += HASH_PIECE) {
    await writer.write(part.subarray(at, at + HASH_PIECE));
  }
  await writer.close();
  return new Uint8Array(await stream.digest);
}

function sealed(outcome: Result<{ readonly segment: Uint8Array }>): Uint8Array {
  if (!outcome.ok) {
    throw new PackageRefused(outcome.code);
  }
  return outcome.segment;
}

/**
 * Imports a package in place of this storage, whole or not at all, holding no more than one part and what a piece of it opened to (crypto
 * objects spec, rule 288). The core checks the manifest against this object's own pinned chain, for its own account, and the file list when
 * it names one, once; then each part the manifest lists is fetched in turn, and one past them, so a part too many is told (`wrong_package`)
 * as a part missing is (`truncated`), and given to the core in pieces. What the pieces open to is read frame by frame, checked against the
 * format, and kept in this object's holding table (`package_import`) beside the live storage, which nothing touches yet. Then: `refused` for
 * a storage version newer than this code's (by the signed manifest, before any part is fetched), or files with nowhere to write them;
 * `wrong_package` for data whose header says another package or version than the signed manifest, or whose kept blobs aren't exactly the
 * list's files; `invalid_object` for data out of its format; `disk_full` and `storage_failed` when this storage fails under the import, full or
 * unable to be opened or written; `unavailable` when a part or a file can't be fetched or written. Each file is
 * fetched from `source` by its hash, checked by the core and written to `files`; those written that the live storage didn't keep are removed
 * again at any refusal. Only then, in one transaction, is the storage replaced from the holding table, and the old storage's files it doesn't
 * keep removed. The holding table
 * goes at the end, whatever the outcome, and an import that was stopped partway leaves it to the next, which starts it empty. One import at a
 * time: the caller (`Sylo.importPackage`) holds that. The caller restarts the object after, so each desk's setup runs on the storage it took.
 */
export async function importPackage(input: {
  readonly storage: DurableObjectStorage;
  readonly keys: PackageKeys;
  readonly source: PackageSource;
  readonly manifest: Uint8Array;
  readonly expected: ExpectedPackage;
  readonly keep?: KeptOnImport;
  readonly files?: FileSink;
}): Promise<ImportedPackage | PackageRefusal> {
  const outline = input.keys.outlineManifest(input.manifest);
  if (!outline.ok) {
    return outline;
  }
  // Refused at once, before a byte is fetched; the core checks the account again against the pinned chain, with the signature.
  if (!sameBytes(outline.account, input.keys.account)) {
    return refusal("wrong_account");
  }
  let list: Uint8Array | undefined;
  try {
    list = outline.files ? await input.source.get(packageBlobId(outline.package, "f")) : undefined;
  } catch {
    return refusal("unavailable");
  }
  const begun = await input.keys.beginPackage({ manifest: input.manifest, expected: input.expected, ...(list === undefined ? {} : { files: list }) });
  if (!begun.ok) {
    return begun;
  }
  const holding = new Holding(input.storage);
  try {
    if (begun.storage > STORAGE_VERSION) {
      return refusal("refused");
    }
    const read = await readParts(input.source, outline.package, begun, holding);
    if (!read.ok) {
      return read;
    }
    const { summary, kept } = read;
    const before = keptBlobs(input.storage).map((blob) => blob.id);
    const written = await takeFiles(input, kept, new Set(before));
    if (written !== undefined && !written.ok) {
      return written;
    }
    try {
      applyPackage(input.storage, summary, holding, begun.storage, input.keep ?? {});
    } catch (error) {
      // The transaction rolled back, so the storage is as it was: the package's rows didn't fit its own statements, or the storage failed under them.
      await input.files?.remove(written?.ids ?? []).catch(() => undefined);
      return applyRefusal(error);
    }
    const now = new Set(kept.map((blob) => blob.id));
    // An import of some tables alone keeps this storage's other rows, and the files they keep with them.
    if (input.keep?.only === undefined) {
      await input.files?.remove(before.filter((id) => !now.has(id))).catch(() => undefined);
    }
    return { ok: true, package: begun.package, storage: begun.storage, at: outline.at, parts: begun.parts, files: kept.length, counts: summary.counts };
  } finally {
    begun.drop();
    holding.end();
  }
}

/** The most of a part one call to the core takes: far inside an instance's call limit, so a part of any size opens piece by piece. */
const PIECE = 1_048_576;

/**
 * Fetches each part the manifest lists, and one past them, and gives each to the core in pieces; what they open to is read frame by frame
 * and kept in the holding table. Gives what the frames said, and the blobs their rows keep, checked against the signed manifest.
 */
async function readParts(
  source: PackageSource,
  pkg: Uint8Array,
  begun: PackageBeingOpened,
  holding: Holding,
): Promise<{ readonly ok: true; readonly summary: PackageSummary; readonly kept: readonly KeptBlob[] } | PackageRefusal> {
  const frames = new FrameStream();
  const reader = new PackageReader();
  const take = (data: Uint8Array): void => {
    frames.push(data, (kind, payload) => reader.frame(kind, payload));
    holding.put(data);
  };
  try {
    for (let index = 0; index <= begun.parts; index += 1) {
      const part = await fetchPart(source, pkg, index);
      if (part === undefined) {
        if (index < begun.parts) {
          return refusal("truncated");
        }
        break;
      }
      if (!(part instanceof Uint8Array)) {
        return part;
      }
      // The core refuses a part past the list itself (`wrong_package`), as it refuses one out of its place.
      const opened = openPart(begun, index, part, take);
      if (opened !== undefined) {
        return opened;
      }
    }
    const finished = begun.finish();
    if (!finished.ok) {
      return finished;
    }
    frames.end();
    return checkedSummary(reader.end(), begun);
  } catch (error) {
    // The holding table is written as the parts open, so a disk that fills is met here first.
    return error instanceof PackageFormatError ? refusal("invalid_object") : storageRefusal(error);
  }
}

/** Part `index` from the source: undefined for one that isn't there, `unavailable` when it can't be asked. */
async function fetchPart(source: PackageSource, pkg: Uint8Array, index: number): Promise<Uint8Array | PackageRefusal | undefined> {
  try {
    return await source.get(packageBlobId(pkg, index));
  } catch {
    return refusal("unavailable");
  }
}

/** Gives a part to the core in pieces, each piece's data to `take`: nothing when every piece was taken, else the core's refusal. */
function openPart(begun: PackageBeingOpened, index: number, part: Uint8Array, take: (data: Uint8Array) => void): PackageRefusal | undefined {
  for (let at = 0; at === 0 || at < part.length; at += PIECE) {
    const piece = begun.part(index, part.subarray(at, at + PIECE));
    if (!piece.ok) {
      return refusal(piece.code);
    }
    if (piece.data.length > 0) {
      take(piece.data);
    }
  }
  return undefined;
}

/** What the frames said against the signed manifest: its package and version in the header, and the blobs its rows keep its files. */
function checkedSummary(
  summary: PackageSummary,
  begun: PackageBeingOpened,
): { readonly ok: true; readonly summary: PackageSummary; readonly kept: readonly KeptBlob[] } | PackageRefusal {
  if (summary.header.storage !== begun.storage || !sameBytes(summary.header.package, begun.package)) {
    return refusal("wrong_package");
  }
  const kept = keptBlobsOf(summary.keptRows);
  if (kept === undefined) {
    return refusal("invalid_object");
  }
  return sameFiles(kept, begun.files) ? { ok: true, summary, kept } : refusal("wrong_package");
}

/** Whether the blobs a package's rows keep are exactly its list's files: one each, of the same hash and size (rule 286). */
function sameFiles(kept: readonly KeptBlob[], listed: readonly PackageFile[]): boolean {
  const byHash = new Map(listed.map((file) => [encodeBase64url(file.hash), file.size]));
  const hashes = new Set(kept.map((blob) => encodeBase64url(blob.hash)));
  return hashes.size === byHash.size && kept.every((blob) => byHash.get(encodeBase64url(blob.hash)) === blob.size);
}

/**
 * Fetches each kept blob's file by its hash, has the core check it and writes it under the blob's id, one at a time, so no more than one file
 * is held. Nothing to take: undefined. A refusal removes what it wrote that the live storage didn't keep already (`live`): a blob's file is
 * its envelope, the same bytes under the same id, so one the live rows name stays theirs whatever the import does (a move's tail over the
 * files its first package wrote, a restore over a live home). `ids` are those new files alone, for the same reason.
 */
async function takeFiles(
  input: { readonly keys: PackageKeys; readonly source: PackageSource; readonly files?: FileSink },
  kept: readonly KeptBlob[],
  live: ReadonlySet<string>,
): Promise<{ readonly ok: true; readonly ids: readonly string[] } | PackageRefusal | undefined> {
  if (kept.length === 0) {
    return undefined;
  }
  const sink = input.files;
  if (sink === undefined) {
    return refusal("refused");
  }
  const ids: string[] = [];
  const undo = async (code: string): Promise<PackageRefusal> => {
    await sink.remove(ids).catch(() => undefined);
    return refusal(code);
  };
  for (const blob of kept) {
    let bytes: Uint8Array | undefined;
    try {
      bytes = await input.source.get(packageFileId(blob.hash));
    } catch {
      return undo("unavailable");
    }
    if (bytes === undefined) {
      return undo("truncated");
    }
    const checked = input.keys.checkPackageFile({ hash: blob.hash, size: blob.size, bytes });
    if (!checked.ok) {
      return undo(checked.code);
    }
    // Named before it is written, so a file a failed write left half-made is removed with the rest; never one the live storage keeps.
    if (!live.has(blob.id)) {
      ids.push(blob.id);
    }
    try {
      await sink.put(blob.id, bytes);
    } catch {
      return undo("unavailable");
    }
  }
  return { ok: true, ids };
}

/**
 * The holding table: what a package's parts opened to, in rows of at most 1 MiB in the order they opened, kept beside the live storage until
 * the import replaces the storage from it. It holds what the storage itself holds (rows already envelopes or content-free metadata), is this
 * object's own (`OWN_TABLES`: never exported, never replaced), and is made empty at each import's start, so what an import stopped partway
 * left is never read.
 */
class Holding {
  readonly #sql: SqlStorage;
  #rows = 0;

  constructor(storage: DurableObjectStorage) {
    this.#sql = storage.sql;
    this.#sql.exec(`DROP TABLE IF EXISTS ${IMPORT_TABLE}`);
    this.#sql.exec("CREATE TABLE package_import (n INTEGER PRIMARY KEY, data BLOB NOT NULL)");
  }

  get rows(): number {
    return this.#rows;
  }

  put(data: Uint8Array): void {
    for (let at = 0; at < data.length; at += HOLDING_ROW) {
      this.#sql.exec(`INSERT INTO ${IMPORT_TABLE} (n, data) VALUES (?, ?)`, this.#rows, data.slice(at, at + HOLDING_ROW).buffer);
      this.#rows += 1;
    }
  }

  /** Row `n`'s bytes. */
  get(n: number): Uint8Array {
    const data = this.#sql.exec(`SELECT data FROM ${IMPORT_TABLE} WHERE n = ?`, n).one().data;
    if (!(data instanceof ArrayBuffer)) {
      throw new PackageFormatError("a held row that isn't bytes");
    }
    return new Uint8Array(data);
  }

  end(): void {
    this.#sql.exec(`DROP TABLE IF EXISTS ${IMPORT_TABLE}`);
  }
}

/** A holding row's most bytes: under the storage's largest row. */
const HOLDING_ROW = 1_048_576;

/** The largest frame an import reads: past any row or value either storage takes, so a length out of reason is refused, not waited for. */
const MAX_FRAME = 16_777_216;

/** Cuts a stream of bytes, given in chunks cut anywhere, into its frames: a kind, a 4-byte length and that many bytes. */
class FrameStream {
  readonly #chunks: Uint8Array[] = [];
  #length = 0;
  #kind: number | undefined;
  #need = 0;

  push(chunk: Uint8Array, each: (kind: number, payload: Uint8Array) => void): void {
    this.#chunks.push(chunk);
    this.#length += chunk.length;
    for (;;) {
      if (this.#kind === undefined) {
        if (this.#length < 5) {
          return;
        }
        const head = this.#take(5);
        this.#kind = head[0] as number;
        this.#need = new DataView(head.buffer, head.byteOffset, 5).getUint32(1);
        if (this.#need > MAX_FRAME) {
          throw new PackageFormatError("a frame past the largest");
        }
      }
      if (this.#length < this.#need) {
        return;
      }
      const kind = this.#kind;
      this.#kind = undefined;
      each(kind, this.#take(this.#need));
    }
  }

  /** The stream's end: nothing may be left of a frame. */
  end(): void {
    if (this.#kind !== undefined || this.#length > 0) {
      throw new PackageFormatError("bytes that end within a frame");
    }
  }

  #take(count: number): Uint8Array {
    const first = this.#chunks[0] as Uint8Array;
    if (first.length >= count) {
      const taken = first.subarray(0, count);
      this.#chunks[0] = first.subarray(count);
      if (first.length === count) {
        this.#chunks.shift();
      }
      this.#length -= count;
      return taken;
    }
    const taken = new Uint8Array(count);
    let filled = 0;
    while (filled < count) {
      const head = this.#chunks[0] as Uint8Array;
      const take = Math.min(head.length, count - filled);
      taken.set(head.subarray(0, take), filled);
      filled += take;
      if (take === head.length) {
        this.#chunks.shift();
      } else {
        this.#chunks[0] = head.subarray(take);
      }
    }
    this.#length -= count;
    return taken;
  }
}

export interface PlannedTable {
  readonly name: string;
  readonly sql: string;
  readonly columns: readonly string[];
  readonly rowid: boolean;
  readonly rows: TypedSqlValue[][];
}

/** The tables whose rows an import keeps in memory as it reads, for its checks: the home's blobs, against the package's files (rule 45). */
const KEPT_ROWS: readonly string[] = Object.freeze(["home_blobs"]);

/** What a package's frames said, read through once: everything but the rows, the KV values and the indexes' and marks' places. */
interface PackageSummary {
  readonly header: PackageHeader;
  readonly tables: readonly PlannedTable[];
  /** The tables of `KEPT_ROWS`, with their rows. */
  readonly keptRows: readonly PlannedTable[];
  readonly counts: PackageCounts;
}

/** One frame after the header, as the reader took it. */
type ReadFrame =
  | { readonly kind: "table"; readonly table: PlannedTable }
  | { readonly kind: "row"; readonly table: PlannedTable; readonly row: TypedSqlValue[] }
  | { readonly kind: "index"; readonly index: { readonly name: string; readonly table: string; readonly sql: string } }
  | { readonly kind: "sequence"; readonly mark: { readonly name: string; readonly seq: number } }
  | { readonly kind: "kv"; readonly key: string; readonly value: unknown }
  | { readonly kind: "header" | "end" };

/**
 * Reads the frames one at a time, checking each against the format: the header first, the end last and nothing after it, rows only after
 * their table and before the indexes, marks and entries. It keeps the tables' shapes and the counts, never the rows (but `KEPT_ROWS`'), so
 * an import reads a package of any size twice, once to check it and once to write it, in the memory of one frame.
 */
class PackageReader {
  readonly #tables: PlannedTable[] = [];
  readonly #names = new Map<string, PlannedTable>();
  #header: PackageHeader | undefined;
  #end: unknown;
  #ended: boolean = false;
  #rows = 0;
  #kv = 0;
  #after: boolean = false;

  frame(kind: number, payload: Uint8Array): ReadFrame {
    if (this.#ended) {
      throw new PackageFormatError("a frame after the end");
    }
    if (this.#header === undefined) {
      const header = kind === FRAME.header ? readJson(payload) : undefined;
      if (!isRecord(header) || header.format !== FORMAT || !isVersion(header.storage) || typeof header.package !== "string") {
        throw new PackageFormatError("no header of this format");
      }
      this.#header = { storage: header.storage, package: decodeId(header.package) };
      return { kind: "header" };
    }
    switch (kind) {
      case FRAME.end:
        this.#end = readJson(payload);
        this.#ended = true;
        return { kind: "end" };
      case FRAME.table: {
        const table = plannedTable(readJson(payload), this.#names);
        this.#tables.push(table);
        this.#names.set(table.name, table);
        return { kind: "table", table };
      }
      case FRAME.row:
        return this.#row(payload);
      case FRAME.index:
        this.#after = true;
        return { kind: "index", index: plannedIndex(readJson(payload), this.#names) };
      case FRAME.sequence:
        this.#after = true;
        return { kind: "sequence", mark: plannedMark(readJson(payload), this.#names) };
      case FRAME.kv: {
        this.#after = true;
        const entry = new ByteReader(payload);
        const key = entry.text();
        const value = readKvValue(entry);
        if (!entry.done) {
          throw new PackageFormatError("an entry with bytes after its value");
        }
        this.#kv += 1;
        return { kind: "kv", key, value };
      }
      default:
        throw new PackageFormatError("a frame of no kind");
    }
  }

  /** Once every frame was read: the end must match what came before it. */
  end(): PackageSummary {
    const counts = { tables: this.#tables.length, rows: this.#rows, kv: this.#kv };
    const end = this.#end;
    if (this.#header === undefined || !this.#ended || !isRecord(end) || end.tables !== counts.tables || end.rows !== counts.rows || end.kv !== counts.kv) {
      throw new PackageFormatError("an end that doesn't match what came before it");
    }
    const keptRows = this.#tables.filter((table) => KEPT_ROWS.includes(table.name));
    return { header: this.#header, tables: this.#tables.map((table) => ({ ...table, rows: [] })), keptRows, counts };
  }

  #row(payload: Uint8Array): ReadFrame {
    const table = this.#tables.at(-1);
    if (table === undefined || this.#after) {
      throw new PackageFormatError("a row out of place");
    }
    const values = new ByteReader(payload);
    const row = Array.from({ length: table.columns.length + (table.rowid ? 1 : 0) }, () => readSqlValue(values));
    if (!values.done) {
      throw new PackageFormatError("a row of more values than its table's columns");
    }
    if (KEPT_ROWS.includes(table.name)) {
      table.rows.push(row);
    }
    this.#rows += 1;
    return { kind: "row", table, row };
  }
}

function plannedMark(mark: unknown, tables: ReadonlyMap<string, PlannedTable>): { name: string; seq: number } {
  if (!isRecord(mark) || typeof mark.name !== "string" || !tables.has(mark.name) || !Number.isSafeInteger(mark.seq)) {
    throw new PackageFormatError("a mark of no table");
  }
  return { name: mark.name, seq: Number(mark.seq) };
}

function plannedTable(table: unknown, before: ReadonlyMap<string, PlannedTable>): PlannedTable {
  if (!isRecord(table) || typeof table.name !== "string" || typeof table.sql !== "string" || typeof table.rowid !== "boolean") {
    throw new PackageFormatError("a table out of form");
  }
  const name = table.name;
  const columns = table.columns;
  if (
    !NAME.test(name) ||
    OWN_TABLES.includes(name) ||
    before.has(name) ||
    !Array.isArray(columns) ||
    columns.length === 0 ||
    !columns.every((column): column is string => typeof column === "string" && NAME.test(column)) ||
    new Set(columns).size !== columns.length ||
    !isStatement(table.sql, new RegExp(`^CREATE TABLE "?${name}"?\\s*\\(`))
  ) {
    throw new PackageFormatError("a table out of form");
  }
  return { name, sql: table.sql, columns, rowid: table.rowid, rows: [] };
}

function plannedIndex(index: unknown, tables: ReadonlyMap<string, PlannedTable>): { name: string; table: string; sql: string } {
  if (!isRecord(index) || typeof index.name !== "string" || typeof index.table !== "string" || typeof index.sql !== "string") {
    throw new PackageFormatError("an index out of form");
  }
  const { name, table, sql } = index;
  if (!NAME.test(name) || !tables.has(table) || !isStatement(sql, new RegExp(`^CREATE (UNIQUE )?INDEX "?${name}"? ON "?${table}"?\\s*\\(`))) {
    throw new PackageFormatError("an index out of form");
  }
  return { name, table, sql };
}

/** One statement that makes what the frame names and nothing else: no second statement after a semicolon. */
function isStatement(sql: string, opening: RegExp): boolean {
  return opening.test(sql) && !sql.includes(";");
}

/**
 * Replaces the storage with the package's in one transaction: every table but those kept dropped and made again from the package's own
 * statements, then, reading the holding table again frame by frame, its rows put back with their storage classes and rowids, its indexes and
 * AUTOINCREMENT marks, the KV entries but those kept, and `MIGRATIONS` from its version on. Foreign keys are checked once, at the end, so a
 * child's rows may come before its parent's. A failure leaves the storage as it was.
 */
function applyPackage(storage: DurableObjectStorage, summary: PackageSummary, holding: Holding, version: number, keep: KeptOnImport): void {
  const only = keep.only === undefined ? undefined : new Set(keep.only.filter((name) => !OWN_TABLES.includes(name)));
  // With `only`, every table outside it is this storage's own for the import, and every key.
  const keptTables =
    only === undefined
      ? new Set([...OWN_TABLES, ...(keep.tables ?? [])])
      : new Set([...packagedTablesOf(storage), ...summary.tables.map((table) => table.name), ...OWN_TABLES].filter((name) => !only.has(name)));
  const keptKeys = new Set([...OWN_KEYS, ...(keep.kv ?? [])]);
  // A key this object keeps, or one of its own: neither dropped nor taken from the package.
  const kept = (key: string): boolean => only !== undefined || keptKeys.has(key) || isOwnKey(key);
  const sql = storage.sql;
  storage.transactionSync(() => {
    sql.exec("PRAGMA defer_foreign_keys = ON");
    for (const table of referencingFirst(
      sql,
      packagedTablesOf(storage).filter((name) => !keptTables.has(name)),
    )) {
      sql.exec(`DROP TABLE "${table}"`);
    }
    for (const [key] of [...storage.kv.list()].filter(([each]) => !kept(each))) {
      storage.kv.delete(key);
    }
    for (const table of summary.tables.filter((each) => !keptTables.has(each.name))) {
      sql.exec(table.sql);
    }
    const inserts = new Map<string, string>();
    const frames = new FrameStream();
    const reader = new PackageReader();
    const take = (kind: number, payload: Uint8Array): void => applyFrame(storage, reader.frame(kind, payload), { keptTables, keptKey: kept, inserts });
    for (let n = 0; n < holding.rows; n += 1) {
      frames.push(holding.get(n), take);
    }
    frames.end();
    reader.end();
    for (let from = version; from < STORAGE_VERSION && only === undefined; from += 1) {
      MIGRATIONS[from]?.(sql);
    }
    // The tables just replaced may be an older layout, and a package may carry a stamp of its own: the next construction migrates again.
    storage.kv.delete(SCHEMA_STAMP_KEY);
    // The lists that came in may hold the ids of cards this object doesn't keep: they are looked at again.
    storage.kv.delete(UNLINKED_KEY);
    // What came in was ended for no rotation this object can vouch for: the next start ends every one the chain holds. An import of
    // named tables alone (a late drop's store tables) brings no link or grant, and leaves the count as it is.
    if (only === undefined) {
      storage.kv.delete(ROTATIONS_ENDED_KEY);
      storage.kv.delete(LISTED_DEVICES_KEY);
    }
  });
}

/** One frame the reader took into the storage being replaced, but what is kept. */
function applyFrame(
  storage: DurableObjectStorage,
  read: ReadFrame,
  kept: { readonly keptTables: ReadonlySet<string>; readonly keptKey: (key: string) => boolean; readonly inserts: Map<string, string> },
): void {
  const sql = storage.sql;
  switch (read.kind) {
    case "row":
      if (!kept.keptTables.has(read.table.name)) {
        insertRow(sql, kept.inserts, read.table, read.row);
      }
      return;
    case "index":
      if (!kept.keptTables.has(read.index.table)) {
        sql.exec(read.index.sql);
      }
      return;
    case "sequence":
      if (!kept.keptTables.has(read.mark.name)) {
        sql.exec("DELETE FROM sqlite_sequence WHERE name = ?", read.mark.name);
        sql.exec("INSERT INTO sqlite_sequence (name, seq) VALUES (?, ?)", read.mark.name, read.mark.seq);
      }
      return;
    case "kv":
      if (!kept.keptKey(read.key)) {
        storage.kv.put(read.key, read.value);
      }
      return;
    default:
      return;
  }
}

/** One row back into its table, with its storage classes and rowid; one statement made for each shape of row. */
function insertRow(sql: SqlStorage, made: Map<string, string>, table: PlannedTable, row: readonly TypedSqlValue[]): void {
  const shape = `${table.name}:${row.map((value) => value.type).join(",")}`;
  let statement = made.get(shape);
  if (statement === undefined) {
    const columns = [...(table.rowid ? ["rowid"] : []), ...table.columns.map((column) => `"${column}"`)].join(", ");
    statement = `INSERT INTO "${table.name}" (${columns}) VALUES (${row.map(placeholder).join(", ")})`;
    made.set(shape, statement);
  }
  sql.exec(statement, ...row.flatMap(bound));
}

/**
 * Tables in an order where each comes before every table it references: dropped in it, no child is left behind its parent. A cycle, which no
 * table of this object has, ends the order with what is left.
 */
function referencingFirst(sql: SqlStorage, tables: readonly string[]): string[] {
  const parents = new Map(
    tables.map((table) => [
      table,
      new Set(
        sql
          .exec(`PRAGMA foreign_key_list("${table}")`)
          .toArray()
          .map((key) => String(key.table))
          .filter((parent) => parent !== table && tables.includes(parent)),
      ),
    ]),
  );
  const ordered: string[] = [];
  let left = [...tables];
  while (left.length > 0) {
    const free = left.filter((table) => !left.some((other) => other !== table && parents.get(other)?.has(table)));
    const next = free.length > 0 ? free : left;
    ordered.push(...next);
    left = left.filter((table) => !next.includes(table));
  }
  return ordered;
}

function packagedTablesOf(storage: DurableObjectStorage): string[] {
  return storage.sql
    .exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_cf\\_%' ESCAPE '\\'")
    .toArray()
    .map((row) => String(row.name));
}

/** A value's place in an insert, cast so it is stored in its own class whatever the column's affinity would make of a JavaScript number. */
function placeholder(value: TypedSqlValue): string {
  switch (value.type) {
    case "null":
      return "NULL";
    case "integer":
      return "CAST(? AS INTEGER)";
    case "real":
      return "CAST(? AS REAL)";
    default:
      return "?";
  }
}

function bound(value: TypedSqlValue): SqlStorageValue[] {
  switch (value.type) {
    case "null":
      return [];
    case "blob":
      return [value.value.slice().buffer];
    default:
      return [value.value];
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isVersion(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 0xffff_ffff;
}

function decodeId(text: string): Uint8Array {
  const bytes = decodeBase64url(text);
  if (bytes === undefined || bytes.length !== 16) {
    throw new PackageFormatError("a package id that isn't 16 bytes");
  }
  return bytes;
}
