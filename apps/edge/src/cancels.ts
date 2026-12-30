// Your Sylo's side of the edge's cancel route (backend API spec, rules 89 and 92; crypto objects spec, rules 66 and 98): a head that extends
// its pin, and a cancel statement checked against its own kept heads, never a chain the backend serves. A statement that verifies is
// recorded for good in this object's storage, the keys it stops are dropped, and it goes on to the backend, which records it and deletes the
// deposits it ends. The records hold ids, an intent's, a routine's or a task's, and the statement itself, public and signed, which a relay
// passes on to the computer that holds the person's Sylo (the home spec, rule 44).
import type { CancelRecord } from "@sylo/crypto";
import { decodeBase64url } from "@sylo/protocol/base64url";
import type { ObjectAnswer } from "./keyrelease.ts";
import { type Log, logEvent } from "./log.ts";
import type { SyloBackend } from "./sylo-backend.ts";
import type { HeadSource, SyloKeys } from "./sylo-keys.ts";

const SCHEMA = "CREATE TABLE IF NOT EXISTS cancel_records (names TEXT NOT NULL, target TEXT NOT NULL, PRIMARY KEY (names, target))";

/** The table, with the statement's bytes beside each record (added after the first layout; a record kept before holds none). */
function ensureTable(sql: SqlStorage): void {
  sql.exec(SCHEMA);
  const columns = new Set(
    sql
      .exec("PRAGMA table_info(cancel_records)")
      .toArray()
      .map((row) => String(row.name)),
  );
  if (!columns.has("statement")) {
    sql.exec("ALTER TABLE cancel_records ADD COLUMN statement BLOB");
  }
}

/**
 * A cancel record (crypto objects spec, rule 98): an intent by its id in base64url, or a routine or a task by its id. A retired web device's record
 * (rule 258) is kept in the same table and read by `retiredDevices` alone: it names no intent, routine or task, so none of what reads these sees it.
 */
export interface CancelRecordRow {
  readonly names: "intent" | "routine" | "task";
  readonly target: string;
}

/** The records this Sylo keeps, for good: it asks to redeem under none of them (key release spec, rule 51). */
export function cancelRecords(storage: DurableObjectStorage): CancelRecordRow[] {
  ensureTable(storage.sql);
  return storage.sql
    .exec("SELECT names, target FROM cancel_records WHERE names != 'device'")
    .toArray()
    .map((row) => ({ names: row.names as CancelRecordRow["names"], target: String(row.target) }));
}

/** The web devices a recorded retire names, as their ids in base64url (crypto objects spec, rule 258): kept for good, and read by a vault connection's proof. */
export function retiredDevices(storage: DurableObjectStorage): ReadonlySet<string> {
  ensureTable(storage.sql);
  return new Set(
    storage.sql
      .exec("SELECT target FROM cancel_records WHERE names = 'device'")
      .toArray()
      .map((row) => String(row.target)),
  );
}

/** The records as the core's checks take them (crypto objects spec, rule 98). */
export function coreCancelRecords(storage: DurableObjectStorage): CancelRecord[] {
  return cancelRecords(storage).flatMap((record): CancelRecord[] => {
    if (record.names === "intent") {
      const id = decodeBase64url(record.target);
      return id === undefined ? [] : [{ intent: id }];
    }
    return record.names === "routine" ? [{ routine: record.target }] : [{ task: record.target }];
  });
}

/**
 * The statements kept with their records, in the order they were recorded: what a relay sends the computer (the home spec, rule 44). A statement that
 * retires a web device is one: the computer's keeper refuses what that device signed from then on (the key release spec, rule 59).
 */
export function cancelStatements(storage: DurableObjectStorage): Uint8Array[] {
  ensureTable(storage.sql);
  return storage.sql
    .exec("SELECT statement FROM cancel_records WHERE statement IS NOT NULL ORDER BY rowid")
    .toArray()
    .flatMap((row) => (row.statement instanceof ArrayBuffer ? [new Uint8Array(row.statement)] : []));
}

export interface CancelSides {
  readonly storage: DurableObjectStorage;
  readonly keys: SyloKeys;
  readonly backend: SyloBackend | undefined;
  /** Loads the pinned chain from the backend when the object holds none yet, as at a session. */
  readonly loadChain: () => Promise<boolean>;
  /** The backend's chain, which a rotation head that follows on from no pin is looked for in (backend API spec, rule 202). */
  readonly heads: HeadSource;
  /** Where events go: Workers Logs, and your Sylo's record (client protocol, rule 166). Workers Logs alone when absent. */
  readonly log?: Log;
  /** Runs once a statement is recorded, before the backend is told: what ends with it ends then, not a round trip later. */
  readonly recorded?: (names: "intent" | "routine" | "task" | "device") => void;
}

/** The head, then the statement, each answered as one object of rule 93 answers it, with this object's pin. */
export async function takeEdgeCancel(sides: CancelSides, input: { readonly head?: Uint8Array; readonly cancel?: Uint8Array }): Promise<ObjectAnswer> {
  const { keys } = sides;
  if (keys.pin() === undefined && (input.head === undefined || input.cancel !== undefined)) {
    await sides.loadChain();
  }
  const head = input.head === undefined ? {} : { head: await keys.takeHead(input.head, sides.heads) };
  const cancel = input.cancel === undefined ? {} : { cancel: await takeStatement(sides, input.cancel) };
  const pin = keys.pin();
  return { ...(pin === undefined ? {} : { pin }), ...head, ...cancel };
}

// A statement: checked against the kept heads, recorded for good, and passed on to the backend.
async function takeStatement(sides: CancelSides, statement: Uint8Array): Promise<string> {
  const taken = sides.keys.takeCancel(statement);
  const log = sides.log ?? logEvent;
  log("cancel.taken", { code: taken.ok ? "recorded" : taken.code });
  if (!taken.ok) {
    return taken.code;
  }
  if (taken.names !== "reset") {
    ensureTable(sides.storage.sql);
    sides.storage.sql.exec(
      "INSERT INTO cancel_records (names, target, statement) VALUES (?, ?, ?) ON CONFLICT DO UPDATE SET statement = coalesce(statement, excluded.statement)",
      taken.names,
      taken.target,
      statement.slice().buffer,
    );
    try {
      sides.recorded?.(taken.names);
    } catch (error) {
      // What ends with the statement must never keep the backend from hearing of it
      log("cancel.after_failed", { name: error instanceof Error ? error.name : "unknown" });
    }
    const posted = await sides.backend?.postCancel(statement);
    if (posted !== undefined && !posted.ok) {
      // Kept here for good either way; the device keeps its statement too, and sends it again.
      log("cancel.unposted", { status: posted.status, code: posted.code });
    }
  }
  return "recorded";
}
