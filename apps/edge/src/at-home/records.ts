// The records of a Sylo that lives on the person's own computer: kept in its object's own SQLite, with the backend's semantics (backend API
// spec, rules 30 to 46) so the outbox, the history's restore and the Files desk work unchanged. Each row is an envelope or content-free
// metadata (a scope, a kind, an id made at random, a version, a time), as the backend's database is. Of the checks that guard the backend
// from writers it doesn't trust, rule 35's envelope, context and authentication are made; rule 33's writable epoch, the intent's scopes and
// rules 57 to 59's budget and log are not: the home's writers are this object and, through the channel, the person's devices, and which of
// those checks a device's write gets is the home spec's.

import { type changeSchema, MAX_CHANGESET_BYTES, postChangesetBodySchema } from "@sylo/protocol/api/routes";
import { encodeBase64url } from "@sylo/protocol/base64url";
import { MEMORY_KINDS } from "@sylo/protocol/client/drive";
import type { BackendAnswer, Conflict, RecordAnswer, RecordsPage } from "../sylo-backend.ts";
import { diskLow } from "./disk.ts";

/** What a deletion or a tombstone counts, as the backend counts one kept for good (backend API spec, rule 79). */
export const DELETION_BYTES = 256;

/** The bytes a part of the home's store holds by the backend's count, with the shares the Drive's bar names (backend API spec, rule 145). */
export interface StoredBytes {
  readonly used: number;
  readonly memory: number;
  readonly files: number;
}

/** How long a changeset's key is kept with its answer, as the backend keeps it at least (rule 42): a retry within it gets the first answer. */
export const CHANGESET_KEPT_MS = 7 * 86_400_000;
/** How long the change feed is kept, as the backend keeps it at least (rule 46). */
export const CHANGES_KEPT_MS = 30 * 86_400_000;
const MAX_LIST = 100;
const MAX_CHANGES_PAGE = 1000;
const MAX_CHANGESETS_READ = 1000;

/** The tables this store keeps, for the package that carries a Sylo's storage and for the tests that read every row. */
export const RECORD_TABLES = ["home_records", "home_changesets", "home_changes"] as const;

/** What an envelope's header says for rule 35's checks that need no key: its context and whether it is authenticated, or the core's code. */
export type EnvelopeContext =
  | { readonly ok: true; readonly ctx: Readonly<Record<string, unknown>>; readonly auth: boolean }
  | { readonly ok: false; readonly code: string };

/** One change of the change feed (rule 46): never an envelope. */
export interface FeedChange {
  readonly cursor: number;
  readonly scope: string;
  readonly kind: string;
  readonly id: string;
  readonly version: number;
  readonly at: number;
  readonly deleted?: true;
}

export interface ChangesPage {
  readonly changes: readonly FeedChange[];
  readonly latest: number;
  readonly next?: number;
}

type Change = ReturnType<typeof changeSchema.parse>;

type Refusal = { readonly ok: false; readonly status: number; readonly code: string; readonly detail?: string; readonly conflicts?: readonly Conflict[] };

function refused(status: number, code: string, extra: { readonly detail?: string; readonly conflicts?: readonly Conflict[] } = {}): Refusal {
  return { ok: false, status, code, ...extra };
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((byte, index) => byte === b[index]);
}

function bytesOf(value: unknown): Uint8Array {
  if (value instanceof ArrayBuffer) {
    return new Uint8Array(value);
  }
  throw new Error("a stored value isn't bytes");
}

export class LocalRecords {
  readonly #storage: DurableObjectStorage;
  readonly #context: (envelope: Uint8Array) => EnvelopeContext;
  readonly #now: () => number;

  /** `context` decodes an envelope's header, without a key (crypto objects rule 48), for rule 35's first two checks. */
  constructor(storage: DurableObjectStorage, context: (envelope: Uint8Array) => EnvelopeContext, now: () => number = Date.now) {
    this.#storage = storage;
    this.#context = context;
    this.#now = now;
    const sql = storage.sql;
    sql.exec(
      "CREATE TABLE IF NOT EXISTS home_records (scope TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL, at INTEGER NOT NULL, envelope BLOB, PRIMARY KEY (scope, kind, id))",
    );
    sql.exec("CREATE TABLE IF NOT EXISTS home_changesets (id TEXT PRIMARY KEY, digest BLOB NOT NULL, cursor INTEGER NOT NULL, at INTEGER NOT NULL)");
    sql.exec(
      "CREATE TABLE IF NOT EXISTS home_changes (cursor INTEGER NOT NULL, place INTEGER NOT NULL, scope TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL, at INTEGER NOT NULL, deleted INTEGER NOT NULL, PRIMARY KEY (cursor, place))",
    );
  }

  /**
   * Applies a changeset all or nothing (rules 37 to 40), its body exactly as the outbox keeps it: the same key and bytes again are answered as
   * the first time, the same key with other bytes is `id_reused`, and a version that doesn't follow is `version_conflict` with every such change.
   */
  async changeset(body: Uint8Array): Promise<BackendAnswer<{ readonly cursor: number; readonly at: number }>> {
    let json: unknown;
    try {
      // biome-ignore lint/style/useNamingConvention: the decoder's own option names
      json = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(body));
    } catch {
      return refused(400, "invalid_request");
    }
    const parsed = postChangesetBodySchema.safeParse(json);
    if (!parsed.success) {
      return refused(400, "invalid_request");
    }
    const { changes } = parsed.data;
    const id = encodeBase64url(parsed.data.id);
    // The body's own hash, to know a retry byte for byte (rule 39, step 1), not Sylo protocol crypto.
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", body));
    return this.#storage.transactionSync(() => {
      const applied = this.#storage.sql.exec("SELECT digest, cursor, at FROM home_changesets WHERE id = ?", id).toArray()[0];
      if (applied !== undefined) {
        return sameBytes(bytesOf(applied.digest), digest)
          ? { ok: true as const, body: { cursor: Number(applied.cursor), at: Number(applied.at) } }
          : refused(409, "id_reused");
      }
      const refusal = this.#checkChanges(changes) ?? this.#conflicts(changes) ?? this.#room(changes);
      return refusal ?? { ok: true as const, body: this.#apply(id, digest, changes) };
    });
  }

  /** Rule 39's second step at home: each put's envelope (rule 35). A re-wrap is refused: your Sylo sends none, and a device's is the home spec's. */
  #checkChanges(changes: readonly Change[]): Refusal | undefined {
    for (const change of changes) {
      if (change.op === "rewrap") {
        return refused(400, "invalid_request");
      }
      if (change.op === "put") {
        const checked = this.#checkEnvelope(change.envelope, (ctx) => isContextOf(ctx, change));
        if (checked !== undefined) {
          return checked;
        }
      }
    }
    return undefined;
  }

  /** Rule 38 for every change: its version follows its record's newest, and a delete has an envelope to delete. */
  #conflicts(changes: readonly Change[]): Refusal | undefined {
    const conflicts: Conflict[] = [];
    changes.forEach((change, index) => {
      const stored = this.#storage.sql
        .exec("SELECT version, envelope FROM home_records WHERE scope = ? AND kind = ? AND id = ?", change.scope, change.kind, change.id)
        .toArray()[0];
      const newest = stored === undefined ? 0 : Number(stored.version);
      const deletable = stored !== undefined && stored.envelope !== null;
      if (change.version !== newest + 1 || (change.op === "delete" && !deletable)) {
        conflicts.push({ index, version: newest });
      }
    });
    return conflicts.length > 0 ? refused(409, "version_conflict", { conflicts }) : undefined;
  }

  /**
   * Rule 36 of the home spec while the agent says the drive is under its line (rule 47), where the backend's quota step is: only a changeset that frees
   * space goes, its puts' envelopes no larger than those it replaces or deletes, so a delete always does.
   */
  #room(changes: readonly Change[]): Refusal | undefined {
    if (!diskLow(this.#storage.kv)) {
      return undefined;
    }
    let held = 0;
    let adding = 0;
    for (const change of changes) {
      const stored = this.#storage.sql
        .exec("SELECT length(envelope) AS bytes FROM home_records WHERE scope = ? AND kind = ? AND id = ?", change.scope, change.kind, change.id)
        .toArray()[0];
      held += Number(stored?.bytes ?? 0);
      adding += change.op === "put" ? change.envelope.length : 0;
    }
    return adding > held ? refused(507, "disk_full") : undefined;
  }

  /** Applies checked changes at once, under the next cursor, and keeps the key's answer; lets keys and changes past their time go. */
  #apply(id: string, digest: Uint8Array, changes: readonly Change[]): { readonly cursor: number; readonly at: number } {
    const at = this.#now();
    const cursor = this.#latest() + 1;
    changes.forEach((change, place) => {
      const envelope = change.op === "put" ? change.envelope : null;
      this.#storage.sql.exec(
        "INSERT INTO home_records (scope, kind, id, version, at, envelope) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (scope, kind, id) DO UPDATE SET version = excluded.version, at = excluded.at, envelope = excluded.envelope",
        change.scope,
        change.kind,
        change.id,
        change.version,
        at,
        envelope,
      );
      this.#storage.sql.exec(
        "INSERT INTO home_changes (cursor, place, scope, kind, id, version, at, deleted) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        cursor,
        place,
        change.scope,
        change.kind,
        change.id,
        change.version,
        at,
        change.op === "delete" ? 1 : 0,
      );
    });
    this.#storage.sql.exec("INSERT INTO home_changesets (id, digest, cursor, at) VALUES (?, ?, ?, ?)", id, digest, cursor, at);
    this.#storage.sql.exec("DELETE FROM home_changesets WHERE at < ?", at - CHANGESET_KEPT_MS);
    this.#storage.sql.exec("DELETE FROM home_changes WHERE at < ? AND cursor < ?", at - CHANGES_KEPT_MS, cursor);
    return { cursor, at };
  }

  /**
   * Takes a record the backend holds as it holds it, its version and envelope unchanged (the home spec, rule 50's `sweep`): `held` when the
   * store holds that version or a newer one, `taken` once written with its change in the feed, or rule 35's refusal of its envelope.
   */
  take(record: {
    readonly scope: string;
    readonly kind: string;
    readonly id: string;
    readonly version: number;
    readonly at: number;
    readonly envelope: Uint8Array;
  }): "taken" | "held" | Refusal {
    const stored = this.#storage.sql
      .exec("SELECT version FROM home_records WHERE scope = ? AND kind = ? AND id = ?", record.scope, record.kind, record.id)
      .toArray()[0];
    if (stored !== undefined && Number(stored.version) >= record.version) {
      return "held";
    }
    if (diskLow(this.#storage.kv)) {
      return refused(507, "disk_full");
    }
    const change = { op: "put" as const, scope: record.scope, kind: record.kind, id: record.id, version: record.version, envelope: record.envelope };
    const refusal = this.#checkEnvelope(record.envelope, (ctx) => isContextOf(ctx, change));
    if (refusal !== undefined) {
      return refusal;
    }
    this.#storage.transactionSync(() => {
      const cursor = this.#latest() + 1;
      this.#storage.sql.exec(
        "INSERT INTO home_records (scope, kind, id, version, at, envelope) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT (scope, kind, id) DO UPDATE SET version = excluded.version, at = excluded.at, envelope = excluded.envelope",
        record.scope,
        record.kind,
        record.id,
        record.version,
        record.at,
        record.envelope,
      );
      this.#storage.sql.exec(
        "INSERT INTO home_changes (cursor, place, scope, kind, id, version, at, deleted) VALUES (?, 0, ?, ?, ?, ?, ?, 0)",
        cursor,
        record.scope,
        record.kind,
        record.id,
        record.version,
        this.#now(),
      );
    });
    return "taken";
  }

  /** A record's newest version (rule 44): `record_not_found` for one never written. */
  getRecord(scope: string, kind: string, id: string): BackendAnswer<RecordAnswer> {
    const row = this.#storage.sql.exec("SELECT version, at, envelope FROM home_records WHERE scope = ? AND kind = ? AND id = ?", scope, kind, id).toArray()[0];
    if (row === undefined) {
      return refused(404, "record_not_found");
    }
    return { ok: true, body: recordOf(scope, kind, id, row) };
  }

  /**
   * One page of the live records of a scope and kind, in increasing order of id as ASCII (rule 45): after `after`, at most `limit`, stopping
   * before its envelopes pass a changeset's bytes but holding at least one, and `next` exactly when a record after the page's last exists.
   */
  listRecords(scope: string, kind: string, after: string | undefined, limit = MAX_LIST): BackendAnswer<RecordsPage> {
    const take = Math.min(Math.max(1, Math.trunc(limit)), MAX_LIST);
    // SQLite's default collation compares TEXT byte for byte, which is ASCII order for id text.
    const rows = this.#storage.sql
      .exec(
        "SELECT id, version, at, envelope FROM home_records WHERE scope = ? AND kind = ? AND envelope IS NOT NULL AND id > ? ORDER BY id LIMIT ?",
        scope,
        kind,
        after ?? "",
        take + 1,
      )
      .toArray();
    const records: RecordAnswer[] = [];
    let bytes = 0;
    for (const row of rows.slice(0, take)) {
      const size = bytesOf(row.envelope).length;
      if (records.length > 0 && bytes + size > MAX_CHANGESET_BYTES) {
        break;
      }
      bytes += size;
      records.push(recordOf(scope, kind, String(row.id), row));
    }
    const last = records.at(-1);
    const more = records.length < rows.length;
    return { ok: true, body: { records, ...(more && last !== undefined ? { next: last.id } : {}) } as RecordsPage };
  }

  /**
   * The bytes the records hold as the backend counts a user's (rules 79 and 145): each record's newest version's envelope, a deletion 256 (this store keeps
   * no size of what a deletion replaced), with the share that is memory (`MEMORY_KINDS` under `core`) and the share that is `files`.
   */
  counted(): StoredBytes {
    const kinds = MEMORY_KINDS.map(() => "?").join(", ");
    const size = `CASE WHEN envelope IS NULL THEN ${DELETION_BYTES} ELSE length(envelope) END`;
    const row = this.#storage.sql
      .exec(
        `SELECT COALESCE(SUM(${size}), 0) AS used, COALESCE(SUM(CASE WHEN scope = 'core' AND kind IN (${kinds}) THEN ${size} ELSE 0 END), 0) AS memory, ` +
          `COALESCE(SUM(CASE WHEN scope = 'files' THEN ${size} ELSE 0 END), 0) AS files FROM home_records`,
        ...MEMORY_KINDS,
      )
      .one();
    return { used: Number(row.used), memory: Number(row.memory), files: Number(row.files) };
  }

  /** The change feed after `after` (rule 46), whole changesets in cursor order; `cursor_expired` for a cursor below what is kept or above the latest. */
  changes(after = 0, limit = MAX_CHANGES_PAGE): BackendAnswer<ChangesPage> {
    const latest = this.#latest();
    const oldest = Number(this.#storage.sql.exec("SELECT MIN(cursor) AS oldest FROM home_changes").one().oldest ?? latest + 1);
    if (after > latest || after < oldest - 1) {
      return refused(409, "cursor_expired");
    }
    const rows = this.#storage.sql
      .exec(
        "SELECT cursor, scope, kind, id, version, at, deleted FROM home_changes WHERE cursor > ? AND cursor <= ? ORDER BY cursor, place",
        after,
        after + MAX_CHANGESETS_READ,
      )
      .toArray();
    const sets = new Map<number, FeedChange[]>();
    for (const row of rows) {
      const cursor = Number(row.cursor);
      const change: FeedChange = {
        cursor,
        scope: String(row.scope),
        kind: String(row.kind),
        id: String(row.id),
        version: Number(row.version),
        at: Number(row.at),
        ...(Number(row.deleted) === 1 ? { deleted: true as const } : {}),
      };
      sets.set(cursor, [...(sets.get(cursor) ?? []), change]);
    }
    const changes: FeedChange[] = [];
    let read: number | undefined;
    for (const [cursor, set] of sets) {
      // Whole changesets only, stopping before `limit` unless the first alone holds more.
      if (read !== undefined && changes.length + set.length > limit) {
        break;
      }
      changes.push(...set);
      read = cursor;
    }
    return { ok: true, body: { changes, latest, ...(read !== undefined && read < latest ? { next: read } : {}) } };
  }

  /** Rule 35's checks a home makes of an envelope it is given: an envelope, with exactly the context its place needs, authenticated. */
  #checkEnvelope(envelope: Uint8Array, fits: (ctx: Readonly<Record<string, unknown>>) => boolean): Refusal | undefined {
    const decoded = this.#context(envelope);
    if (!decoded.ok) {
      return refused(400, "invalid_envelope", { detail: decoded.code });
    }
    if (!fits(decoded.ctx)) {
      return refused(400, "wrong_context");
    }
    return decoded.auth ? undefined : refused(400, "not_authenticated");
  }

  /** The newest cursor given, from the changesets' keys and the feed, either of which may have let older rows go: a cursor is never given twice. */
  #latest(): number {
    const sets = this.#storage.sql.exec("SELECT MAX(cursor) AS latest FROM home_changesets").one().latest;
    const feed = this.#storage.sql.exec("SELECT MAX(cursor) AS latest FROM home_changes").one().latest;
    return Math.max(Number(sets ?? 0), Number(feed ?? 0));
  }
}

/** Whether an envelope's context is exactly the record context of a change's address and version (rule 32), and nothing more. */
function isContextOf(ctx: Readonly<Record<string, unknown>>, change: Change): boolean {
  const { use, scope, kind, id, version, ...rest } = ctx;
  return use === "record" && scope === change.scope && kind === change.kind && id === change.id && version === change.version && Object.keys(rest).length === 0;
}

function recordOf(scope: string, kind: string, id: string, row: Record<string, SqlStorageValue>): RecordAnswer {
  const common = { scope, kind, id, version: Number(row.version), at: Number(row.at) };
  return row.envelope === null ? { ...common, deleted: true } : { ...common, envelope: encodeBase64url(bytesOf(row.envelope)) };
}
