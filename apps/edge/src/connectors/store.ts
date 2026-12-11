// What your Sylo keeps about the person's connected accounts in its own storage: flows under way, how recent ones ended, the connections' records
// as it last sealed or read them, removals waiting for keys, and accounts at Composio still to delete. Only envelopes and content-free metadata:
// ids, kinds, levels, times, versions (connectors spec, rules 14, 21, 22 and 76), and which connector each connection is of.
import type { PermissionLevel, RecordBackend } from "@sylo/protocol/connectors/record";
import type { ReturnKind } from "./settings.ts";

// A native flow holds its sealed verifier and, once matched, its sealed code; a Composio flow holds the account its Connect Link made and the
// auth config, and once matched the account and status the callback named: content-free ids.
const FLOWS = `
  CREATE TABLE IF NOT EXISTS connect_flows (
    nonce TEXT PRIMARY KEY,
    connect_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    level TEXT NOT NULL,
    return_kind TEXT NOT NULL CHECK (return_kind IN ('web', 'native')),
    expires INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('consent', 'matched', 'exchanging')),
    verifier BLOB,
    code BLOB,
    backend TEXT NOT NULL DEFAULT 'native' CHECK (backend IN ('native', 'composio')),
    account TEXT,
    auth TEXT,
    returned TEXT,
    status TEXT
  );
`;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS connect_results (
    connect_id TEXT PRIMARY KEY,
    at INTEGER NOT NULL,
    outcome TEXT NOT NULL,
    connection TEXT,
    level TEXT,
    code TEXT
  );
  CREATE TABLE IF NOT EXISTS connections (
    id TEXT PRIMARY KEY,
    version INTEGER NOT NULL,
    envelope BLOB,
    pending INTEGER NOT NULL CHECK (pending IN (0, 1)),
    connector TEXT,
    backend TEXT,
    lapsed INTEGER
  );
  CREATE TABLE IF NOT EXISTS disconnects (connect_id TEXT PRIMARY KEY, connection TEXT NOT NULL, expires INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS composio_deletions (account TEXT PRIMARY KEY, revoke INTEGER NOT NULL CHECK (revoke IN (0, 1)));
`;

/** Every table this store writes, for checks that read all of them. */
export const CONNECTOR_TABLES = ["connect_flows", "connect_results", "connections", "disconnects", "composio_deletions"] as const;

/**
 * A flow waiting for the provider's answer (`consent`), holding its code until a sub-intent comes (`matched`), or being exchanged. A Composio
 * flow's exchange is the check of its account with Composio.
 */
export type Flow = NativeFlow | ComposioFlow;

interface FlowCommon {
  readonly nonce: string;
  readonly connectId: string;
  readonly provider: string;
  readonly level: PermissionLevel;
  readonly returnKind: ReturnKind;
  readonly expires: number;
  readonly state: "consent" | "matched" | "exchanging";
}

export interface NativeFlow extends FlowCommon {
  readonly backend: "native";
  readonly verifier: Uint8Array;
  readonly code: Uint8Array | undefined;
}

/** A flow through Composio: the account its Connect Link made, the auth config, and once matched the account and status the callback named. */
export interface ComposioFlow extends FlowCommon {
  readonly backend: "composio";
  readonly account: string;
  readonly auth: string;
  readonly returned: string | undefined;
  readonly status: string | undefined;
}

/** An account at Composio to delete, and whether its grant is revoked at the provider too. */
export interface PendingDeletion {
  readonly account: string;
  readonly revoke: boolean;
}

/** How a flow or a removal ended: an `account_result` (client protocol, rule 107), kept for the sync of the next 10 minutes. */
export interface Ended {
  readonly connectId: string;
  readonly at: number;
  readonly outcome: "connected" | "disconnected" | "declined" | "expired" | "failed";
  readonly connection?: string;
  readonly level?: PermissionLevel;
  readonly code?: string;
}

/**
 * Which app a connection is of, kept in the clear beside its envelope so the apps can be named without keys: the connector's id, the backend
 * and whether it lapsed. Never its account, label or anything else the record seals.
 */
export interface HeldApp {
  readonly connector: string;
  readonly backend: RecordBackend;
  readonly lapsed: boolean;
}

/** A record's envelope as this object keeps it, with the app it is of. */
export interface Sealed {
  readonly envelope: Uint8Array;
  readonly app: HeldApp;
}

/** A connection's record as this object holds it: the version its envelope is sealed for, or a deletion, and whether the backend has it. */
export interface HeldRecord {
  readonly id: string;
  readonly version: number;
  /** Undefined for a deletion. */
  readonly envelope: Uint8Array | undefined;
  readonly pending: boolean;
  /** Undefined for a deletion, and for an envelope kept before apps were, until it is next opened. */
  readonly app: HeldApp | undefined;
}

/** A removal waiting for a sub-intent to read the record and revoke with. */
export interface WaitingRemoval {
  readonly connectId: string;
  readonly connection: string;
  readonly expires: number;
}

type Row = Record<string, SqlStorageValue>;

export class ConnectorStore {
  readonly #sql: SqlStorage;
  readonly #storage: DurableObjectStorage;
  #watcher: (() => void) | undefined;

  constructor(storage: DurableObjectStorage) {
    this.#storage = storage;
    this.#sql = storage.sql;
    storage.transactionSync(() => {
      widenFlows(this.#sql);
      this.#sql.exec(FLOWS);
      this.#sql.exec(SCHEMA);
      widenConnections(this.#sql);
    });
  }

  /** Calls `listener` after the held connections change (a record kept, named or forgotten): the one who tells a browser's companion which accounts are held. */
  watch(listener: () => void): void {
    this.#watcher = listener;
  }

  addFlow(flow: Flow): void {
    this.#sql.exec(
      "INSERT INTO connect_flows (nonce, connect_id, provider, level, return_kind, expires, state, verifier, code, backend, account, auth) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)",
      flow.nonce,
      flow.connectId,
      flow.provider,
      flow.level,
      flow.returnKind,
      flow.expires,
      flow.state,
      flow.backend === "native" ? buffer(flow.verifier) : null,
      flow.backend,
      flow.backend === "composio" ? flow.account : null,
      flow.backend === "composio" ? flow.auth : null,
    );
  }

  flow(nonce: string): Flow | undefined {
    const row = this.#sql.exec("SELECT * FROM connect_flows WHERE nonce = ?", nonce).toArray()[0];
    return row === undefined ? undefined : flowOf(row);
  }

  /** Flows of `state`, oldest first. */
  flows(state?: Flow["state"]): Flow[] {
    const rows =
      state === undefined
        ? this.#sql.exec("SELECT * FROM connect_flows ORDER BY expires")
        : this.#sql.exec("SELECT * FROM connect_flows WHERE state = ? ORDER BY expires", state);
    return rows.toArray().map(flowOf);
  }

  /** Marks a flow matched, keeping its code sealed: one statement, so a nonce is taken once even across a restart. False when it wasn't waiting. */
  match(nonce: string, now: number, code: Uint8Array | undefined): boolean {
    const matched = this.#sql
      .exec(
        "UPDATE connect_flows SET state = 'matched', code = ? WHERE nonce = ? AND state = 'consent' AND expires > ? RETURNING nonce",
        code === undefined ? null : buffer(code),
        nonce,
        now,
      )
      .toArray();
    return matched.length === 1;
  }

  /** Marks a Composio flow matched with the account and status its callback named: one statement, so a nonce is taken once, as `match` does. */
  matchComposio(nonce: string, now: number, returned: string | undefined, status: string | undefined): boolean {
    const matched = this.#sql
      .exec(
        "UPDATE connect_flows SET state = 'matched', returned = ?, status = ? WHERE nonce = ? AND backend = 'composio' AND state = 'consent' AND expires > ? RETURNING nonce",
        returned ?? null,
        status ?? null,
        nonce,
        now,
      )
      .toArray();
    return matched.length === 1;
  }

  /** Marks a matched flow as being exchanged, its code dropped first: a code goes to the provider at most once. */
  startExchange(nonce: string): boolean {
    return (
      this.#sql.exec("UPDATE connect_flows SET state = 'exchanging', code = NULL WHERE nonce = ? AND state = 'matched' RETURNING nonce", nonce).toArray()
        .length === 1
    );
  }

  /** Ends a flow or a removal: forgets what it kept, and keeps how it ended for the sync. */
  end(ended: Ended, nonce?: string): void {
    this.#storage.transactionSync(() => {
      if (nonce !== undefined) {
        this.#sql.exec("DELETE FROM connect_flows WHERE nonce = ?", nonce);
      }
      this.#sql.exec("DELETE FROM disconnects WHERE connect_id = ?", ended.connectId);
      this.#sql.exec(
        "INSERT OR REPLACE INTO connect_results (connect_id, at, outcome, connection, level, code) VALUES (?, ?, ?, ?, ?, ?)",
        ended.connectId,
        ended.at,
        ended.outcome,
        ended.connection ?? null,
        ended.level ?? null,
        ended.code ?? null,
      );
    });
  }

  /** How the flows and removals that ended after `since` ended, oldest first; older ones are forgotten. */
  endedSince(since: number): Ended[] {
    this.#sql.exec("DELETE FROM connect_results WHERE at <= ?", since);
    return this.#sql
      .exec("SELECT * FROM connect_results ORDER BY at, connect_id")
      .toArray()
      .map((row) => ({
        connectId: text(row.connect_id),
        at: integer(row.at),
        outcome: text(row.outcome) as Ended["outcome"],
        ...(row.connection === null ? {} : { connection: text(row.connection) }),
        ...(row.level === null ? {} : { level: text(row.level) as PermissionLevel }),
        ...(row.code === null ? {} : { code: text(row.code) }),
      }));
  }

  /** Whether a flow or removal of this id is under way or ended lately: a `connectId` names one request. */
  knows(connectId: string): boolean {
    const found = this.#sql.exec(
      "SELECT 1 FROM connect_flows WHERE connect_id = ? UNION SELECT 1 FROM disconnects WHERE connect_id = ? UNION SELECT 1 FROM connect_results WHERE connect_id = ?",
      connectId,
      connectId,
      connectId,
    );
    return found.toArray().length > 0;
  }

  record(id: string): HeldRecord | undefined {
    const row = this.#sql.exec("SELECT * FROM connections WHERE id = ?", id).toArray()[0];
    return row === undefined ? undefined : recordOf(row);
  }

  records(): HeldRecord[] {
    return this.#sql.exec("SELECT * FROM connections ORDER BY id").toArray().map(recordOf);
  }

  /** Keeps a record's envelope at `version` with its app, or its deletion with neither, as waiting for the backend unless it came from there. */
  keep(id: string, version: number, sealed: Sealed | undefined, pending: boolean): void {
    this.#sql.exec(
      "INSERT OR REPLACE INTO connections (id, version, envelope, pending, connector, backend, lapsed) VALUES (?, ?, ?, ?, ?, ?, ?)",
      id,
      version,
      sealed === undefined ? null : buffer(sealed.envelope),
      pending ? 1 : 0,
      sealed?.app.connector ?? null,
      sealed?.app.backend ?? null,
      sealed === undefined ? null : Number(sealed.app.lapsed),
    );
    this.#watcher?.();
  }

  /** Names the app of the envelope kept at `version`, as read from it once opened: for one kept before apps were. */
  describe(id: string, version: number, app: HeldApp): void {
    this.#sql.exec(
      "UPDATE connections SET connector = ?, backend = ?, lapsed = ? WHERE id = ? AND version = ? AND envelope IS NOT NULL",
      app.connector,
      app.backend,
      app.lapsed ? 1 : 0,
      id,
      version,
    );
    this.#watcher?.();
  }

  /** The backend has the version kept: a deletion is forgotten, an envelope kept as the backend's. */
  sent(id: string, version: number): void {
    this.#sql.exec("DELETE FROM connections WHERE id = ? AND version = ? AND envelope IS NULL", id, version);
    this.#sql.exec("UPDATE connections SET pending = 0 WHERE id = ? AND version = ?", id, version);
  }

  forget(id: string): void {
    this.#sql.exec("DELETE FROM connections WHERE id = ?", id);
    this.#watcher?.();
  }

  addRemoval(removal: WaitingRemoval): void {
    this.#sql.exec(
      "INSERT OR REPLACE INTO disconnects (connect_id, connection, expires) VALUES (?, ?, ?)",
      removal.connectId,
      removal.connection,
      removal.expires,
    );
  }

  /** Keeps an account to delete at Composio until Composio says it is gone; kept twice, revoking wins. */
  addDeletion(deletion: PendingDeletion): void {
    this.#sql.exec(
      "INSERT INTO composio_deletions (account, revoke) VALUES (?, ?) ON CONFLICT (account) DO UPDATE SET revoke = max(revoke, excluded.revoke)",
      deletion.account,
      deletion.revoke ? 1 : 0,
    );
  }

  deletions(): PendingDeletion[] {
    return this.#sql
      .exec("SELECT * FROM composio_deletions ORDER BY account")
      .toArray()
      .map((row) => ({ account: text(row.account), revoke: row.revoke === 1 }));
  }

  deleted(account: string): void {
    this.#sql.exec("DELETE FROM composio_deletions WHERE account = ?", account);
  }

  removals(): WaitingRemoval[] {
    return this.#sql
      .exec("SELECT * FROM disconnects ORDER BY expires")
      .toArray()
      .map((row) => ({ connectId: text(row.connect_id), connection: text(row.connection), expires: integer(row.expires) }));
  }
}

function flowOf(row: Row): Flow {
  const common: FlowCommon = {
    nonce: text(row.nonce),
    connectId: text(row.connect_id),
    provider: text(row.provider),
    level: text(row.level) as PermissionLevel,
    returnKind: text(row.return_kind) as ReturnKind,
    expires: integer(row.expires),
    state: text(row.state) as Flow["state"],
  };
  if (row.backend === "composio") {
    return {
      ...common,
      backend: "composio",
      account: text(row.account),
      auth: text(row.auth),
      returned: optionalText(row.returned),
      status: optionalText(row.status),
    };
  }
  return { ...common, backend: "native", verifier: bytes(row.verifier), code: row.code === null || row.code === undefined ? undefined : bytes(row.code) };
}

/**
 * A flows table made before Composio flows required a verifier and named no backend: it is made again in the new shape, its rows kept as native
 * flows, once. SQLite can't drop a column's NOT NULL in place.
 */
function widenFlows(sql: SqlStorage): void {
  const columns = sql
    .exec("PRAGMA table_info(connect_flows)")
    .toArray()
    .map((column) => column.name);
  if (columns.length === 0 || columns.includes("backend")) {
    return;
  }
  sql.exec("ALTER TABLE connect_flows RENAME TO connect_flows_old");
  sql.exec(FLOWS);
  sql.exec(
    "INSERT INTO connect_flows (nonce, connect_id, provider, level, return_kind, expires, state, verifier, code) SELECT nonce, connect_id, provider, level, return_kind, expires, state, verifier, code FROM connect_flows_old",
  );
  sql.exec("DROP TABLE connect_flows_old");
}

/** A connections table made before apps were kept: their columns added, empty, for the next opening of each envelope to fill. */
function widenConnections(sql: SqlStorage): void {
  const columns = new Set(
    sql
      .exec("PRAGMA table_info(connections)")
      .toArray()
      .map((column) => column.name),
  );
  for (const [column, type] of [
    ["connector", "TEXT"],
    ["backend", "TEXT"],
    ["lapsed", "INTEGER"],
  ] as const) {
    if (!columns.has(column)) {
      sql.exec(`ALTER TABLE connections ADD COLUMN ${column} ${type}`);
    }
  }
}

function optionalText(value: SqlStorageValue | undefined): string | undefined {
  return value === null || value === undefined ? undefined : text(value);
}

function recordOf(row: Row): HeldRecord {
  return {
    id: text(row.id),
    version: integer(row.version),
    envelope: row.envelope === null || row.envelope === undefined ? undefined : bytes(row.envelope),
    pending: row.pending === 1,
    app:
      row.envelope === null || row.envelope === undefined || typeof row.connector !== "string"
        ? undefined
        : { connector: row.connector, backend: row.backend === "composio" ? "composio" : "native", lapsed: row.lapsed === 1 },
  };
}

function buffer(value: Uint8Array): ArrayBuffer {
  return value.slice().buffer;
}

function bytes(value: SqlStorageValue | undefined): Uint8Array {
  if (!(value instanceof ArrayBuffer)) {
    throw new TypeError("expected a blob column");
  }
  return new Uint8Array(value);
}

function integer(value: SqlStorageValue | undefined): number {
  if (typeof value !== "number") {
    throw new TypeError("expected an integer column");
  }
  return value;
}

function text(value: SqlStorageValue | undefined): string {
  if (typeof value !== "string") {
    throw new TypeError("expected a text column");
  }
  return value;
}
