// Diagnostic traces (client protocol, rules 649 to 653): for the accounts the deployment lists, and no others, a trace of each turn and run, sealed
// by the crypto core to the trace key alone (crypto objects spec, rules 144 to 147). Nobody can turn it on from the app, and the app never shows it.
// In the clear beside a trace: its id, when it ended, whether a turn or a run, and its size. Nothing here, and nothing on Cloudflare, holds a key
// that opens one.

import { decodeBase64url, encodeBase64url } from "@sylo/protocol/base64url";
import { DEBUG_TRACE_DAYS, MAX_DEBUG_TRACES } from "@sylo/protocol/client/frames";
import { readDeployment } from "./env.ts";

/** How long a trace is kept, and the most bytes of traces one person's Sylo keeps (rule 649). */
export const TRACE_AGE_MS = DEBUG_TRACE_DAYS * 24 * 60 * 60_000;
export const MAX_TRACE_STORE_BYTES = 48 * 1024 * 1024;
/** The most traces one team read answers, so its answer stays a few MiB. */
export const TRACE_READ_PAGE = 40;
/** The most bytes of sealed traces one team read answers (one trace is always answered, whatever its size). */
export const TRACE_READ_BYTES = 4 * 1024 * 1024;

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS debug_traces (
    id TEXT PRIMARY KEY,
    at INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('turn', 'run', 'event')),
    bytes INTEGER NOT NULL,
    sealed BLOB NOT NULL
  );
  CREATE INDEX IF NOT EXISTS debug_traces_by_time ON debug_traces (at);
`;
// Content-free, and kept across restarts: the numbers of the conversation's messages that work which read or wrote a sensitive fact may have
// spoken into (newest last), and the tasks that did.
const TAINTED_KEY = "debug_mode.tainted";
const SENSITIVE_RUNS_KEY = "debug_mode.sensitive_runs";
// Work that read or wrote a sensitive fact and has not ended: [id, ms] pairs, newest last. One that never ends stops counting after a day.
const OPEN_KEY = "debug_mode.open";
const SEEDED_KEY = "debug_mode.seeded";
const MAX_TAINTED = 64;
const MAX_OPEN = 64;
const OPEN_MS = 24 * 60 * 60 * 1000;
const MAX_SENSITIVE_RUNS = 256;
const TEAM_KEY = /^[A-Za-z0-9_-]{43}$/;

/** What the deployment says of diagnostic traces: the trace key's public half, if it has one, and the accounts it keeps them for. */
export interface DebugConfig {
  readonly key: Uint8Array | undefined;
  readonly accounts: ReadonlySet<string>;
}

const MAX_ACCOUNTS = 16;
const ACCOUNT = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Staging's trace key's public half, as staging's sections of wrangler.jsonc write it (tools/src/production-workers-config.test.ts holds the two
 * equal). Production's key is its own (rule 650): there this one is no key at all, however it was set, a var or a Worker secret.
 */
// biome-ignore lint/security/noSecrets: staging's trace key's public half, written in staging's section, not a secret
export const STAGING_TRACE_RECIPIENT = "juPj0kiV6wE04JOlh9uXzXV7j7tKk0qk_RHIWmeulQQ";

/** Whether this deployment is production and was given staging's trace key: it then keeps nothing, and its health check fails. */
export function stagingTraceKeyInProduction(env: { readonly SYLO_ENV?: string; readonly DEBUG_TEAM_RECIPIENT?: string }): boolean {
  return readDeployment(env.SYLO_ENV) === "production" && env.DEBUG_TEAM_RECIPIENT?.trim() === STAGING_TRACE_RECIPIENT;
}

/**
 * The deployment's diagnostics, from its vars: `DEBUG_TEAM_RECIPIENT` (the trace key's public half, 32 bytes in base64url) and `DEBUG_ACCOUNTS`
 * (the accounts to keep traces for, comma-separated, at most 16). With no key, or no account, nothing is kept for anyone (rule 650), and on
 * production staging's key is no key.
 */
export function readDebugConfig(env: { readonly SYLO_ENV?: string; readonly DEBUG_TEAM_RECIPIENT?: string; readonly DEBUG_ACCOUNTS?: string }): DebugConfig {
  const text = stagingTraceKeyInProduction(env) ? "" : (env.DEBUG_TEAM_RECIPIENT?.trim() ?? "");
  const key = TEAM_KEY.test(text) ? decodeBase64url(text) : undefined;
  const accounts = new Set(
    (env.DEBUG_ACCOUNTS ?? "")
      .split(",")
      .map((each) => each.trim())
      .filter((each) => ACCOUNT.test(each))
      .slice(0, MAX_ACCOUNTS),
  );
  return { key: key?.byteLength === 32 ? key : undefined, accounts };
}

/** The crypto core's seal to the trace key (rule 145 there); throws when the core refuses it. */
export type TraceSealer = (input: { readonly key: Uint8Array; readonly account: string; readonly id: string; readonly plaintext: Uint8Array }) => Uint8Array;

/** A sealed trace as the read gets it: the envelope in base64url, beside what is in the clear. */
export interface SealedTrace {
  readonly id: string;
  readonly at: number;
  readonly kind: TraceKind;
  readonly bytes: number;
  readonly sealed: string;
}

type Row = Record<string, SqlStorageValue>;

/** What a kept row is: a turn's or a run's trace, or one event of the audit trail (rule 654). */
export type TraceKind = "turn" | "run" | "event";

function traceKindOf(value: SqlStorageValue | undefined): TraceKind {
  return value === "run" || value === "event" ? value : "turn";
}

/** One per object, in an instance field: the marks in its key-value storage, the traces in its SQLite. */
export class DebugTraces {
  readonly #sql: SqlStorage;
  readonly #kv: SyncKvStorage;
  readonly #config: DebugConfig;
  readonly #seal: () => TraceSealer;
  readonly #account: () => string | undefined;
  readonly #now: () => number;
  // The moment before which work may have kept what a trace would quote: content last went. And the moment this object started, below: work that
  // began before it was carried through a restart, which took with it what the trace held of what it read. Both in memory. A trace of such work
  // is not kept (rule 649).
  #forgottenAt: number;
  #deletedAt: number;
  /** When this object began, which work that began before it (a deploy or an eviction cut it) has no trace of. */
  readonly #beganAt: number;

  constructor(
    storage: { readonly sql: SqlStorage; readonly kv: SyncKvStorage },
    config: DebugConfig,
    seal: () => TraceSealer,
    account: () => string | undefined,
    now: () => number = Date.now,
  ) {
    this.#sql = storage.sql;
    this.#kv = storage.kv;
    this.#config = config;
    this.#seal = seal;
    this.#account = account;
    this.#now = now;
    this.#beganAt = now();
    this.#forgottenAt = 0;
    this.#deletedAt = 0;
    this.#sql.exec(SCHEMA);
  }

  /** Whether traces are kept here: there is a trace key, and this object is the account of one the deployment lists (rule 650). */
  get on(): boolean {
    const account = this.#account();
    return this.#config.key !== undefined && account !== undefined && this.#config.accounts.has(account);
  }

  /** Whether the read may be answered here: traces are kept (rule 651). */
  get available(): boolean {
    return this.on;
  }

  /**
   * Something a trace may quote went (a source, a note, a document, a thread, a fact marked sensitive): every trace of a turn or a run is
   * deleted, and a turn or run that began before this moment keeps none when it ends (rule 649). Audit events hold no content and stay.
   */
  forgetContent(by: "frame" | "work" = "work"): void {
    this.#forgottenAt = this.#now();
    if (by === "frame") {
      this.#deletedAt = this.#forgottenAt;
    }
    this.#sql.exec("DELETE FROM debug_traces WHERE kind <> 'event'");
  }

  /**
   * Work that read or wrote a sensitive fact ended with the conversation at message number `seq`: its reply may quote the fact, and every later
   * turn is given the latest messages to read (rule 649). Remembered by number alone.
   */
  taint(seq: number): void {
    this.#kv.put(TAINTED_KEY, [...this.#numbers(TAINTED_KEY), seq].slice(-MAX_TAINTED));
  }

  /** Whether a message that may quote a sensitive fact is among those after number `after`, which a turn that ends now may have been given. */
  taintedAfter(after: number): boolean {
    return this.#numbers(TAINTED_KEY).some((seq) => seq > after);
  }

  /**
   * The turn or task `runId` read or wrote a sensitive fact, or was started by work that had: kept at once, whether the account is traced or not, so
   * a restart or a wake before its end loses nothing. It counts as open until `closeRun`.
   */
  markRun(runId: string): void {
    const held = this.#names(SENSITIVE_RUNS_KEY);
    if (!held.includes(runId)) {
      this.#kv.put(SENSITIVE_RUNS_KEY, [...held, runId].slice(-MAX_SENSITIVE_RUNS));
    }
    const open = this.#openRuns().filter(([id]) => id !== runId);
    this.#kv.put(OPEN_KEY, [...open, [runId, this.#now()]].slice(-MAX_OPEN));
  }

  /** The work `runId` ended: what it said is in the conversation now, and the conversation is marked. */
  closeRun(runId: string): void {
    const open = this.#openRuns();
    if (open.some(([id]) => id === runId)) {
      this.#kv.put(
        OPEN_KEY,
        open.filter(([id]) => id !== runId),
      );
    }
  }

  /** What puts the mark of `runId` back as it is now, for one set before words that then reached no one. */
  markUndo(runId: string): () => void {
    const carried = this.runCarries(runId);
    const open = this.#openRuns().some(([id]) => id === runId);
    return () => {
      if (!carried && this.runCarries(runId)) {
        this.#kv.put(
          SENSITIVE_RUNS_KEY,
          this.#names(SENSITIVE_RUNS_KEY).filter((id) => id !== runId),
        );
      }
      if (!open) {
        this.closeRun(runId);
      }
    };
  }

  /** Whether work that read or wrote a sensitive fact is going: what it posts reaches the conversation before it ends. */
  anyOpen(except?: string): boolean {
    return this.#openRuns().some(([id]) => id !== except);
  }

  /** True once, at the first look at a conversation: it is marked as it stands, for what was read before marks were kept. */
  firstLook(): boolean {
    if (this.#kv.get(SEEDED_KEY) === true) {
      return false;
    }
    this.#kv.put(SEEDED_KEY, true);
    return true;
  }

  #openRuns(): [string, number][] {
    const held: unknown = this.#kv.get(OPEN_KEY);
    const now = this.#now();
    if (!Array.isArray(held)) {
      return [];
    }
    return held.filter(
      (each): each is [string, number] => Array.isArray(each) && typeof each[0] === "string" && typeof each[1] === "number" && now - each[1] < OPEN_MS,
    );
  }

  /** Whether the task `runId` was marked, whatever the object has been through since. */
  runCarries(runId: string): boolean {
    return this.#names(SENSITIVE_RUNS_KEY).includes(runId);
  }

  #numbers(key: string): number[] {
    const held: unknown = this.#kv.get(key);
    return Array.isArray(held) ? held.filter((each): each is number => typeof each === "number") : [];
  }

  #names(key: string): string[] {
    const held: unknown = this.#kv.get(key);
    return Array.isArray(held) ? held.filter((each): each is string => typeof each === "string") : [];
  }

  /** Whether the person's own frame took words away since `startedAt`: a deletion that wins even over the command skeleton of work that touched a sensitive fact (rule 649). */
  deletedSince(startedAt: number): boolean {
    return this.#deletedAt >= startedAt;
  }

  /** Whether work that began at `startedAt` keeps no trace for either reason of `forgotReason`. */
  forgotSince(startedAt: number): boolean {
    return this.forgotReason(startedAt) !== undefined;
  }

  /**
   * Why work that began at `startedAt` keeps no trace for want of knowing what it quoted or read, if it does not: words went since it began
   * (`content_deleted`), or this object started since (`began_before_start`: a deploy or an eviction cut it). Else undefined (rule 649).
   */
  forgotReason(startedAt: number): "content_deleted" | "began_before_start" | undefined {
    if (this.#forgottenAt >= startedAt) {
      return "content_deleted";
    }
    return this.#beganAt >= startedAt ? "began_before_start" : undefined;
  }

  /** As the object starts: what an account that is no longer traced, or no trace key, says must not be kept is deleted (rule 652), and old traces go. */
  settle(): void {
    if (!this.on) {
      this.#sql.exec("DELETE FROM debug_traces");
      return;
    }
    this.#prune();
  }

  count(): number {
    return Number(this.#sql.exec("SELECT count(*) AS n FROM debug_traces").one().n);
  }

  /** Seals `text` to the trace key under the account and the trace's id, and keeps it; nothing for an account that is not traced. Whether it was kept. */
  keep(trace: { readonly account: string; readonly id: string; readonly kind: TraceKind; readonly text: string }): boolean {
    const key = this.#config.key;
    if (key === undefined || !this.on) {
      return false;
    }
    const sealed = this.#seal()({ key, account: trace.account, id: trace.id, plaintext: new TextEncoder().encode(trace.text) });
    this.#sql.exec(
      "INSERT OR REPLACE INTO debug_traces (id, at, kind, bytes, sealed) VALUES (?, ?, ?, ?, ?)",
      trace.id,
      this.#now(),
      trace.kind,
      sealed.byteLength,
      sealed.slice().buffer,
    );
    this.#prune();
    return true;
  }

  /**
   * The team's read: up to `TRACE_READ_PAGE` sealed traces, or `TRACE_READ_BYTES` bytes of them, that ended after `after` (or at it, with an id
   * after `afterId`), oldest first, and whether more follow.
   */
  read(after: number, afterId?: string): { readonly traces: readonly SealedTrace[]; readonly more: boolean } {
    if (!this.on) {
      this.settle();
      return { traces: [], more: false };
    }
    this.#prune();
    const rows = this.#sql
      .exec<Row>(
        "SELECT id, at, kind, bytes FROM debug_traces WHERE at > ? OR (at = ? AND id > ?) ORDER BY at, id LIMIT ?",
        after,
        after,
        afterId ?? "\uffff",
        TRACE_READ_PAGE + 1,
      )
      .toArray();
    // The envelopes are read one at a time, only up to the page's bytes, so a read never holds more than a page of them.
    const traces: SealedTrace[] = [];
    let total = 0;
    for (const row of rows.slice(0, TRACE_READ_PAGE)) {
      total += Number(row.bytes);
      if (traces.length > 0 && total > TRACE_READ_BYTES) {
        return { traces, more: true };
      }
      const sealed = this.#sql.exec<Row>("SELECT sealed FROM debug_traces WHERE id = ?", String(row.id)).one().sealed as ArrayBuffer;
      traces.push({
        id: String(row.id),
        at: Number(row.at),
        kind: traceKindOf(row.kind),
        bytes: Number(row.bytes),
        sealed: encodeBase64url(new Uint8Array(sealed)),
      });
    }
    return { traces, more: rows.length > TRACE_READ_PAGE };
  }

  /** Traces older than 14 days go, then the oldest past 400 or past `MAX_TRACE_STORE_BYTES` (rule 649). */
  #prune(): void {
    this.#sql.exec("DELETE FROM debug_traces WHERE at < ?", this.#now() - TRACE_AGE_MS);
    this.#sql.exec("DELETE FROM debug_traces WHERE id NOT IN (SELECT id FROM debug_traces ORDER BY at DESC, id DESC LIMIT ?)", MAX_DEBUG_TRACES);
    const rows = this.#sql.exec<Row>("SELECT id, bytes FROM debug_traces ORDER BY at DESC, id DESC").toArray();
    let total = 0;
    for (const row of rows) {
      total += Number(row.bytes);
      if (total > MAX_TRACE_STORE_BYTES) {
        this.#sql.exec("DELETE FROM debug_traces WHERE id = ?", String(row.id));
      }
    }
  }
}
