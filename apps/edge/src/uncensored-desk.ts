// The person's Uncensored record: one sealed row in their own object (scope `core`, kind `uncensored`), holding their acceptance of the terms (the version of the Terms
// their device showed and the object's clock at the tap), the switch, and the side chats fixed to Uncensored. It holds no words. It is written only from a frame a
// device sends on a tap (`uncensored_accept`, `uncensored_set`, `uncensored_chat`); nothing the model or a command produces reaches `accept`, `set` or `fix`.
import {
  MAX_UNCENSORED_CHATS,
  UNCENSORED_TERMS_SINCE,
  type UncensoredRecord,
  type UncensoredRefusal,
  uncensoredRecordSchema,
} from "@sylo/protocol/client/uncensored";
import { type Log, logEvent } from "./log.ts";
import type { UncensoredAccount } from "./model/uncensored.ts";
import type { RecordContext } from "./sealed-store.ts";
import type { SyloKeys } from "./sylo-keys.ts";

const RECORD_ID = "uncensored";
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS uncensored_record (
    slot INTEGER PRIMARY KEY CHECK (slot = 1),
    version INTEGER NOT NULL,
    at INTEGER NOT NULL,
    sealed BLOB NOT NULL
  );
`;

/** The tables the desk writes, for checks that read all of a Sylo's storage. */
export const UNCENSORED_TABLES = ["uncensored_record"] as const;

type Held = UncensoredRecord;

export type UncensoredKeys = Pick<SyloKeys, "holds" | "seal" | "open">;

export interface UncensoredHost {
  readonly storage: DurableObjectStorage;
  readonly keys: UncensoredKeys;
  readonly log?: Log;
  /** The account's id as `UNCENSORED_DEV_ACCOUNTS` names it. */
  readonly accountId: string;
  now(): number;
  /** The devices are asked for a session: a write came while no keys were held. */
  rekey(): void;
}

function context(version: number): RecordContext {
  return { use: "record", scope: "core", kind: "uncensored", id: RECORD_ID, version };
}

export class UncensoredDesk {
  readonly #host: UncensoredHost;
  readonly #log: Log;
  readonly #sql: SqlStorage;
  #opened: { readonly version: number; readonly held: Held } | undefined;

  constructor(host: UncensoredHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
    this.#sql = host.storage.sql;
    this.#sql.exec(SCHEMA);
  }

  /** What is kept, or undefined while the keys that open it are not held. Nothing kept is the account as it began: not accepted, off, no chats. */
  read(): Held | undefined {
    const row = this.#sql.exec("SELECT version, sealed FROM uncensored_record WHERE slot = 1").toArray()[0];
    if (row === undefined) {
      return { on: false, chats: [] };
    }
    const version = Number(row.version);
    if (!this.#host.keys.holds("core") || !(row.sealed instanceof ArrayBuffer)) {
      this.#opened = undefined;
      return undefined;
    }
    if (this.#opened?.version === version) {
      return this.#opened.held;
    }
    try {
      const parsed = uncensoredRecordSchema.safeParse(JSON.parse(new TextDecoder().decode(this.#host.keys.open(context(version), new Uint8Array(row.sealed)))));
      if (!parsed.success) {
        return undefined;
      }
      this.#opened = { version, held: parsed.data };
      return parsed.data;
    } catch {
      return undefined;
    }
  }

  /** The account's id, for the dev list. */
  get accountId(): string {
    return this.#host.accountId;
  }

  /** The account as the boundary reads it (`uncensoredConfig`): undefined while the record cannot be opened, which refuses. */
  account(modeCarriesIt: boolean): UncensoredAccount | undefined {
    const held = this.read();
    return held === undefined ? undefined : { id: this.#host.accountId, modeCarriesIt, on: held.on, accepted: held.accepted };
  }

  /** Whether a side chat was fixed to Uncensored. */
  fixed(thread: string): boolean {
    return this.read()?.chats.includes(thread) === true;
  }

  /** The Continue tap: records the version the device showed and the object's clock. A version older than the section's last change changes nothing. */
  accept(termsVersion: string): UncensoredRefusal | undefined {
    if (termsVersion < UNCENSORED_TERMS_SINCE) {
      return "stale_terms";
    }
    return this.#write((held) => ({ ...held, accepted: { termsVersion, at: this.#host.now() } }));
  }

  /** The switch. Turning it on needs a current acceptance; turning it off always works and keeps the record. */
  set(on: boolean): UncensoredRefusal | undefined {
    const held = this.read();
    if (held === undefined) {
      return this.#unreadable();
    }
    if (on && held.accepted === undefined) {
      return "not_accepted";
    }
    if (on && held.accepted !== undefined && held.accepted.termsVersion < UNCENSORED_TERMS_SINCE) {
      return "stale_terms";
    }
    return this.#write((now) => ({ ...now, on }));
  }

  /** Fixes a side chat to Uncensored, for good: only while the switch is on and the acceptance current. */
  fix(thread: string): UncensoredRefusal | undefined {
    const held = this.read();
    if (held === undefined) {
      return this.#unreadable();
    }
    if (held.accepted === undefined) {
      return "not_accepted";
    }
    if (held.accepted.termsVersion < UNCENSORED_TERMS_SINCE) {
      return "stale_terms";
    }
    if (!held.on) {
      return "off";
    }
    if (held.chats.includes(thread)) {
      return undefined;
    }
    if (held.chats.length >= MAX_UNCENSORED_CHATS) {
      return "limit_reached";
    }
    return this.#write((now) => ({ ...now, chats: [...now.chats, thread] }));
  }

  /** The keys went: what was opened is forgotten. */
  dropped(): void {
    this.#opened = undefined;
  }

  /** The account's purge or a wipe: the record goes with the account. */
  forget(): void {
    this.#sql.exec("DELETE FROM uncensored_record");
    this.#opened = undefined;
  }

  #unreadable(): UncensoredRefusal {
    this.#host.rekey();
    return "unavailable";
  }

  #write(change: (held: Held) => Held): UncensoredRefusal | undefined {
    const held = this.read();
    if (held === undefined) {
      return this.#unreadable();
    }
    const next = change(held);
    const row = this.#sql.exec("SELECT version FROM uncensored_record WHERE slot = 1").toArray()[0];
    const version = row === undefined ? 1 : Number(row.version) + 1;
    const sealed = this.#host.keys.seal(context(version), new TextEncoder().encode(JSON.stringify(next)));
    this.#sql.exec(
      `INSERT INTO uncensored_record (slot, version, at, sealed) VALUES (1, ?, ?, ?)
       ON CONFLICT (slot) DO UPDATE SET version = excluded.version, at = excluded.at, sealed = excluded.sealed`,
      version,
      this.#host.now(),
      sealed.slice().buffer,
    );
    this.#opened = { version, held: next };
    this.#log("uncensored.record", { outcome: "kept", version });
    return undefined;
  }
}
