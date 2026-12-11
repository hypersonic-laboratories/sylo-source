// Each purchase your Sylo makes, kept for 120 days (the client protocol, rule 664): the action object, the approval the
// person's device signed where one was (a purchase with the site's own card goes with none), how the purchase ended, and the page the task saw after it, which shows the order's
// confirmation. Sealed to `conversation` in this object's storage, never to the backend; the table holds the envelope, the run's id and when
// the record goes, which say nothing of the purchase. Nothing of a card or of the processor's request is ever in one.
import { encodeBase64url } from "@sylo/protocol/base64url";
import type { Log } from "./log.ts";
import type { RecordContext, Sealer } from "./sealed-store.ts";

/** How long a purchase's record is kept. */
export const PURCHASE_KEPT_MS = 120 * 24 * 60 * 60_000;
const RECORD_KIND = "purchase";
const RECORD_ID_BYTES = 12;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS purchase_records (
    record TEXT PRIMARY KEY,
    run TEXT NOT NULL,
    kept_until INTEGER NOT NULL,
    sealed BLOB NOT NULL
  );
`;

/** The tables the records are written to, for checks that read all of a Sylo's storage. */
export const PURCHASE_TABLES = ["purchase_records"] as const;

/** One purchase as it is kept: its action object and approval (none where no device gave one), with the card store's or the site's own card, how it ended, the page after. */
export interface Purchase {
  readonly runId: string;
  readonly action: Uint8Array;
  readonly approval?: Uint8Array;
  readonly payment: "vault-card" | "site-card";
  readonly state: string;
  readonly page?: string;
  /** The shop, the total in minor units and the currency, and the transcript's newest seq when it ended: what telling a repeat of the purchase takes (none for a site-card purchase's, which names them in its action alone). */
  readonly merchant?: string;
  readonly amount?: number;
  readonly currency?: string;
  readonly afterSeq?: number;
  /** The routine whose scheduled occurrence made the purchase, if one did: a routine's next occurrence is not held for its own earlier ones, and for nothing else. */
  readonly routine?: string;
}

/**
 * How a purchase with the site's own card stands in the way of a repeat, by how its press ended, in the words a card-store purchase's state uses (the payments read
 * both alike): pressed, and the page may not say it went through, so it may have (`submitted`); cut off, so it may or may not have (`failed.outcome_unknown`); held, so
 * nothing was pressed (`failed`).
 */
export function siteCardState(outcome: string): string {
  if (outcome === "done") {
    return "submitted";
  }
  return outcome === "interrupted" ? "failed.outcome_unknown" : "failed";
}

/** A purchase as `opened` reads it back. */
export interface KeptPurchase {
  readonly runId: string;
  readonly action: string;
  readonly approval?: string;
  readonly payment: string;
  readonly state: string;
  readonly page?: string;
  readonly merchant?: string;
  readonly amount?: number;
  readonly currency?: string;
  readonly afterSeq?: number;
  readonly routine?: string;
  readonly at: number;
}

export interface PurchaseRecordsHost {
  readonly sql: SqlStorage;
  readonly keys: Pick<Sealer, "seal" | "open">;
  readonly log: Log;
  now(): number;
}

export class PurchaseRecords {
  readonly #host: PurchaseRecordsHost;

  constructor(host: PurchaseRecordsHost) {
    this.#host = host;
    host.sql.exec(SCHEMA);
  }

  /** Keeps one purchase sealed for 120 days, and lets go of those past theirs. */
  keep(purchase: Purchase): void {
    const at = this.#host.now();
    const record = `${RECORD_KIND}-${encodeBase64url(crypto.getRandomValues(new Uint8Array(RECORD_ID_BYTES)))}`;
    const payload = {
      runId: purchase.runId,
      action: encodeBase64url(purchase.action),
      ...(purchase.approval === undefined ? {} : { approval: encodeBase64url(purchase.approval) }),
      payment: purchase.payment,
      state: purchase.state,
      ...(purchase.page === undefined ? {} : { page: purchase.page }),
      ...(purchase.merchant === undefined ? {} : { merchant: purchase.merchant }),
      ...(purchase.amount === undefined ? {} : { amount: purchase.amount }),
      ...(purchase.currency === undefined ? {} : { currency: purchase.currency }),
      ...(purchase.afterSeq === undefined ? {} : { afterSeq: purchase.afterSeq }),
      ...(purchase.routine === undefined ? {} : { routine: purchase.routine }),
      at,
    };
    const sealed = this.#host.keys.seal(contextOf(record), new TextEncoder().encode(JSON.stringify(payload)));
    this.#host.sql.exec(
      "INSERT INTO purchase_records (record, run, kept_until, sealed) VALUES (?, ?, ?, ?)",
      record,
      purchase.runId,
      at + PURCHASE_KEPT_MS,
      sealed.slice().buffer,
    );
    this.#host.log("purchase.kept", { payment: purchase.payment });
    this.sweep();
  }

  /** Lets go of every record past its 120 days. */
  sweep(): void {
    const gone = this.#host.sql.exec("DELETE FROM purchase_records WHERE kept_until <= ?", this.#host.now()).rowsWritten;
    if (gone > 0) {
      this.#host.log("purchase.dropped", { count: gone });
    }
  }

  /** The records a run's purchases left, oldest first, opened: for the person's own devices and the tests, never the model. */
  opened(runId: string): KeptPurchase[] {
    const rows = this.#host.sql.exec("SELECT record, sealed FROM purchase_records WHERE run = ? ORDER BY rowid", runId).toArray();
    return rows.map(openRow(this.#host));
  }

  /**
   * The records kept at `at` or later, oldest first, opened: what the payments read, in the object's memory alone, to tell a request that repeats a purchase,
   * and how many in that time did not open. The table is a handful of rows, so a record's age is read from its `kept_until` without an index.
   */
  since(at: number): { readonly records: KeptPurchase[]; readonly unreadable: number } {
    const records: KeptPurchase[] = [];
    let unreadable = 0;
    const open = openRow(this.#host);
    for (const row of this.#host.sql
      .exec("SELECT record, sealed FROM purchase_records WHERE kept_until >= ? ORDER BY rowid", at + PURCHASE_KEPT_MS)
      .toArray()) {
      try {
        records.push(open(row));
      } catch {
        unreadable += 1;
      }
    }
    return { records, unreadable };
  }
}

function openRow(host: PurchaseRecordsHost): (row: Record<string, SqlStorageValue>) => KeptPurchase {
  return (row) => {
    const sealed = row.sealed instanceof ArrayBuffer ? new Uint8Array(row.sealed) : new Uint8Array();
    return JSON.parse(new TextDecoder().decode(host.keys.open(contextOf(String(row.record)), sealed))) as KeptPurchase;
  };
}

function contextOf(record: string): RecordContext {
  return { use: "record", scope: "conversation", kind: RECORD_KIND, id: record, version: 1 };
}
