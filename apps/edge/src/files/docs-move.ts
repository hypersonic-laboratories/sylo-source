// The move of the documents, pictures and thumbnails your Sylo makes into `core` blobs at the backend (Drive spec D5, section 2.2 D), one state machine in one module.
// Per person, behind `drive_docs` in this object's own storage, and only where this is a local or staging Sylo: production behaves as it did, and a deployment the edge
// cannot read fails closed, as the app seal does.
//
//   none      nothing was done. The first step tells the backend the account's documents count there now (`put_storage_room docs: "blobs"`), before any blob is put.
//   dual      told. A new version of a body or thumbnail waits as `blob_ok = 0` and is put at the next step; the object copy stays.
//   backfill  the older rows are put too, a batch at a time while `core` is held, each read back and compared by its SHA-256 before it counts (`blob_ok = 1`).
//   flipped   every row was verified: reads come from the blob. The object copies are kept 14 days, then emptied, and only for a verified row.
//
// A rollback inside the 14 days returns to `dual` and tells the backend `docs: "object"`; reads come from the object again, and nothing moves until `resume`.
//
// Never lost, never twice, never none (spec N4, N5): a blob is noted pending before it is put, so a crash leaves it to the orphan sweep; a row is marked verified only
// after the blob was read back and equals it; the flip is made only where no row is unverified; the person's total shows each row's own bytes whichever side holds it, and takes the backend's count of the blobs out (`DocsBackend`);
// and nothing is deleted but the object copy of a verified row in `flipped`, and never for room or money. Logs carry counts and bytes, never a title, an id or a body.
//
// A package carries the object's own tables, and the backend's blobs are not in it: so once the object copies are emptied, a move or a backup would carry a document, a
// picture or a thumbnail with no body. `exportWithBodies` is the one door an export goes through: it holds the sweep, puts each emptied copy back from its blob
// (`hydrate`), refuses the export if one cannot be (`bodiesMissing` is the last word), and lets the normal sweep empty the copies again afterwards.

import { readDeployment } from "../env.ts";
import { drawId } from "../ids.ts";
import type { Log } from "../log.ts";
import type { PackageRefusal } from "../package.ts";
import type { BlobContext } from "../sealed-store.ts";
import type { LiveIntent } from "../sylo-keys.ts";
import { type DocsState, type DocsStoreAccess, padForBlob, unpadFromBlob } from "./docs-pad.ts";
import { sha256Of } from "./file-record.ts";
import type { FileRows } from "./file-rows.ts";
import type { FileBackend } from "./files-desk.ts";

/**
 * Whether the move may run in a deployment: a local or staging Sylo only. Production, a home and a deployment the edge cannot read fail closed, so production behaves as
 * it did until the move is promoted. The one place the object asks (`#newDocsMove` in sylo.ts).
 */
export function docsEnabled(env: { readonly SYLO_ENV?: string | undefined }): boolean {
  const deployment = readDeployment(env.SYLO_ENV);
  return deployment === "local" || deployment === "staging";
}

/** What the object keeps: `{ state, since, hold, flippedAt }`, words and numbers alone. */
export const DOCS_KEY = "drive_docs";
/** How long the object copies stay after the flip, and the window a rollback has. */
export const KEEP_OBJECT_COPIES_MS = 14 * 24 * 60 * 60_000;
/** A batch of the backfill: at most this many rows or bytes of what was sealed, whichever comes first. */
// Small, so one alarm's step stays short on an account with many large documents: every row of a batch is opened, padded and sealed before the step yields.
export const BATCH_ROWS = 4;
export const BATCH_BYTES = 1024 * 1024;
/** The object copies emptied in one step. */
const SWEEP_ROWS = 200;

interface Kept {
  readonly state: DocsState;
  readonly since: number;
  /** Set by a rollback: nothing moves until `resume`. */
  readonly hold: boolean;
  readonly flippedAt: number | undefined;
}

const STATES = ["none", "dual", "backfill", "flipped"] as const;

/**
 * How many rows name a blob and hold no object copy: bodies and thumbnails the sweep emptied. A package made with one would carry an empty body for it, so an export is
 * refused while this is above zero. Reads the tables alone: needs no key and asks the backend nothing.
 */
export function bodiesMissing(storage: DurableObjectStorage): number {
  let missing = 0;
  for (const table of ["artifact_bodies", "artifact_thumbs"]) {
    missing += Number((storage.sql.exec(`SELECT count(*) AS n FROM ${table} WHERE blob IS NOT NULL AND length(sealed) = 0`).one() as { n: number }).n);
  }
  return missing;
}

/**
 * Runs an export so that its package never leaves a document, picture or thumbnail without its body: the sweep is held, every emptied copy is put back from its blob
 * (a refusal when one cannot be read now: `no_session` when no key names `core`, else `unavailable`, both of which the callers try again), and only then, in the same
 * synchronous turn as the start of `run` (whose own pass over the tables is synchronous too), a last count of rows with no body refuses the export, so a package can
 * never carry a hole. Where the move is off (a home, production) there is nothing to put back and the count is zero, so the export is as it was.
 */
export async function exportWithBodies<T extends { readonly ok: boolean }>(
  docs: DocsMove | undefined,
  storage: DurableObjectStorage,
  run: () => Promise<T>,
): Promise<T | PackageRefusal> {
  const release = docs?.hold();
  try {
    const hydrated = docs === undefined ? ({ ok: true } as const) : await docs.hydrate();
    if (!hydrated.ok) {
      return hydrated;
    }
    // No await between this count and the export's one pass over the tables: nothing can empty a copy in between.
    if (bodiesMissing(storage) > 0) {
      return { ok: false, code: "unavailable" };
    }
    return await run();
  } finally {
    release?.();
  }
}

/** A document's blob's context (backend API, rule 47): sealed to `core`. */
export function docBlobContext(blob: string): BlobContext {
  return { use: "blob", scope: "core", id: blob };
}

export interface DocsMoveHost {
  readonly storage: DurableObjectStorage;
  /** Whether this object may move documents at all: a local or staging Sylo with a backend quota, never production. */
  readonly enabled: boolean;
  readonly now: () => number;
  /** A live intent naming `core`, registered with the backend, while `core` is held; else undefined. */
  readonly intent: () => Promise<LiveIntent | undefined>;
  readonly backend: Pick<FileBackend, "putBlob" | "getBlob" | "deleteBlob">;
  /** Tells the backend where the account's documents are held (`put_storage_room docs`, rule 176); true once it took it. */
  readonly tell: (docs: "blobs" | "object") => Promise<boolean>;
  readonly seal: (ctx: BlobContext, plaintext: Uint8Array) => Uint8Array;
  readonly open: (ctx: BlobContext, envelope: Uint8Array) => Uint8Array;
  readonly rows: Pick<FileRows, "pending" | "orphaned" | "adopted" | "orphans" | "verified" | "unverified" | "docBlobHeld" | "docBlobGone">;
  readonly store: DocsStoreAccess;
  readonly log?: Log;
}

/** What a step left: `idle` nothing to do, `more` another step now, `wait` blocked (no keys, the backend out of reach) and to be tried again later. */
export type DocsStep = "idle" | "more" | "wait";

/** What a dev look at the account tells: counts alone. */
export interface DocsStatus {
  readonly state: DocsState;
  readonly hold: boolean;
  readonly unverified: number;
  readonly verified: number;
  readonly flippedAt?: number;
}

interface Waiting {
  readonly table: "artifact_bodies" | "artifact_thumbs";
  readonly id: string;
  readonly record: string;
  readonly rev: number;
  readonly sealed: Uint8Array;
}

/** A row whose object copy was emptied and whose blob is at the backend. */
interface Emptied {
  readonly table: "artifact_bodies" | "artifact_thumbs";
  readonly id: string;
  readonly record: string;
  readonly rev: number;
  readonly blob: string;
}

function bytesOf(value: unknown): Uint8Array {
  return value instanceof ArrayBuffer ? new Uint8Array(value) : (value as Uint8Array);
}

export class DocsMove {
  readonly #host: DocsMoveHost;
  /** A step under way: a second asks nothing of the backend until it ends. */
  #busy: boolean = false;
  /** The exports under way: while any is, the object copies are not emptied. */
  #holds: number = 0;

  constructor(host: DocsMoveHost) {
    this.#host = host;
  }

  /** Whether this object may move documents at all (a local or staging Sylo with a backend quota). */
  on(): boolean {
    return this.#host.enabled;
  }

  /** The state this object is in: `none` always where the move is not allowed. */
  state(): DocsState {
    return this.#host.enabled ? this.#kept().state : "none";
  }

  /** Whether reads come from the blob: flipped, and not rolled back. */
  reading(): boolean {
    return this.state() === "flipped";
  }

  status(): DocsStatus {
    const kept = this.#kept();
    const count = (where: string): number => {
      const sql = this.#host.storage.sql;
      return (
        Number((sql.exec(`SELECT count(*) AS n FROM artifact_bodies WHERE ${where}`).one() as { n: number }).n) +
        Number((sql.exec(`SELECT count(*) AS n FROM artifact_thumbs WHERE ${where}`).one() as { n: number }).n)
      );
    };
    return {
      state: this.state(),
      hold: kept.hold,
      unverified: count("blob_ok = 0"),
      verified: count("blob_ok = 1"),
      ...(kept.flippedAt === undefined ? {} : { flippedAt: kept.flippedAt }),
    };
  }

  /**
   * Whether a step has anything to do now, which is what the object asks before it wakes the alarm for it: a move not begun needs a document to move; one begun
   * needs its rows put and verified, and, a window after the flip, its copies emptied. Never while the move is not allowed or rolled back.
   */
  due(): boolean {
    const kept = this.#kept();
    if (!this.#host.enabled) {
      return false;
    }
    // A blob noted to be deleted (a document deleted, a version replaced, a crash's) stays counted at the backend until a step sweeps it, whatever the state: this wakes
    // the alarm for it, after the flip and in a rollback's hold as before them.
    if (this.#orphansWait()) {
      return true;
    }
    if (kept.hold) {
      return false;
    }
    switch (kept.state) {
      case "none":
        return this.#hasDocuments();
      case "flipped":
        return (
          this.#host.rows.unverified() > 0 ||
          (this.#holds === 0 && kept.flippedAt !== undefined && this.#host.now() >= kept.flippedAt + KEEP_OBJECT_COPIES_MS && this.#copiesKept())
        );
      default:
        return true;
    }
  }

  /** Whether a blob of `core` waits to be deleted now (the sweep's own question). */
  #orphansWait(): boolean {
    return this.#kept().state !== "none" && this.#host.rows.orphans(this.#host.now(), "core").length > 0;
  }

  /** Whether a verified row still holds its object copy. */
  #copiesKept(): boolean {
    const { sql } = this.#host.storage;
    return ["artifact_bodies", "artifact_thumbs"].some(
      (table) => sql.exec(`SELECT 1 FROM ${table} WHERE blob_ok = 1 AND length(sealed) > 0 LIMIT 1`).toArray().length > 0,
    );
  }

  #hasDocuments(): boolean {
    return this.#host.storage.sql.exec("SELECT 1 FROM artifacts LIMIT 1").toArray().length > 0;
  }

  /** When the object copies are due to be emptied, while the machine is flipped: the alarm asks for a wake then. */
  sweepDue(): number | undefined {
    const kept = this.#kept();
    return this.#host.enabled && kept.state === "flipped" && !kept.hold && kept.flippedAt !== undefined ? kept.flippedAt + KEEP_OBJECT_COPIES_MS : undefined;
  }

  /**
   * One step: tells the backend before the first blob, puts a batch of the rows that wait and reads each back, flips when none is unverified, and, a window after
   * the flip, empties the object copies of verified rows. Safe to call again at any time; a crash at any point leaves what the next step finds and finishes.
   */
  async step(): Promise<DocsStep> {
    if (!this.#host.enabled) {
      return "idle";
    }
    if (this.#busy) {
      return "wait";
    }
    this.#busy = true;
    try {
      return await this.#stepOnce();
    } finally {
      this.#busy = false;
    }
  }

  async #stepOnce(): Promise<DocsStep> {
    const kept = this.#kept();
    // Nothing to move before a document exists: the backend is not told, and no intent is asked for.
    if (kept.state === "none" && !kept.hold && !this.#hasDocuments()) {
      return "idle";
    }
    const intent = await this.#host.intent();
    if (intent === undefined) {
      return "wait";
    }
    if (kept.hold) {
      return (await this.#sweepOrphans(intent)) ? "idle" : "wait";
    }
    if (kept.state === "none") {
      return this.#begin();
    }
    const swept = await this.#sweepOrphans(intent);
    this.#copyWords();
    const drained = await this.#drain(intent);
    if (this.#kept().state === "dual") {
      this.#set({ ...this.#kept(), state: "backfill" });
      this.#host.log?.("docs.state", { state: "backfill" });
    }
    if (drained === "failed" || !swept) {
      return "wait";
    }
    return drained === "more" ? "more" : this.#finish();
  }

  /** Tell first: the backend's wall moves before the first blob is put, so the move is never refused for room. */
  async #begin(): Promise<DocsStep> {
    if (!(await this.#host.tell("blobs").catch(() => false))) {
      this.#host.log?.("docs.untold", {});
      return "wait";
    }
    this.#set({ state: "dual", since: this.#host.now(), hold: false, flippedAt: undefined });
    this.#host.log?.("docs.state", { state: "dual" });
    return "more";
  }

  /** Everything is copied: flip once every row is verified, then empty the object copies when the window is past. */
  #finish(): DocsStep {
    if (this.#kept().state === "backfill" && this.#flip()) {
      this.#host.log?.("docs.state", { state: "flipped" });
      return "more";
    }
    return this.#sweepObjectCopies() ? "more" : "idle";
  }

  /**
   * A rollback inside the window: reads come from the object again and the backend is told the documents are in the object (its reserve returns), and nothing moves
   * until `resume`. Refused (false) outside `flipped`, after the window, or when the backend did not take the word.
   */
  async rollback(): Promise<boolean> {
    const kept = this.#kept();
    if (
      !this.#host.enabled ||
      kept.state !== "flipped" ||
      kept.hold ||
      kept.flippedAt === undefined ||
      this.#host.now() >= kept.flippedAt + KEEP_OBJECT_COPIES_MS
    ) {
      return false;
    }
    if (!(await this.#host.tell("object").catch(() => false))) {
      return false;
    }
    this.#set({ state: "dual", since: this.#host.now(), hold: true, flippedAt: undefined });
    this.#host.log?.("docs.state", { state: "dual", hold: true });
    return true;
  }

  /** Ends a rollback's hold: the move starts again from `none`, telling the backend first, and what was verified stays verified. */
  resume(): void {
    if (this.#host.enabled && this.#kept().hold) {
      this.#set({ state: "none", since: this.#host.now(), hold: false, flippedAt: undefined });
    }
  }

  /** A blob's plaintext as a document wrote it, read from the backend and opened; undefined when it cannot be read now. */
  async read(blob: string): Promise<Uint8Array | undefined> {
    const intent = await this.#host.intent();
    if (intent === undefined) {
      return undefined;
    }
    const answer = await this.#host.backend.getBlob(intent, blob);
    if (!answer.ok) {
      return undefined;
    }
    try {
      return unpadFromBlob(this.#host.open(docBlobContext(blob), answer.body));
    } catch {
      return undefined;
    }
  }

  /**
   * Holds the sweep: while any hold stands the object copies are not emptied, so an export's copies stay as `hydrate` put them. Gives the release, which is safe to call
   * twice; the caller asks the alarm for a step after it, since the sweep that was due waits for it.
   */
  hold(): () => void {
    this.#holds += 1;
    let released = false;
    return () => {
      if (!released) {
        released = true;
        this.#holds -= 1;
      }
    };
  }

  /**
   * Puts back the object copy of every row whose copy was emptied and whose blob is at the backend, so an export carries the body: the blob is read (`read`), sealed again
   * under the record and version the row names, opened back and compared by its SHA-256 with what the blob held, and only then written, and only where the row is still the
   * version, with the blob and with the copy empty that it was (a document written again meanwhile is left as it is). Each row is its own commit, so a stop partway leaves
   * what was done. Refused (no_session when no key names `core`, else unavailable) when a row's blob cannot be read or the copy cannot be made; nothing is written for it.
   * Called under `hold`.
   */
  async hydrate(): Promise<{ readonly ok: true } | { readonly ok: false; readonly code: "no_session" | "unavailable" }> {
    const host = this.#host;
    const rows = this.#emptied();
    if (rows.length === 0) {
      return { ok: true };
    }
    if (!host.enabled) {
      // A body with no copy where the move does not run cannot be read back: the export is refused rather than carry a hole.
      return { ok: false, code: "unavailable" };
    }
    if ((await host.intent()) === undefined) {
      return { ok: false, code: "no_session" };
    }
    let put = 0;
    let bytes = 0;
    for (const row of rows) {
      const sealed = await this.#sealedAgain(row);
      if (sealed === undefined) {
        host.log?.("docs.hydrate_failed", { what: row.table === "artifact_bodies" ? "body" : "thumb", put });
        return { ok: false, code: "unavailable" };
      }
      const written = host.storage.transactionSync(
        () =>
          host.storage.sql.exec(
            `UPDATE ${row.table} SET sealed = ? WHERE id = ? AND rev = ? AND blob = ? AND blob_ok = 1 AND length(sealed) = 0`,
            sealed,
            row.id,
            row.rev,
            row.blob,
          ).rowsWritten,
      );
      if (written > 0) {
        put += 1;
        bytes += sealed.length;
      }
    }
    if (put > 0) {
      host.log?.("docs.hydrated", { rows: put, bytes });
    }
    return { ok: true };
  }

  /** A row's object copy made again from its blob, opened back and compared by SHA-256 with what the blob held; undefined when any of it cannot be done now. */
  async #sealedAgain(row: Emptied): Promise<Uint8Array | undefined> {
    const { store } = this.#host;
    // A backend that throws is as unreachable as one that refuses: the export is refused, never failed.
    const payload = await this.read(row.blob).catch(() => undefined);
    if (payload === undefined) {
      return undefined;
    }
    try {
      const sealed = store.sealObject(row.record, row.rev, payload);
      const [mine, theirs] = await Promise.all([sha256Of(payload), sha256Of(store.openObject(row.record, row.rev, sealed))]);
      return mine.length === theirs.length && mine.every((byte, index) => byte === theirs[index]) ? sealed : undefined;
    } catch {
      return undefined;
    }
  }

  /** The rows whose object copy was emptied and whose blob is at the backend: what `hydrate` puts back. */
  #emptied(): Emptied[] {
    const found: Emptied[] = [];
    for (const table of ["artifact_bodies", "artifact_thumbs"] as const) {
      for (const row of this.#host.storage.sql
        .exec(`SELECT id, record, rev, blob FROM ${table} WHERE blob IS NOT NULL AND blob_ok = 1 AND length(sealed) = 0 ORDER BY id`)
        .toArray()) {
        found.push({ table, id: String(row.id), record: String(row.record), rev: Number(row.rev), blob: String(row.blob) });
      }
    }
    return found;
  }

  // --- The steps ---

  /** Puts and verifies up to one batch of the rows that wait, oldest first. `more` when rows remain, `failed` when the backend or a read-back refused. */
  async #drain(intent: LiveIntent): Promise<"done" | "more" | "failed"> {
    const batch = this.#waiting();
    let rows = 0;
    let bytes = 0;
    let outcome: "done" | "more" | "failed" = batch.rest ? "more" : "done";
    for (const row of batch.rows) {
      const moved = await this.#moveOne(intent, row);
      if (moved === "failed") {
        outcome = "failed";
        break;
      }
      if (moved === "moved") {
        rows += 1;
        bytes += row.sealed.length;
      }
    }
    if (rows > 0) {
      this.#host.log?.("docs.moved", { rows, bytes });
    }
    return outcome;
  }

  /** The rows that wait for a verified blob, oldest first, up to one batch; `rest` when more remain than the batch holds. */
  #waiting(): { readonly rows: Waiting[]; readonly rest: boolean } {
    const { sql } = this.#host.storage;
    const rows: Waiting[] = [];
    let bytes = 0;
    let rest = false;
    // Nothing waits once every row is verified, which the totals say in a row; only a move under way reads the tables.
    if (this.#host.rows.unverified() === 0) {
      return { rows, rest };
    }
    for (const table of ["artifact_bodies", "artifact_thumbs"] as const) {
      const found = sql
        .exec(
          `SELECT t.id AS id, t.record AS record, t.rev AS rev, t.sealed AS sealed FROM ${table} t JOIN artifacts a ON a.id = t.id WHERE t.blob_ok = 0 AND length(t.sealed) > 0 ORDER BY a.at, t.id LIMIT ?`,
          BATCH_ROWS + 1,
        )
        .toArray();
      for (const row of found) {
        const sealed = bytesOf(row.sealed);
        if (rows.length >= BATCH_ROWS || (rows.length > 0 && bytes + sealed.length > BATCH_BYTES)) {
          rest = true;
          break;
        }
        rows.push({ table, id: String(row.id), record: String(row.record), rev: Number(row.rev), sealed });
        bytes += sealed.length;
      }
    }
    return { rows, rest };
  }

  async #moveOne(intent: LiveIntent, row: Waiting): Promise<"moved" | "skipped" | "failed"> {
    const host = this.#host;
    let payload: Uint8Array;
    try {
      payload = host.store.openObject(row.record, row.rev, row.sealed);
    } catch {
      // A row that does not open now (no key, or a damaged copy) is left unverified, so the flip waits for it; it is not read again within this step.
      host.log?.("docs.unread", { what: row.table === "artifact_bodies" ? "body" : "thumb" });
      return "skipped";
    }
    const blob = drawId();
    // Noted before the upload: a crash before the row names the blob leaves it for the sweep to find and delete.
    host.rows.pending([blob], host.now(), "core");
    const envelope = host.seal(docBlobContext(blob), padForBlob(payload));
    const answer = await host.backend.putBlob(intent, blob, envelope);
    if (!answer.ok) {
      // A refused blob may have landed with its answer lost: it is deleted, and a delete that fails is retried by the sweep. It was not counted: no answer said the backend holds it.
      host.rows.orphaned([blob], host.now(), "core");
      host.log?.("docs.put_failed", { code: answer.code });
      return "failed";
    }
    // From the put's answer the backend counts the blob, a row naming it or not: the person's total takes it out of the backend's count (`DocsBackend`), at once, so it is never counted twice.
    host.rows.docBlobHeld(blob, envelope.length);
    const verified = await this.#sameAsBlob(intent, blob, payload);
    if (!verified) {
      host.rows.orphaned([blob], host.now(), "core");
      host.log?.("docs.verify_failed", {});
      return "failed";
    }
    const stored = host.storage.transactionSync(() => {
      const written = host.storage.sql.exec(
        `UPDATE ${row.table} SET blob = ?, blob_ok = 1 WHERE id = ? AND rev = ? AND blob_ok = 0`,
        blob,
        row.id,
        row.rev,
      ).rowsWritten;
      if (written > 0) {
        host.rows.adopted(blob);
        // One fewer row waits for the flip. The person's total does not move: the blob was taken out of the backend's count when its put was answered.
        host.rows.verified();
      } else {
        // The document was written again, or deleted, while the blob went up: this blob is no one's, and the sweep deletes it.
        host.rows.orphaned([blob], host.now(), "core");
      }
      return written > 0;
    });
    return stored ? "moved" : "skipped";
  }

  /** Reads the blob back and compares the SHA-256 of what it holds with the row's own: only then is it the backend's count. */
  async #sameAsBlob(intent: LiveIntent, blob: string, payload: Uint8Array): Promise<boolean> {
    const answer = await this.#host.backend.getBlob(intent, blob);
    if (!answer.ok) {
      return false;
    }
    let read: Uint8Array | undefined;
    try {
      read = unpadFromBlob(this.#host.open(docBlobContext(blob), answer.body));
    } catch {
      return false;
    }
    if (read === undefined) {
      return false;
    }
    const [mine, theirs] = await Promise.all([sha256Of(payload), sha256Of(read)]);
    return mine.length === theirs.length && mine.every((byte, index) => byte === theirs[index]);
  }

  /** Deletes the blobs noted to be deleted (a document's replaced or deleted, a crash's, a refused put's). True when none is left that the backend would not take. */
  async #sweepOrphans(intent: LiveIntent): Promise<boolean> {
    const host = this.#host;
    let clean = true;
    for (const blob of host.rows.orphans(host.now(), "core")) {
      const answer = await host.backend.deleteBlob(intent, blob, drawId());
      if (answer.ok) {
        // Of its size the backend counts only the tombstone the delete leaves, which the person's total does not show either.
        host.rows.docBlobGone(blob);
        host.rows.adopted(blob);
      } else {
        clean = false;
      }
    }
    return clean;
  }

  /** Queues the words of the documents that were never copied, a few at a time. */
  #copyWords(): void {
    for (const id of this.#host.store.wordsToCopy(BATCH_ROWS)) {
      this.#host.store.copyWords(id);
    }
  }

  /** The flip, in one step with the count it rests on: only where no row is unverified. */
  #flip(): boolean {
    const { storage } = this.#host;
    return storage.transactionSync(() => {
      // The count is the totals kept as the rows are written (`FileRows.unverified`), one row.
      if (this.#host.rows.unverified() > 0) {
        return false;
      }
      this.#set({ state: "flipped", since: this.#host.now(), hold: false, flippedAt: this.#host.now() });
      return true;
    });
  }

  /** A window after the flip, the object copies of the rows that were verified are emptied (and only theirs). True when more remain to do. */
  #sweepObjectCopies(): boolean {
    const kept = this.#kept();
    if (this.#holds > 0 || kept.state !== "flipped" || kept.hold || kept.flippedAt === undefined || this.#host.now() < kept.flippedAt + KEEP_OBJECT_COPIES_MS) {
      return false;
    }
    const { sql } = this.#host.storage;
    let emptied = 0;
    for (const table of ["artifact_bodies", "artifact_thumbs"]) {
      emptied += sql.exec(
        `UPDATE ${table} SET sealed = X'' WHERE id IN (SELECT id FROM ${table} WHERE blob_ok = 1 AND length(sealed) > 0 LIMIT ?)`,
        SWEEP_ROWS,
      ).rowsWritten;
    }
    if (emptied > 0) {
      this.#host.log?.("docs.swept", { rows: emptied });
    }
    return emptied >= SWEEP_ROWS;
  }

  #kept(): Kept {
    const held: unknown = this.#host.storage.kv.get(DOCS_KEY);
    if (typeof held !== "object" || held === null) {
      return { state: "none", since: 0, hold: false, flippedAt: undefined };
    }
    const { state, since, hold, flippedAt } = held as Record<string, unknown>;
    return {
      state: STATES.find((each) => each === state) ?? "none",
      since: typeof since === "number" ? since : 0,
      hold: hold === true,
      flippedAt: typeof flippedAt === "number" ? flippedAt : undefined,
    };
  }

  #set(kept: Kept): void {
    this.#host.storage.kv.put(DOCS_KEY, {
      state: kept.state,
      since: kept.since,
      hold: kept.hold,
      ...(kept.flippedAt === undefined ? {} : { flippedAt: kept.flippedAt }),
    });
  }
}
