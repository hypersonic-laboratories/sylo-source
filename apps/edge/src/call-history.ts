// The person's kept calls (client protocol, rules 710 to 713): every call that went out and ended has a record, sealed to `conversation` in
// the calls desk's `call_records` and copied to the backend through the outbox, naming what it was, how it went, its transcript and its
// recording's parts. A device lists them (`calls_list`), reads one in pages (`call_get`), and deletes one (`call_delete`): the record and its
// copy, the call's card, its asks and its recording's blobs go, and every connection hears `call_gone`. `autoDelete` does the same by age, on
// the alarm, and erasing the call's side thread does it for its calls.
//
// A blob's delete needs an intent: until one is held, its id waits in `call_blob_deletes` (content-free) and goes on the next pass. In the
// clear: call ids, times, lengths, outcomes and whether audio is kept. Logs hold ids' counts, codes and pages, never a word of a record.

import {
  type CallAsked,
  type CallGetFrame,
  type CallPart,
  type CallRecordFrame,
  type CallRef,
  type CallResultFrame,
  type CallsListFrame,
  codePoints,
  MAX_CALLS_PAGE,
  MAX_RECORD_LINES,
  MAX_RECORD_TEXT,
  type RecordLine,
} from "@sylo/protocol/client/call";
import type { ServerFrame } from "@sylo/protocol/client/frames";
import { errorName, type Log, logEvent } from "./log.ts";
import type { RecordContext, RecordCopies } from "./sealed-store.ts";
import type { SyloKeys } from "./sylo-keys.ts";

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS call_blob_deletes (blob TEXT PRIMARY KEY, idem TEXT NOT NULL, at INTEGER NOT NULL);
`;

/** The tables the history writes besides the desk's, for checks that read all of a Sylo's storage. */
export const HISTORY_TABLES = ["call_blob_deletes"] as const;

const DAY_MS = 24 * 60 * 60_000;
/** Kept calls `autoDelete` takes in one pass; the rest go on the next. */
const EXPIRE_BATCH = 50;

/** What a kept call's sealed record holds: `call_record`'s members but the page's, all its lines, and its parts. */
export interface KeptRecord {
  readonly name: string;
  readonly number: string;
  readonly topic: string;
  readonly voice: CallRecordFrame["voice"];
  readonly opened: number;
  readonly answered?: number;
  readonly seconds: number;
  readonly outcome: CallRecordFrame["outcome"];
  readonly placed?: NonNullable<CallRecordFrame["placed"]>;
  readonly summary?: string;
  readonly facts?: readonly string[];
  readonly asks?: readonly CallAsked[];
  readonly lines: readonly RecordLine[];
  readonly parts: readonly CallPart[];
}

/** The context a kept call's record is sealed under, here and at the backend. */
export function recordContext(callId: string, version: number): RecordContext {
  return { use: "record", scope: "conversation", kind: "call-record", id: callId, version };
}

export type HistoryKeys = Pick<SyloKeys, "holds" | "open">;

export interface HistoryHost {
  readonly sql: SqlStorage;
  readonly storage: DurableObjectStorage;
  readonly keys: HistoryKeys;
  readonly log?: Log;
  readonly copies?: RecordCopies;
  now(): number;
  /** The minute's call ops (rule 708). */
  takeOp(now: number): boolean;
  /** Whether the call of this id is still up or on its way (`live`), or ended or never placed. */
  isLive(callId: string): boolean;
  /** Takes the call's rows besides its record (its card, its asks) out, in the caller's transaction. */
  removeRows(callId: string): void;
  /** Lets go of the call's recording here, once any store of it in flight is done: the blobs the backend holds of it. */
  forgetParts(callId: string): Promise<readonly string[]>;
  /** Deletes a blob at the backend under the idempotency key `idem`: true once the backend holds it no more, false to try again later. */
  deleteBlob(blob: string, idem: string): Promise<boolean>;
  broadcast(frame: ServerFrame): void;
  sendTo(socket: WebSocket, frame: ServerFrame): void;
  rekey(): void;
  /** The outbox has a change to send. */
  sent(): void;
}

interface RecordRow {
  readonly callId: string;
  readonly openedAt: number;
  readonly seconds: number;
  readonly outcome: string;
  readonly audio: boolean;
  readonly version: number;
  readonly waiting: boolean;
  readonly sealed: Uint8Array;
}

export class CallHistory {
  readonly #host: HistoryHost;
  readonly #log: Log;
  #flushing: Promise<void> | undefined;

  constructor(host: HistoryHost) {
    this.#host = host;
    this.#log = host.log ?? logEvent;
    host.sql.exec(SCHEMA);
  }

  /** `calls_list` (rule 710): the kept calls opened before `before`, newest first, a page at a time. */
  list(socket: WebSocket, frame: CallsListFrame): void {
    const refused = this.#refusal(socket, frame.opId, { keys: true });
    if (refused) {
      return;
    }
    const limit = Math.min(MAX_CALLS_PAGE, frame.limit ?? MAX_CALLS_PAGE);
    const rows = this.#rows(
      `${frame.before === undefined ? "1 = 1" : "opened_at < ?"} ORDER BY opened_at DESC, call_id DESC LIMIT ?`,
      ...(frame.before === undefined ? [] : [frame.before]),
      limit + 1,
    );
    const calls: CallRef[] = [];
    for (const row of rows.slice(0, limit)) {
      const record = this.#open(row);
      if (record === undefined) {
        continue;
      }
      calls.push({
        callId: row.callId,
        name: record.name,
        topic: record.topic,
        opened: row.openedAt,
        seconds: row.seconds,
        outcome: record.outcome,
        audio: row.audio && record.parts.length > 0,
      });
    }
    this.#log("call.history", { op: "list", calls: calls.length, more: rows.length > limit });
    this.#host.sendTo(socket, { type: "calls_page", opId: frame.opId, calls, more: rows.length > limit });
  }

  /** `call_get` (rule 711): one kept call, its transcript from line `from` in a page that fits a frame, and its parts on every page. */
  get(socket: WebSocket, frame: CallGetFrame): void {
    const refused = this.#refusal(socket, frame.opId, { keys: true, call: frame.callId });
    if (refused) {
      return;
    }
    const row = this.#rows("call_id = ?", frame.callId)[0];
    const record = row === undefined ? undefined : this.#open(row);
    if (row === undefined || record === undefined) {
      this.#answer(socket, frame.opId, "refused");
      return;
    }
    const { page, more } = pageOf(record.lines, frame.from ?? 1);
    this.#host.sendTo(socket, recordFrame(frame.opId, row.callId, record, page, more));
    this.#log("call.history", { op: "get", lines: page.length, more, parts: record.parts.length });
  }

  /** `call_delete` (rule 713), a full device's: the record and everything of the call goes, and every connection hears `call_gone`. */
  async delete(socket: WebSocket, frame: { readonly opId: string; readonly callId: string }): Promise<void> {
    const refused = this.#refusal(socket, frame.opId, { call: frame.callId });
    if (refused) {
      return;
    }
    await this.#remove(frame.callId, "you");
    this.#answer(socket, frame.opId);
  }

  /** `autoDelete` (rule 714): the kept calls opened more than `days` ago go, as a delete takes them. */
  async expire(days: number): Promise<void> {
    if (days <= 0) {
      return;
    }
    const before = this.#host.now() - days * DAY_MS;
    for (const row of this.#rows("opened_at < ? ORDER BY opened_at LIMIT ?", before, EXPIRE_BATCH)) {
      await this.#remove(row.callId, "age");
    }
  }

  /** When `autoDelete` next takes a kept call, if it will. */
  nextExpiry(days: number): number | undefined {
    if (days <= 0) {
      return undefined;
    }
    const oldest = this.#host.sql.exec("SELECT min(opened_at) AS at FROM call_records").one().at;
    return typeof oldest === "number" ? oldest + days * DAY_MS : undefined;
  }

  /** The calls of a side thread the person erased (rule 713) go with it, as a delete takes them. */
  async threadErased(callIds: readonly string[]): Promise<void> {
    for (const callId of callIds) {
      await this.#remove(callId, "erased");
    }
  }

  /** Deletes at the backend the blobs of deleted calls still waiting for it; one pass at a time. */
  flushBlobs(): Promise<void> {
    this.#flushing ??= this.#flushBlobs().finally(() => {
      this.#flushing = undefined;
    });
    return this.#flushing;
  }

  async #flushBlobs(): Promise<void> {
    const waiting = this.#host.sql.exec("SELECT blob, idem FROM call_blob_deletes ORDER BY at").toArray();
    let left = 0;
    for (const row of waiting) {
      if (await this.#host.deleteBlob(String(row.blob), String(row.idem))) {
        this.#host.sql.exec("DELETE FROM call_blob_deletes WHERE blob = ?", String(row.blob));
      } else {
        left += 1;
      }
    }
    if (waiting.length > 0) {
      this.#log("call.history", { op: "blobs", deleted: waiting.length - left, left });
    }
  }

  /** Whether blob deletes wait for the backend. */
  get blobsWaiting(): boolean {
    return this.#host.sql.exec("SELECT 1 FROM call_blob_deletes LIMIT 1").toArray().length > 0;
  }

  /** Takes one kept call out: its record here and at the backend, its rows, its recording's blobs, and tells every connection. */
  async #remove(callId: string, why: "you" | "age" | "erased"): Promise<void> {
    const blobs = await this.#host.forgetParts(callId);
    const now = this.#host.now();
    this.#host.storage.transactionSync(() => {
      const row = this.#rows("call_id = ?", callId)[0];
      if (row !== undefined) {
        this.#host.sql.exec("DELETE FROM call_records WHERE call_id = ?", callId);
        if (!row.waiting) {
          this.#host.copies?.drop(recordContext(callId, row.version));
        }
      }
      this.#host.removeRows(callId);
      for (const blob of blobs) {
        const idem = crypto.randomUUID().replaceAll("-", "");
        this.#host.sql.exec("INSERT OR IGNORE INTO call_blob_deletes (blob, idem, at) VALUES (?, ?, ?)", blob, idem, now);
      }
    });
    this.#host.sent();
    this.#log("call.deleted", { why, blobs: blobs.length });
    this.#host.broadcast({ type: "call_gone", callId });
    void this.flushBlobs().catch((error: unknown) => this.#log("call.history", { op: "blobs", error: errorName(error) }));
  }

  /** Why a history op isn't carried out (rule 708), in the server's order, answered here; false when it is to be carried out. */
  #refusal(socket: WebSocket, opId: string, check: { readonly keys?: boolean; readonly call?: string }): boolean {
    let code: CallResultFrame["code"] | undefined;
    if (check.keys === true && !this.#host.keys.holds("conversation")) {
      this.#host.rekey();
      code = "no_keys";
    } else if (!this.#host.takeOp(this.#host.now())) {
      code = "busy";
    } else if (check.call !== undefined && this.#rows("call_id = ?", check.call).length === 0) {
      code = this.#host.isLive(check.call) ? "live" : "not_found";
    }
    if (code !== undefined) {
      this.#answer(socket, opId, code);
      return true;
    }
    return false;
  }

  #answer(socket: WebSocket, opId: string, code?: CallResultFrame["code"]): void {
    this.#host.sendTo(socket, { type: "call_result", opId, ...(code === undefined ? { outcome: "done" } : { outcome: "refused", code }) });
  }

  #open(row: RecordRow): KeptRecord | undefined {
    if (row.waiting) {
      return undefined;
    }
    try {
      return readRecord(new TextDecoder().decode(this.#host.keys.open(recordContext(row.callId, row.version), row.sealed)));
    } catch {
      this.#log("call.history", { op: "unread" });
      return undefined;
    }
  }

  #rows(where: string, ...values: SqlStorageValue[]): RecordRow[] {
    return this.#host.sql
      .exec(`SELECT * FROM call_records WHERE ${where}`, ...values)
      .toArray()
      .map((row) => ({
        callId: String(row.call_id),
        openedAt: Number(row.opened_at),
        seconds: Number(row.seconds),
        outcome: String(row.outcome),
        audio: row.audio === 1,
        version: Number(row.version),
        waiting: row.waiting === 1,
        sealed: row.sealed instanceof ArrayBuffer ? new Uint8Array(row.sealed) : new Uint8Array(),
      }));
  }
}

/** A page of a record's lines from line `from`: at most `MAX_RECORD_LINES`, their texts within `MAX_RECORD_TEXT` code points (rule 711). */
function pageOf(lines: readonly RecordLine[], from: number): { readonly page: RecordLine[]; readonly more: boolean } {
  const rest = lines.filter((line) => line.id >= from);
  const page: RecordLine[] = [];
  let text = 0;
  for (const line of rest) {
    const size = line.text === undefined ? 0 : codePoints(line.text);
    if (page.length >= MAX_RECORD_LINES || text + size > MAX_RECORD_TEXT) {
      break;
    }
    page.push(line);
    text += size;
  }
  return { page, more: page.length < rest.length };
}

/** `call_record` (rule 711): what the record holds but its lines, a page of them, and its parts on every page. */
function recordFrame(opId: string, callId: string, record: KeptRecord, lines: RecordLine[], more: boolean): CallRecordFrame {
  return {
    type: "call_record",
    opId,
    callId,
    name: record.name,
    number: record.number,
    topic: record.topic,
    voice: record.voice,
    opened: record.opened,
    ...(record.answered === undefined ? {} : { answered: record.answered }),
    seconds: record.seconds,
    outcome: record.outcome,
    ...(record.placed === undefined ? {} : { placed: record.placed }),
    ...(record.summary === undefined ? {} : { summary: record.summary }),
    ...(record.facts === undefined || record.facts.length === 0 ? {} : { facts: [...record.facts] }),
    ...(record.asks === undefined || record.asks.length === 0 ? {} : { asks: [...record.asks] }),
    lines,
    more,
    parts: [...record.parts],
  };
}

/** A kept call's record from its sealed text; undefined for one that doesn't read as one. */
export function readRecord(text: string): KeptRecord | undefined {
  const value: unknown = JSON.parse(text);
  if (typeof value !== "object" || value === null) {
    return undefined;
  }
  const record = value as KeptRecord;
  return typeof record.name === "string" && typeof record.number === "string" && Array.isArray(record.lines) && Array.isArray(record.parts)
    ? record
    : undefined;
}
