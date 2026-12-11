// Lab keeps a request to change the Vault as a durable card: a row of the approval cards' table (kind `vault`, which no approval desk reads), its words sealed
// like any card's, so a restart of the object loses nothing and a device that connects a day later is still shown it. The row holds ids, times and states, and the
// sealed part holds what the request names (a site, a username, a card's name, a level); never a password, a card's number or a code, which are typed on the device.
import { type VaultAsk, type VaultRequestFrame, vaultAskSchema } from "@sylo/protocol/client/vault-requests";
import { ensureCardTable, VAULT_CARD_KIND } from "./approvals.ts";
import type { Sealer } from "./sealed-store.ts";

const RECORD_KIND = "vault-request";

/** How a request ended, as the desk names it (`VaultEnd` less `busy`). */
export type StoredEnd = "done" | "declined" | "expired" | "closed" | "failed" | "unconfirmable";

/** Where the end of a request is told: to the task that parked on it, to the turns' inbox, or to nobody (a reply code wrote). */
export type StoredInbox = "run" | "turn" | "none";

export interface StoredRequest {
  /** The row's number: the id of the outcome in the turns' inbox. */
  readonly id: number;
  readonly frame: VaultRequestFrame;
  /** Absent while it is open. */
  readonly end?: StoredEnd;
  readonly settledAt?: number;
  readonly inbox: StoredInbox;
}

const ENDS: readonly string[] = Object.freeze(["done", "declined", "expired", "closed", "failed", "unconfirmable"]);

interface Sealed {
  readonly ask: VaultAsk;
  readonly end?: StoredEnd;
  /** A confirmation to make a login, once spent by the make. */
  readonly spent?: true;
}

/** The coarse state a card row has for an end: the approval table's own words, so its checks hold. */
function stateOf(end: StoredEnd): { readonly state: "approved" | "declined" | "expired" | "closed"; readonly outcome: "done" | "failed" | null } {
  switch (end) {
    case "done":
      return { state: "approved", outcome: "done" };
    case "failed":
    case "unconfirmable":
      return { state: "approved", outcome: "failed" };
    case "declined":
    case "expired":
    case "closed":
      return { state: end, outcome: null };
  }
}

function bytes(value: SqlStorageValue): Uint8Array {
  return value instanceof ArrayBuffer ? new Uint8Array(value) : new Uint8Array();
}

function buffer(value: Uint8Array): ArrayBuffer {
  return value.slice().buffer;
}

export class VaultRequestStore {
  readonly #sql: SqlStorage;
  readonly #keys: Pick<Sealer, "seal" | "open" | "unlocked">;

  constructor(sql: SqlStorage, keys: Pick<Sealer, "seal" | "open" | "unlocked">) {
    this.#sql = sql;
    this.#keys = keys;
    ensureCardTable(sql);
  }

  /** Whether a request can be sealed and read now: the keys are held. */
  get unlocked(): boolean {
    return this.#keys.unlocked;
  }

  /** Keeps an open request. Throws when the keys are not held: the caller then keeps it in memory, as the default mode does. */
  add(frame: VaultRequestFrame, openedAt: number, inbox: Exclude<StoredInbox, "none">): void {
    const sealed = this.#seal(frame.requestId, 1, { ask: frame.ask });
    this.#sql.exec(
      `INSERT INTO approval_cards (card_id, state, kind, command, connection, origin, work, thread, opened_at, expires, inbox, record, version, scope, always, sealed)
       VALUES (?, 'open', ?, 'vault', '', ?, ?, ?, ?, ?, ?, ?, 1, 'conversation', 0, ?)`,
      frame.requestId,
      VAULT_CARD_KIND,
      frame.runId === undefined ? "turn" : "run",
      frame.runId ?? "",
      frame.thread ?? null,
      openedAt,
      frame.expires,
      inbox,
      frame.requestId,
      buffer(sealed),
    );
  }

  /** The open requests, oldest first, for a restart to take up again. */
  open(): StoredRequest[] {
    return this.#read("state = 'open'");
  }

  /** The ended requests whose end nobody has been told yet, for one inbox. */
  untold(inbox: "run" | "turn"): StoredRequest[] {
    return this.#read("state != 'open' AND told = 0 AND inbox = ?", inbox).filter((request) => request.end !== undefined && request.end !== "closed");
  }

  /** Ends a request: the end is sealed with it, so a restart tells the same. Nothing when it is not open. */
  settle(requestId: string, end: StoredEnd, at: number, told: boolean): void {
    const [row] = this.#sql
      .exec("SELECT version, sealed FROM approval_cards WHERE card_id = ? AND kind = ? AND state = 'open'", requestId, VAULT_CARD_KIND)
      .toArray();
    if (row === undefined) {
      return;
    }
    const version = Number(row.version);
    const { ask } = this.#unseal(requestId, version, bytes(row.sealed ?? null));
    const next = version + 1;
    const sealed = this.#seal(requestId, next, { ask, end });
    const { state, outcome } = stateOf(end);
    this.#sql.exec(
      "UPDATE approval_cards SET state = ?, outcome = ?, settled_at = ?, version = ?, sealed = ?, told = ? WHERE card_id = ? AND kind = ?",
      state,
      outcome,
      at,
      next,
      buffer(sealed),
      told || end === "closed" ? 1 : 0,
      requestId,
      VAULT_CARD_KIND,
    );
  }

  /**
   * Spends the confirmation to make a login at `site` that the run was given: a request of op `make` for the pair that ended `done` and is not spent. True when one was, and it is
   * marked spent, so a confirmation makes one login.
   */
  takeGrant(runId: string, site: string): boolean {
    const rows = this.#sql
      .exec(
        "SELECT card_id, version, sealed FROM approval_cards WHERE kind = ? AND origin = 'run' AND work = ? AND state = 'approved' AND outcome = 'done' ORDER BY id",
        VAULT_CARD_KIND,
        runId,
      )
      .toArray();
    for (const row of rows) {
      const requestId = String(row.card_id);
      const version = Number(row.version);
      const opened = this.#unseal(requestId, version, bytes(row.sealed ?? null));
      if (opened.end !== "done" || opened.spent === true || opened.ask.what !== "login" || opened.ask.op !== "make" || opened.ask.site !== site) {
        continue;
      }
      const next = version + 1;
      this.#sql.exec(
        "UPDATE approval_cards SET version = ?, sealed = ? WHERE card_id = ? AND kind = ?",
        next,
        buffer(this.#seal(requestId, next, { ...opened, spent: true })),
        requestId,
        VAULT_CARD_KIND,
      );
      return true;
    }
    return false;
  }

  /** Puts ends a failed turn took back as untold, and returns the ids it put back. */
  untell(ids: readonly number[]): number[] {
    const back: number[] = [];
    for (const id of ids) {
      const done = this.#sql.exec("UPDATE approval_cards SET told = 0 WHERE id = ? AND kind = ? AND state != 'open' AND told = 1", id, VAULT_CARD_KIND);
      if (done.rowsWritten > 0) {
        back.push(id);
      }
    }
    return back;
  }

  /** The end was told to the run it parked, or taken by a turn. */
  told(ids: readonly number[]): void {
    for (const id of ids) {
      this.#sql.exec("UPDATE approval_cards SET told = 1 WHERE id = ? AND kind = ?", id, VAULT_CARD_KIND);
    }
  }

  /** The task that parked on a request ended first (or could not park): its end is the turns' to read. */
  toTurns(requestId: string): void {
    this.#sql.exec("UPDATE approval_cards SET inbox = 'turn' WHERE card_id = ? AND kind = ?", requestId, VAULT_CARD_KIND);
  }

  /** When the next open request ends of itself, for the alarm. */
  nextExpiry(): number | undefined {
    const next = this.#sql.exec("SELECT min(expires) AS next FROM approval_cards WHERE state = 'open' AND kind = ?", VAULT_CARD_KIND).one().next;
    return typeof next === "number" ? next : undefined;
  }

  #read(where: string, ...values: SqlStorageValue[]): StoredRequest[] {
    const rows = this.#sql.exec(`SELECT * FROM approval_cards WHERE kind = ? AND ${where} ORDER BY id`, VAULT_CARD_KIND, ...values).toArray();
    return rows.flatMap((row): StoredRequest[] => {
      const requestId = String(row.card_id);
      const sealed = this.#unseal(requestId, Number(row.version), bytes(row.sealed ?? null));
      const frame: VaultRequestFrame = {
        type: "vault_request",
        requestId,
        state: "open",
        ask: sealed.ask,
        expires: Number(row.expires),
        ...(row.origin === "run" && row.work !== "" ? { runId: String(row.work) } : {}),
        ...(row.thread === null ? {} : { thread: String(row.thread) }),
      };
      const inbox = row.inbox === "run" ? "run" : "turn";
      return [
        {
          id: Number(row.id),
          frame,
          inbox,
          ...(sealed.end === undefined ? {} : { end: sealed.end }),
          ...(row.settled_at === null ? {} : { settledAt: Number(row.settled_at) }),
        },
      ];
    });
  }

  #seal(requestId: string, version: number, value: Sealed): Uint8Array {
    return this.#keys.seal(
      { use: "record", scope: "conversation", kind: RECORD_KIND, id: requestId, version },
      new TextEncoder().encode(JSON.stringify(value)),
    );
  }

  #unseal(requestId: string, version: number, sealed: Uint8Array): Sealed {
    const opened: unknown = JSON.parse(
      new TextDecoder().decode(this.#keys.open({ use: "record", scope: "conversation", kind: RECORD_KIND, id: requestId, version }, sealed)),
    );
    const end = typeof opened === "object" && opened !== null ? Reflect.get(opened, "end") : undefined;
    const ask = vaultAskSchema.parse(typeof opened === "object" && opened !== null ? Reflect.get(opened, "ask") : undefined);
    const known = ENDS.find((each) => each === end) as StoredEnd | undefined;
    return {
      ask,
      ...(known === undefined ? {} : { end: known }),
      ...(typeof opened === "object" && opened !== null && Reflect.get(opened, "spent") === true ? { spent: true as const } : {}),
    };
  }
}
