// What your Sylo keeps of custom connectors in its own storage: the records as it last sealed or read them (kinds `custom` and `custom_tools`), and the
// proposals waiting for a person's tap, sealed. Envelopes and times only; nothing here is readable without keys.
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS custom_records (
    id TEXT NOT NULL,
    kind TEXT NOT NULL,
    version INTEGER NOT NULL,
    envelope BLOB,
    pending INTEGER NOT NULL CHECK (pending IN (0, 1)),
    PRIMARY KEY (kind, id)
  );
  CREATE TABLE IF NOT EXISTS custom_proposals (
    id TEXT PRIMARY KEY,
    expires INTEGER NOT NULL,
    envelope BLOB NOT NULL
  );
  CREATE TABLE IF NOT EXISTS custom_flows (
    nonce TEXT PRIMARY KEY,
    connect_id TEXT NOT NULL,
    return_kind TEXT NOT NULL CHECK (return_kind IN ('web', 'native')),
    expires INTEGER NOT NULL,
    state TEXT NOT NULL CHECK (state IN ('consent', 'matched', 'exchanging')),
    issuer TEXT NOT NULL,
    verifier BLOB NOT NULL,
    code BLOB,
    definition BLOB NOT NULL
  );
`;

export interface HeldCustom {
  readonly id: string;
  readonly kind: "custom" | "custom_tools";
  readonly version: number;
  /** Undefined for a deletion the backend has not taken yet. */
  readonly envelope: Uint8Array | undefined;
  readonly pending: boolean;
}

/** A sign-in under way at a custom server: its sealed verifier and definition, and once matched its sealed code. */
export interface CustomFlow {
  readonly nonce: string;
  readonly connectId: string;
  readonly returnKind: "web" | "native";
  readonly expires: number;
  readonly state: "consent" | "matched" | "exchanging";
  readonly issuer: string;
  readonly verifier: Uint8Array;
  readonly code: Uint8Array | undefined;
  readonly definition: Uint8Array;
}

type Row = Record<string, SqlStorageValue>;

const bytes = (value: SqlStorageValue | undefined): Uint8Array | undefined => (value instanceof ArrayBuffer ? new Uint8Array(value) : undefined);
const copy = (value: Uint8Array): ArrayBuffer => value.slice().buffer;

export class CustomStore {
  readonly #sql: SqlStorage;

  constructor(storage: DurableObjectStorage) {
    this.#sql = storage.sql;
    this.#sql.exec(SCHEMA);
  }

  records(kind?: HeldCustom["kind"]): HeldCustom[] {
    const rows =
      kind === undefined
        ? this.#sql.exec("SELECT * FROM custom_records ORDER BY id")
        : this.#sql.exec("SELECT * FROM custom_records WHERE kind = ? ORDER BY id", kind);
    return rows.toArray().map(held);
  }

  record(kind: HeldCustom["kind"], id: string): HeldCustom | undefined {
    const row = this.#sql.exec("SELECT * FROM custom_records WHERE kind = ? AND id = ?", kind, id).toArray()[0];
    return row === undefined ? undefined : held(row);
  }

  keep(id: string, kind: HeldCustom["kind"], version: number, envelope: Uint8Array | undefined, pending: boolean): void {
    this.#sql.exec(
      "INSERT INTO custom_records (id, kind, version, envelope, pending) VALUES (?, ?, ?, ?, ?) ON CONFLICT(kind, id) DO UPDATE SET version = excluded.version, envelope = excluded.envelope, pending = excluded.pending",
      id,
      kind,
      version,
      envelope === undefined ? null : copy(envelope),
      pending ? 1 : 0,
    );
  }

  /** The backend took this version: it is no longer waiting, and a deletion it took is forgotten. */
  sent(kind: HeldCustom["kind"], id: string, version: number): void {
    const now = this.record(kind, id);
    if (now === undefined || now.version !== version) {
      return;
    }
    if (now.envelope === undefined) {
      this.#sql.exec("DELETE FROM custom_records WHERE kind = ? AND id = ?", kind, id);
    } else {
      this.#sql.exec("UPDATE custom_records SET pending = 0 WHERE kind = ? AND id = ?", kind, id);
    }
  }

  addProposal(id: string, expires: number, envelope: Uint8Array): void {
    this.#sql.exec("INSERT INTO custom_proposals (id, expires, envelope) VALUES (?, ?, ?)", id, expires, copy(envelope));
  }

  /** Takes a proposal once: it is gone as it is read, so one tap makes one connection. */
  takeProposal(id: string, now: number): Uint8Array | undefined {
    const row = this.#sql.exec("DELETE FROM custom_proposals WHERE id = ? RETURNING expires, envelope", id).toArray()[0];
    return row === undefined || Number(row.expires) <= now ? undefined : bytes(row.envelope);
  }

  /** A proposal read without taking it, to show what a tap would connect. */
  peekProposal(id: string, now: number): Uint8Array | undefined {
    const row = this.#sql.exec("SELECT expires, envelope FROM custom_proposals WHERE id = ?", id).toArray()[0];
    return row === undefined || Number(row.expires) <= now ? undefined : bytes(row.envelope);
  }

  expire(now: number): void {
    this.#sql.exec("DELETE FROM custom_proposals WHERE expires <= ?", now);
  }

  addFlow(flow: Omit<CustomFlow, "code" | "state">): void {
    this.#sql.exec(
      "INSERT INTO custom_flows (nonce, connect_id, return_kind, expires, state, issuer, verifier, code, definition) VALUES (?, ?, ?, ?, 'consent', ?, ?, NULL, ?)",
      flow.nonce,
      flow.connectId,
      flow.returnKind,
      flow.expires,
      flow.issuer,
      copy(flow.verifier),
      copy(flow.definition),
    );
  }

  flow(nonce: string): CustomFlow | undefined {
    const row = this.#sql.exec("SELECT * FROM custom_flows WHERE nonce = ?", nonce).toArray()[0];
    return row === undefined ? undefined : flowOf(row);
  }

  flows(state?: CustomFlow["state"]): CustomFlow[] {
    const rows = state === undefined ? this.#sql.exec("SELECT * FROM custom_flows") : this.#sql.exec("SELECT * FROM custom_flows WHERE state = ?", state);
    return rows.toArray().map(flowOf);
  }

  /** Marks a flow matched once, keeping its sealed code: a nonce is taken once, even across a restart. */
  match(nonce: string, now: number, code: Uint8Array | undefined): boolean {
    return (
      this.#sql
        .exec(
          "UPDATE custom_flows SET state = 'matched', code = ? WHERE nonce = ? AND state = 'consent' AND expires > ? RETURNING nonce",
          code === undefined ? null : copy(code),
          nonce,
          now,
        )
        .toArray().length === 1
    );
  }

  startExchange(nonce: string): boolean {
    return this.#sql.exec("UPDATE custom_flows SET state = 'exchanging' WHERE nonce = ? AND state = 'matched' RETURNING nonce", nonce).toArray().length === 1;
  }

  endFlow(nonce: string): void {
    this.#sql.exec("DELETE FROM custom_flows WHERE nonce = ?", nonce);
  }
}

function held(row: Row): HeldCustom {
  return {
    id: String(row.id),
    kind: row.kind === "custom_tools" ? "custom_tools" : "custom",
    version: Number(row.version),
    envelope: bytes(row.envelope),
    pending: row.pending === 1,
  };
}

function flowOf(row: Row): CustomFlow {
  return {
    nonce: String(row.nonce),
    connectId: String(row.connect_id),
    returnKind: row.return_kind === "native" ? "native" : "web",
    expires: Number(row.expires),
    state: flowState(row.state),
    issuer: String(row.issuer),
    verifier: bytes(row.verifier) ?? new Uint8Array(),
    code: bytes(row.code),
    definition: bytes(row.definition) ?? new Uint8Array(),
  };
}

function flowState(value: SqlStorageValue | undefined): CustomFlow["state"] {
  if (value === "exchanging" || value === "matched") {
    return value;
  }
  return "consent";
}
