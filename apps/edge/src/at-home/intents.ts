// The intents a Sylo at home registered that a renewal may name, routine and task intents (crypto objects spec, rule 70, step 9), kept in this
// object's SQLite as the backend keeps what it registers (backend API spec, rules 27 to 29): a renewal is looked up and checked with its root here
// as it is there. Each row is a signed intent a device made, as the backend would hold it, with its read budget and its end.
//
// The table is this object's own, never a package's (`OWN_TABLES` in package.ts): it is the registrar's record, the backend's in the cloud, and a
// Sylo moved or restored registers a routine's root again before its renewal, as the routines desk always does.

import { encodeBase64url } from "@sylo/protocol/base64url";
import { blob, buffer, integer } from "../sql-values.ts";

/** The kinds a renewal renews (crypto objects spec, rule 70, step 9): of the intents registered, the only ones a renewal may name. */
const ROOT_KINDS: readonly string[] = Object.freeze(["routine", "task"]);

/** A root as kept: its signed bytes, which a renewal of it is checked with, and its read budget, which is its renewals' too (backend API spec, rule 28). */
export interface KeptRoot {
  readonly intent: Uint8Array;
  readonly reads: number;
}

/** An intent the core verified for registration: its id, kind and end, its bytes, and its read budget. */
export interface RegisteredIntent {
  readonly id: Uint8Array;
  readonly kind: string;
  readonly bytes: Uint8Array;
  readonly reads: number;
  readonly exp: number;
}

export class LocalIntents {
  readonly #sql: SqlStorage;
  readonly #now: () => number;

  constructor(storage: DurableObjectStorage, now: () => number = Date.now) {
    this.#sql = storage.sql;
    this.#now = now;
    storage.sql.exec("CREATE TABLE IF NOT EXISTS home_intents (id TEXT PRIMARY KEY, intent BLOB NOT NULL, reads INTEGER NOT NULL, exp INTEGER NOT NULL)");
  }

  /** The root kept under `id`, if there is one. */
  root(id: Uint8Array): KeptRoot | undefined {
    const [row] = this.#sql.exec("SELECT intent, reads FROM home_intents WHERE id = ?", encodeBase64url(id)).toArray();
    return row === undefined ? undefined : { intent: blob(row.intent), reads: integer(row.reads) };
  }

  /**
   * Keeps a registered intent once, when a renewal may name it, and leaves any other kind. A root at its `exp` renews nothing (rule 70, step 9),
   * and the backend keeps one at least until then (rule 29): those go as another is kept.
   */
  keep(intent: RegisteredIntent): void {
    if (!ROOT_KINDS.includes(intent.kind)) {
      return;
    }
    this.#sql.exec("DELETE FROM home_intents WHERE exp <= ?", this.#now());
    this.#sql.exec(
      "INSERT INTO home_intents (id, intent, reads, exp) VALUES (?, ?, ?, ?) ON CONFLICT (id) DO NOTHING",
      encodeBase64url(intent.id),
      buffer(intent.bytes),
      intent.reads,
      intent.exp,
    );
  }
}
